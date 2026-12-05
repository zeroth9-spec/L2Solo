'use strict';

// Archetype, stances and the persona row of an autopilot alt.
//
// The profile is the observer-side counterpart of the clan bot control, but
// it uses the native vocabularies of ClanBotControlPolicy and
// HotBotPolicyOverlay instead of a translation table: 'auto' means "no
// override, the bot decides", every other value is passed through unchanged.
const Types = require('../../Bot/AI/BotPersonaTypes');
const Repository = require('./AutopilotAltProfileRepository');

const DEFAULTS = Object.freeze({
    archetype: '', combatStance: 'auto', buffMode: 'auto', supportOnly: false, spoilFirst: false
});
const PROFILE_KEYS = Object.freeze(Object.keys(DEFAULTS));
const FLAGS = Object.freeze(['supportOnly', 'spoilFirst']);

function fail(message, statusCode = 400) {
    throw Object.assign(new Error(message), { statusCode });
}

function botPersona() { return invoke('GameServer/Bot/AI/BotPersona'); }

function stances() {
    return ['auto', ...invoke('GameServer/Clan/ClanBotControlPolicy').COMBAT_STANCES];
}

function buffModes() {
    return invoke('GameServer/Clan/ClanBotControlPolicy').BUFF_MODES;
}

function labelOf(archetype) {
    const words = String(archetype || '').split('_').filter(Boolean);
    if (!words.length) return '';
    words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    return words.join(' ');
}

function parseJson(value, fallback) {
    try { return JSON.parse(value || ''); } catch (error) { return fallback; }
}

function archetypes() {
    return Types.TYPE_IDS.map(id => ({ id, label: labelOf(id), drive: Types.TYPES[id].drive }));
}

function personaSummary(row) {
    if (!row) return null;
    const traits = parseJson(row.traits, {});
    const inclinations = parseJson(row.inclinations, {});
    return {
        characterId: row.characterId,
        archetype: row.archetype,
        label: labelOf(row.archetype),
        primaryDrive: row.primaryDrive,
        traits,
        inclinations,
        textCard: row.textCard
            || botPersona().textCardFor({ archetype: row.archetype, primaryDrive: row.primaryDrive, traits })
    };
}

// The native HotBotPolicyOverlay shape, so no value is lost through a
// translation: the overlay only needs the fields it already reads.
function combatPolicyOf(profile = {}) {
    return {
        combatStance: profile.combatStance && profile.combatStance !== 'auto' ? profile.combatStance : null,
        buffMode: profile.buffMode || 'auto',
        supportOnly: profile.supportOnly === true,
        spoilFirst: profile.spoilFirst === true
    };
}

async function profileOf(characterId) {
    const id = Number(characterId);
    if (!Number.isSafeInteger(id) || id <= 0) fail('Character not found.', 404);
    const stored = await Repository.read(id);
    return {
        characterId: id,
        ...DEFAULTS,
        ...(stored || {}),
        persona: personaSummary(await Repository.persona(id))
    };
}

// The roster view: every saved profile with the persona it currently carries.
async function profiles() {
    const stored = await Repository.readAll();
    if (!stored.size) return stored;
    const personas = await Repository.personas(stored.keys());
    return new Map([...stored].map(([id, profile]) =>
        [id, { ...profile, persona: personaSummary(personas.get(id)) }]));
}

// Rebuilds the stored persona for a chosen archetype. An explicit archetype
// is applied as given: the class only guides the automatic choice.
async function writePersona(subject, archetype) {
    const BotPersona = botPersona();
    const base = BotPersona.generate(subject);
    if (!base) return null;
    const timestamp = Date.now();
    const persona = BotPersona.fromTableRow(BotPersona.tableRow({
        characterId: base.characterId,
        version: base.version,
        seed: base.seed,
        primaryDrive: Types.TYPES[archetype].drive,
        archetype,
        traits: Types.rollTraits(archetype, base.seed),
        inclinations: Types.rollInclinations(archetype, base.seed),
        textCard: ''
    }));
    Object.assign(persona, { createdAt: timestamp, updatedAt: timestamp });
    await invoke('Database').execute([`INSERT INTO bot_personas(characterId, version, seed, primaryDrive,
        archetype, traitsJson, inclinationsJson, textCard, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(characterId) DO UPDATE SET version = excluded.version, seed = excluded.seed,
            primaryDrive = excluded.primaryDrive, archetype = excluded.archetype,
            traitsJson = excluded.traitsJson, inclinationsJson = excluded.inclinationsJson,
            textCard = excluded.textCard, updatedAt = excluded.updatedAt`,
        [persona.characterId, persona.version, persona.seed, persona.primaryDrive, persona.archetype,
            JSON.stringify(persona.traits), JSON.stringify(persona.inclinations), persona.textCard,
            timestamp, timestamp]], 'autopilot-persona:save');
    // The boot cache must never serve the archetype which was just replaced.
    BotPersona.forget(persona.characterId);
    return persona;
}

