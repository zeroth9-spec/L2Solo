'use strict';

// Storage for the autopilot alt companion profile: one row per character.
// The table is created on first use so an existing world database needs no
// separate migration before the observer can save a profile for an alt.
const Database = invoke('Database');

const TABLE = 'player_autopilot_profiles';
const COLUMNS = 'characterId, archetype, combatStance, buffMode, supportOnly, spoilFirst, updatedAt';
const PERSONA_COLUMNS = 'characterId, version, seed, primaryDrive, archetype, traitsJson, inclinationsJson, textCard';

let created = null;

function ensure() {
    if (!created) {
        created = Database.execute([`CREATE TABLE IF NOT EXISTS ${TABLE} (
            characterId INTEGER PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
            archetype TEXT NOT NULL DEFAULT '',
            combatStance TEXT NOT NULL DEFAULT 'auto',
            buffMode TEXT NOT NULL DEFAULT 'auto',
            supportOnly INTEGER NOT NULL DEFAULT 0,
            spoilFirst INTEGER NOT NULL DEFAULT 0,
            updatedAt INTEGER NOT NULL DEFAULT 0
        )`, []], 'autopilot-profile:ensure').catch((error) => {
            // A transient failure (busy database) must be retried on the next call.
            created = null;
            throw error;
        });
    }
    return created;
}

function normalize(row) {
    if (!row) return null;
    return {
        characterId: Number(row.characterId),
        archetype: String(row.archetype || ''),
        combatStance: String(row.combatStance || 'auto'),
        buffMode: String(row.buffMode || 'auto'),
        supportOnly: Number(row.supportOnly || 0) === 1,
        spoilFirst: Number(row.spoilFirst || 0) === 1,
        updatedAt: Number(row.updatedAt || 0)
    };
}

function personaRow(row) {
    if (!row) return null;
    return {
        characterId: Number(row.characterId),
        version: Number(row.version || 1),
        seed: Number(row.seed || 0),
        primaryDrive: String(row.primaryDrive || ''),
        archetype: String(row.archetype || ''),
        traits: row.traitsJson || '{}',
        inclinations: row.inclinationsJson || '{}',
        textCard: String(row.textCard || ''),
        createdAt: 0
    };
}

module.exports = {
    TABLE,
    ensure,

    async read(characterId) {
        await ensure();
        const [row] = await Database.execute([`SELECT ${COLUMNS} FROM ${TABLE} WHERE characterId = ? LIMIT 1`,
            [Number(characterId)]], 'autopilot-profile:read');
        return normalize(row);
    },

    async readAll() {
        await ensure();
        const rows = await Database.execute([`SELECT ${COLUMNS} FROM ${TABLE}`, []], 'autopilot-profile:list');
        return new Map((rows || []).map(row => [Number(row.characterId), normalize(row)]));
    },

    async save(profile) {
        await ensure();
        await Database.execute([`INSERT INTO ${TABLE}(${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(characterId) DO UPDATE SET archetype = excluded.archetype,
                combatStance = excluded.combatStance, buffMode = excluded.buffMode,
                supportOnly = excluded.supportOnly, spoilFirst = excluded.spoilFirst,
                updatedAt = excluded.updatedAt`,
            [Number(profile.characterId), String(profile.archetype || ''), String(profile.combatStance || 'auto'),
                String(profile.buffMode || 'auto'), profile.supportOnly ? 1 : 0, profile.spoilFirst ? 1 : 0,
                Number(profile.updatedAt || Date.now())]], 'autopilot-profile:save');
        return profile;
    },

    async persona(characterId) {
        const [row] = await Database.execute([`SELECT ${PERSONA_COLUMNS} FROM bot_personas
            WHERE characterId = ? LIMIT 1`, [Number(characterId)]], 'autopilot-profile:persona');
        return personaRow(row);
    },

    async personas(characterIds) {
        const ids = [...characterIds].map(Number).filter(id => Number.isSafeInteger(id) && id > 0);
        if (!ids.length) return new Map();
        const rows = await Database.execute([`SELECT ${PERSONA_COLUMNS} FROM bot_personas
            WHERE characterId IN (${ids.map(() => '?').join(', ')})`, ids], 'autopilot-profile:personas');
        return new Map((rows || []).map(row => [Number(row.characterId), personaRow(row)]));
    },

    // The autopilot roster is the set of player characters which hold no
    // generated bot life state; the same rule the observer roster applies.
    async character(characterId) {
        const [row] = await Database.execute([`SELECT c.id, c.classId, c.name FROM characters c
            WHERE c.id = ? AND substr(lower(c.username), 1, 4) <> 'bot_'
            AND NOT EXISTS (SELECT 1 FROM bot_life_state b WHERE b.characterId = c.id)`,
            [Number(characterId)]], 'autopilot-profile:character');
        if (!row) return null;
        return { id: Number(row.id), classId: Number(row.classId || 0), name: String(row.name || '') };
    }
};
