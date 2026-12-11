'use strict';

// The bridge which makes a PlayerAutopilot alt a full bot companion.
//
// An alt is an ordinary BotSession, but it is not in BotManager.sessions, so
// everything that walks that registry (party companion lookup, tells, siege
// parties) cannot see it. This module keeps the alt registry and drives the
// native BotAI tick while the alt belongs to a party, a clan command party or
// a siege party. Outside a group an alt only farms on its own goal.
const Persona = require('./AutopilotAltPersonaService');

const runs = new Map();
const sessions = new Map();
const byName = new Map();

function idOf(session) {
    return Number(session?.actor?.fetchId?.() || 0);
}

function nameOf(session) {
    return String(session?.actor?.fetchName?.() || session?.name || '').toLowerCase();
}

// 'siege' | 'clan' | 'party' | '' — every grouped mode is driven by BotAI.
function groupState(session) {
    if (!session?.actor) return '';
    if (session.botSiegeParty) return 'siege';
    if (session.clanCommandParty?.active) return 'clan';
    if (session.partyCompanion === true && session.followPlayerSession) return 'party';
    return '';
}

function track(session) {
    const id = idOf(session);
    if (!id) return session;
    sessions.set(id, session);
    const name = nameOf(session);
    if (name) byName.set(name, session);
    return session;
}

function untrack(session) {
    const id = idOf(session);
    if (id && sessions.get(id) === session) sessions.delete(id);
    const name = nameOf(session);
    if (name && byName.get(name) === session) byName.delete(name);
}

function companionSessions() {
    return [...sessions.values()].filter(session => session.actor);
}

function sessionById(id) {
    const session = sessions.get(Number(id));
    return session?.actor ? session : null;
}

function sessionByName(name) {
    const session = byName.get(String(name || '').toLowerCase());
    return session?.actor ? session : null;
}

function runOf(id) {
    return runs.get(Number(id)) || null;
}

function profiles() {
    return Persona.profiles();
}

// A solo hunt which is interrupted by a party join must not resume its old
// trip or target when the alt comes back.
function dropSoloState(run) {
    run.trip = null;
    run.unloadResult = null;
    run.target = null;
    run.marketVisit = null;
    run.refusedLoot = null;
}

function activityFor(session, state) {
    if (state === 'siege') return 'Siege';
    if (state === 'clan') return 'Following clan orders';
    const leader = session.followPlayerSession?.actor?.fetchName?.();
    return leader ? 'Following ' + leader : 'With the party';
}

function enterGroup(run, session, state) {
    // A player's group takes the alt out of a bot party (Join bot parties):
    // one lifecycle owner per roster, so the hot party must let it go before
    // BotAI starts driving it for the player.
    if (session.hotBackgroundPartyId) invoke('GameServer/PlayerAutopilot/Party').leave(run);
    dropSoloState(run);
    run.groupMode = state;
    // BotAI is self-scheduling-free: the run timer is the only tick source.
    session.aiActive = true;
    session.autopilotCompanionActive = state;
}

function leaveGroup(run, session) {
    run.groupMode = '';
    if (session.aiActive) invoke('GameServer/Bot/BotAI').stop(session);
    delete session.autopilotCompanionActive;
}

function holdPosition(run) {
    dropSoloState(run);
    run.activity = 'Ready for party invite';
}

// Called from the autopilot hunt timer. A handled run never reaches the solo
// hunt logic: either BotAI owns the alt or the alt waits for an invite.
function tick(run) {
    const session = run?.session;
    if (!session?.actor) return { handled: false };
    const state = groupState(session);
    if (!state) {
        if (run.groupMode) leaveGroup(run, session);
        // A dead alt which nothing revives belongs to the solo death path: the
        // pilot restarts it in town instead of holding it here forever. An alt
        // inside a group (the player's party, a clan party, a siege party) is
        // owned by that group's revival flow, so it keeps its group handling.
        const dead = session.actor.isDead() || session.actor.fetchHp() <= 0;
        if (dead && !session.partyCompanion && !session.followPlayerSession) return { handled: false };
        if (run.goal.kind !== 'companion') return { handled: false };
        holdPosition(run);
        return { handled: true };
    }
    if (run.groupMode !== state) enterGroup(run, session, state);
    invoke('GameServer/Bot/BotAI').tick(session);
    run.activity = activityFor(session, state);
    return { handled: true };
}

async function attach(run, character) {
    runs.set(run.id, run);
    const session = run.session;
    if (session?.actor) track(session);
    const { profile, persona, combatPolicy } = await Persona.ensureOnStart(run, character);
    run.companionProfile = profile;
    if (session) {
        session.autopilotCompanionProfile = profile;
        session.autopilotCombatPolicy = combatPolicy;
        if (persona) session.persona = persona;
        // Warm this alt's own relationships so a tell is answered with history.
        invoke('GameServer/Bot/AI/BotSocialMemory').load(null, session).catch(() => null);
    }
    return profile;
}

// A profile saved while the alt is running must reach the live bot at once,
// without a restart: the persona and the combat policy are read per tick.
function refresh(characterId, profile, persona) {
    const id = Number(characterId);
    const run = runs.get(id);
    if (run && profile) run.companionProfile = profile;
    const session = sessions.get(id);
    if (!session) return false;
    if (profile) {
        session.autopilotCompanionProfile = profile;
        session.autopilotCombatPolicy = Persona.combatPolicyOf(profile);
    }
    if (persona) session.persona = persona;
    return true;
}

// Both the party companion and the clan command party are left here: an alt
// may be attached to either one when its run ends.
function release(run) {
    const session = run?.session;
    runs.delete(run?.id);
    if (run) run.groupMode = '';
    if (!session) return;
    untrack(session);
    const PartyCompanionService = invoke('GameServer/Bot/AI/PartyCompanionService');
    const leader = session.followPlayerSession;
    try {
        if (leader && PartyCompanionService.isActiveCompanion(session, leader)) {
            PartyCompanionService.detach(leader, session, { source: 'autopilot_stop' });
        }
    } catch (error) {
        utils.infoWarn('Autopilot', 'could not leave the party for %s: %s', run.id, error.message);
    }
    try {
        if (session.clanCommandParty) invoke('GameServer/Bot/AI/ClanCommandParty').memberDetached(session);
    } catch (error) {
        utils.infoWarn('Autopilot', 'could not leave the clan party for %s: %s', run.id, error.message);
    }
    if (session.aiActive) {
        try { invoke('GameServer/Bot/BotAI').stop(session); }
        catch (error) { utils.infoWarn('Autopilot', 'could not stop the bot AI of %s: %s', run.id, error.message); }
    }
    session.partyCompanion = false;
    session.followPlayerSession = null;
    delete session.autopilotCompanionActive;
    delete session.autopilotCombatPolicy;
}

module.exports = {
    attach,
    release,
    refresh,
    tick,
    profiles,
    companionSessions,
    sessionById,
    sessionByName,
    runOf,
    groupState
};