async function ensurePersona(subject, profile) {
    const BotPersona = botPersona();
    const stored = await Repository.persona(subject.characterId);
    if (stored && (!profile.archetype || stored.archetype === profile.archetype)) {
        // Rebuild from the stored archetype when the boot cache cannot serve it.
        return await BotPersona.load(subject.characterId) || writePersona(subject, stored.archetype);
    }
    if (!profile.archetype) return BotPersona.ensure(subject);
    return writePersona(subject, profile.archetype);
}

// Called once when an alt enters the world: the profile decides the persona
// and the combat policy the bot companions read.
async function ensureOnStart(run, character) {
    const subject = { characterId: Number(run.id), classId: Number(character?.classId || 0) };
    const profile = await profileOf(subject.characterId);
    const persona = await ensurePersona(subject, profile);
    if (persona) run.session.persona = persona;
    return { profile, persona, combatPolicy: combatPolicyOf(profile) };
}

function applyToLiveSession(characterId, profile, persona) {
    require('./AutopilotCompanionBridge').refresh(Number(characterId), profile, persona);
}

async function saveProfile(characterId, patch) {
    const id = Number(characterId);
    if (!Number.isSafeInteger(id) || id <= 0) fail('Character not found.', 404);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail('Invalid autopilot profile.');
    const keys = Object.keys(patch);
    if (!keys.length) fail('Invalid autopilot profile.');
    for (const key of keys) if (!PROFILE_KEYS.includes(key)) fail('Invalid autopilot profile.');
    const character = await Repository.character(id);
    if (!character) fail('Character not found.', 404);
    const stored = await Repository.read(id);
    const current = { ...DEFAULTS, ...(stored || {}), characterId: id };
    const next = { ...current, updatedAt: Date.now() };

    if (Object.hasOwn(patch, 'archetype')) {
        if (typeof patch.archetype !== 'string') fail('Choose a valid archetype.');
        const archetype = patch.archetype.trim();
        if (archetype && !Types.TYPE_IDS.includes(archetype)) fail('Choose a valid archetype.');
        next.archetype = archetype;
    }
    if (Object.hasOwn(patch, 'combatStance')) {
        if (!stances().includes(patch.combatStance)) fail('Choose a valid combat stance.');
        next.combatStance = patch.combatStance;
    }
    if (Object.hasOwn(patch, 'buffMode')) {
        if (!buffModes().includes(patch.buffMode)) fail('Choose a valid buff mode.');
        next.buffMode = patch.buffMode;
    }
    for (const flag of FLAGS) {
        if (!Object.hasOwn(patch, flag)) continue;
        if (typeof patch[flag] !== 'boolean') fail('Invalid autopilot profile.');
        next[flag] = patch[flag];
    }

    await Repository.save(next);
    let persona = null;
    if (next.archetype !== current.archetype || !stored) {
        const archetype = next.archetype
            || botPersona().generate({ characterId: id, classId: character.classId }).archetype;
        persona = await writePersona({ characterId: id, classId: character.classId }, archetype);
    }
    applyToLiveSession(id, next, persona);
    return profileOf(id);
}

module.exports = {
    DEFAULTS,
    PROFILE_KEYS,
    archetypes,
    stances,
    buffModes,
    labelOf,
    combatPolicyOf,
    profileOf,
    profiles,
    ensureOnStart,
    saveProfile
};
