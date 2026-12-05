'use strict';
// Auxiliary squads of a player-managed clan (Stage 4, backend): the player names
// a persistent squad of 2-9 bots and a directive, the population forms it into a
// real background party (partyId aux_<squadId>_<generation>) and keeps it whole:
// no voluntary leaves, trips with a return ticket, its own ground. This service
// is the whole write side (registry, control injection, forming, releasing); the
// population only reads the party it formed (ClanSquadPolicy in the kernel).
const Policy = require('./ClanSquadPolicy');
const Database = invoke('Database');
const LifeState = invoke('GameServer/Bot/Population/BotLifeState');
const Parties = invoke('GameServer/Bot/Population/BackgroundPartyState');
const Composition = invoke('GameServer/Bot/Population/BackgroundPartyComposition');
const Coordinator = invoke('GameServer/Bot/Population/ColdSimulationCoordinator');
const ClanBotControlPolicy = invoke('GameServer/Clan/ClanBotControlPolicy');

const FORM_EVENT = 'clan_auxiliary_squad_formed';
// A squad's party comes back by itself: a tick reconciles each registered squad
// (a party the population dissolved, a roster the player changed, a member that
// left the clan). Its own interval keeps the pass off the party step.
const TICK_INTERVAL_MS = 30000;

let population = null;
function Population() {
    population ||= invoke('GameServer/Bot/Population/PopulationService');
    return population;
}

const sameIds = (left = [], right = []) => left.length === right.length
    && left.every(id => right.includes(id));

async function clanMode(clanId) {
    const rows = await Database.execute(['SELECT mode FROM clan_simulation_clans WHERE clanId = ?', [clanId]],
        'clan-squad:clan-mode');
    return String(rows?.[0]?.mode || '');
}

// The clan's bot members: a squad member is always a bot with a cold row (its
// party, its control and its steps live there).
async function clanRoster(clanId) {
    const rows = await Database.execute([`SELECT c.id, c.name, c.level, c.classId, l.accountName
        FROM characters c JOIN bot_life_state l ON l.characterId = c.id
        WHERE c.clanId = ? ORDER BY c.id`, [Number(clanId)]], 'clan-squad:roster');
    return new Map((rows || []).map(row => [Number(row.id), { characterId: Number(row.id), name: String(row.name || ''),
        level: Number(row.level) || 1, classId: Number(row.classId) || 0, accountName: String(row.accountName || '') }]));
}

// The live session of a bot, when it stands near a player: what a cold row does
// not carry (an enlistment in a siege, the player's own party).
function sessionOf(characterId) {
    try {
        return invoke('GameServer/Bot/BotManager').findSessionById?.(Number(characterId)) || null;
    } catch (_) { return null; }
}

function stateOf(characterId, rowById) {
    const row = rowById.get(Number(characterId));
    if (!row) return null;
    return { ...row, vitals: row.vitals || { hp: 0 },
        party: row.partyId ? { partyId: row.partyId } : null };
}

// Whether every member may serve in this squad now (null: yes). Evidence, not a
// write: a member that fails it keeps its place in the row and is skipped by the
// forming until its own facts change.
async function memberVerdicts(squad, memberIds) {
    const rows = await Database.fetchAuxiliarySquadStates(memberIds);
    const byId = new Map(rows.map(row => [Number(row.characterId), row]));
    const verdicts = new Map();
    for (const id of memberIds) {
        verdicts.set(id, Policy.eligibility(stateOf(id, byId), { now: Date.now(), session: sessionOf(id),
            partyOf: partyId => Parties.find(partyId), squadId: squad.id }));
    }
    return verdicts;
}

// The squad's directive written into each member's own control (the sanctioned
// path: Database.updateClanBotControl moves the row's revision and the hot
// session follows), remembering each member's own directive once so a release
// gives it back. A member's standby_town is what joining a squad ends.
async function applyInjection(squad) {
    const memberIds = squad.memberIds;
    const injected = { version: 1, members: { ...(squad.injected?.members || {}) } };
    if (!memberIds.length) return { ok: true, injected, applied: [] };
    const controls = await Database.fetchAuxiliarySquadControls(memberIds);
    const patch = Policy.injectionPatch(squad);
    const applied = [], refused = [];
    for (const id of memberIds) {
        const before = controls.get(Number(id)) || {};
        const summary = ClanBotControlPolicy.normalizeControlSummary(before);
        injected.members[String(id)] ||= { directive: summary.directive || 'auto',
            assignedSpotId: summary.assignedSpotId || null, standbyTown: summary.standbyTown || null, at: Date.now() };
        const holdsInjection = String(summary.directive || 'auto') === patch.directive
            && String(summary.assignedSpotId || '') === String(patch.assignedSpotId || '')
            && !summary.standbyTown;
        if (holdsInjection) continue;
        const result = await Database.updateClanBotControl({ clanId: squad.clanId, characterId: Number(id), patch });
        if (result?.ok) {
            LifeState.acceptClanBotControlState?.(result.row);
            applied.push(Number(id));
        } else refused.push({ characterId: Number(id), code: result?.code || 'control_refused' });
    }
    const saved = await Database.saveAuxiliarySquadInjection({ squadId: squad.id, injected });
    return { ok: true, injected: saved?.row?.injected || injected, applied, refused };
}

// The members a squad lets go get their own control back (their own directive,
// no assigned spot of the squad's, their own standby town) and leave the
// injection. A member that already left the clan keeps whatever it has: the
// kick cleared its control, out of the clan it is out of the squad.
async function releaseInjection({ squadId = null, clanId, memberIds = [], injected = null }) {
    const members = { ...(injected?.members || {}) };
    const released = [], refused = [];
    for (const id of memberIds) {
        const previous = members[String(id)];
        delete members[String(id)];
        if (!previous) continue;
        const result = await Database.updateClanBotControl({ clanId: Number(clanId), characterId: Number(id),
            patch: Policy.releasePatch(previous) });
        if (result?.ok) {
            LifeState.acceptClanBotControlState?.(result.row);
            released.push(Number(id));
        } else refused.push({ characterId: Number(id), code: result?.code || 'control_refused' });
    }
    if (squadId) await Database.saveAuxiliarySquadInjection({ squadId, injected: { version: 1, members } });
    return { version: 1, members, released, refused };
}

// The squad's party, when it still runs (active or hot): the population's own
// row, never a copy of the registry.
const runningParty = squad => (squad?.partyId ? Parties.find(squad.partyId) : null);

// A squad's party ends: its members leave (a hot member through the owner
// handoff, as every party release does) and the row says why. The registry moves
// to the next generation, so the next form is a new party id (`dissolved is
// final` in saveBackgroundParty allows no other way back).
async function dissolveSquadParty(squad, reason = 'clan_squad_dissolved') {
    const party = runningParty(squad);
    if (!party) {
        if (squad?.partyId) await Database.setAuxiliarySquadParty({ squadId: squad.id, partyId: null,
            generation: Number(squad.generation) + 1 });
        return { ok: true, dissolved: false, reason: 'party_gone' };
    }
    if (party.status === 'hot') return { ok: false, reason: 'party_hot' };
    const ids = [...party.memberIds];
    const fenced = await Promise.all(ids.map(id => Coordinator.fenceBot(Number(id))));
    if (fenced.some(entry => !entry?.ok)) return { ok: false, reason: 'member_busy' };
    try {
        await LifeState.settleWrites(ids);
        for (const id of ids) {
            const state = LifeState.cachedState(Number(id));
            if (!state || String(state.party?.partyId || '') !== String(party.partyId)) continue;
            await LifeState.leaveParty(state, reason, { ownerHandoff: true });
        }
        await Parties.setStatus(party.partyId, 'dissolved', reason);
    } finally {
        ids.forEach(id => Coordinator.releaseFence?.(Number(id)));
    }
    await Database.setAuxiliarySquadParty({ squadId: squad.id, partyId: null, generation: Number(squad.generation) + 1 });
    return { ok: true, dissolved: true, reason };
}

// The squad's party formed: the members fenced, their own writes settled, an
// ordinary party of the free population released for them (a squad outranks an
// elective party, never a clan task), then one commit of the party and its
// roster. The leader is the formation's own choice (BackgroundPartyComposition),
// the party id names the squad and its generation, its spot the squad's own.
async function formSquadParty(squad, verdicts) {
    const blocked = squad.memberIds.filter(id => verdicts.get(id));
    if (blocked.length) return { ok: false, code: 'member_busy', blocked };
    const ids = [...squad.memberIds];
    const fenced = await Promise.all(ids.map(id => Coordinator.fenceBot(id)));
    if (fenced.some(entry => !entry?.ok)) return { ok: false, code: 'member_busy', blocked: ids };
    try {
        await LifeState.settleWrites(ids);
        const states = [];
        for (const id of ids) {
            let state = LifeState.cachedState(id);
            if (!state) return { ok: false, code: 'member_busy', blocked: [id] };
            const partyId = String(state.party?.partyId || state.partyId || '');
            if (partyId && !Policy.isSquadPartyId(partyId)) {
                state = await Population().releaseOrdinaryPartyMember(state, 'clan_squad');
                if (!state) return { ok: false, code: 'member_busy', blocked: [id] };
            }
            if (String(state.party?.partyId || state.partyId || '')) {
                return { ok: false, code: Policy.CODE.MEMBER_ALREADY_IN_SQUAD, blocked: [id] };
            }
            states.push(state);
        }
        const leader = Composition.chooseLeader(states);
        const timestamp = Date.now(), generation = Number(squad.generation) || 0;
        const partyId = Policy.partyIdOf(squad.id, generation);
        const spotId = squad.spotId || leader.spotId || null;
        const party = { partyId, leaderId: Number(leader.characterId), memberIds: ids, spotId, status: 'active',
            startedAt: timestamp, nextResolveAt: timestamp + 1000, roleCoverage: Composition.roleCoverage(states),
            cohesion: 0.75, risk: 0.3, stats: { formedAt: timestamp,
                auxiliarySquad: Policy.partyStats({ squadId: squad.id, clanId: squad.clanId, name: squad.name,
                    directive: squad.directive, generation, spotId }, timestamp) } };
        const result = await Population().commitPartyMembership(party, states, { characterId: Number(leader.characterId),
            eventType: FORM_EVENT, summary: `Clan formed auxiliary squad ${squad.name || squad.id}`,
            weight: 2, createdAt: timestamp, meta: { squadId: squad.id, clanId: squad.clanId, directive: squad.directive } });
        const formed = result?.party || null;
        if (!formed) return { ok: false, code: 'member_busy', reason: result?.reason || 'membership_refused' };
        await Database.setAuxiliarySquadParty({ squadId: squad.id, partyId, generation, leaderId: Number(leader.characterId) });
        return { ok: true, status: 'active', partyId, leaderId: Number(leader.characterId) };
    } finally {
        ids.forEach(id => Coordinator.releaseFence?.(id));
    }
}

// The running party kept in step with its registry row: its name, directive and
// ground (a hot party keeps its own row: saveBackgroundParty refuses a write
// there, and the members' control, which the injection moved, already reached
// their sessions).
async function syncParty(squad, party) {
    const stats = Policy.partyStats({ squadId: squad.id, clanId: squad.clanId, name: squad.name,
        directive: squad.directive, generation: Number(squad.generation) || 0,
        spotId: squad.spotId || party.spotId }, party.startedAt);
    const spotId = squad.spotId || party.spotId || null;
    const changed = JSON.stringify(party.stats?.auxiliarySquad || null) !== JSON.stringify(stats)
        || String(party.spotId || '') !== String(spotId || '');
    if (!changed || party.status === 'hot') return { ok: true, changed: false };
    const saved = await Parties.createOrUpdate({ ...party, spotId, stats: { ...party.stats, auxiliarySquad: stats } });
    return { ok: !!saved, changed: !!saved };
}

// Members that left the clan (a kick, a disbanded clan, a character reset) leave
// the squad: their control goes back to them and the row keeps the rest.
async function repairRoster(squad) {
    const roster = await clanRoster(squad.clanId);
    const gone = squad.memberIds.filter(id => !roster.has(id));
    if (!gone.length) return squad;
    const released = await releaseInjection({ squadId: squad.id, clanId: squad.clanId, memberIds: gone,
        injected: squad.injected });
    const kept = squad.memberIds.filter(id => roster.has(id));
    const trimmed = await Database.trimAuxiliarySquadMembers({ squadId: squad.id, memberIds: kept });
    if (trimmed?.ok) return trimmed.row;
    return { ...squad, injected: { version: 1, members: released.members } };
}

// One squad brought back in line with what the player asked for: its roster
// (members that left), its control (the directive its members carry), and its
// party (kept, re-formed or ended). A paused squad or one under its minimum has
// no party and no injected control: its members go back to their own directive.
async function reconcileSquad({ squadId, reason = 'reconcile' } = {}) {
    let squad = await Database.fetchAuxiliarySquad(squadId);
    if (!squad) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
    if (await clanMode(squad.clanId) !== 'player_managed') {
        return { ok: false, code: Policy.CODE.CLAN_NOT_PLAYER_MANAGED };
    }
    squad = await repairRoster(squad);
    const party = runningParty(squad);
    const alive = !!party && (party.status === 'active' || party.status === 'hot');
    if (squad.status === Policy.STATUS.PAUSED || squad.memberIds.length < Policy.MIN_MEMBERS) {
        // A squad that lost members under its minimum says so (the player sees a
        // paused squad, not one that silently runs a roster it cannot fill).
        if (squad.status !== Policy.STATUS.PAUSED && squad.memberIds.length < Policy.MIN_MEMBERS) {
            const paused = await Database.saveAuxiliarySquad({ squadId: squad.id, patch: { status: Policy.STATUS.PAUSED } });
            if (paused?.ok) squad = paused.row;
        }
        if (alive && party.status !== 'hot') {
            const dissolved = await dissolveSquadParty(squad, 'clan_squad_paused');
            if (!dissolved.ok) return { ok: true, status: 'paused', reason: dissolved.reason, partyId: party.partyId };
        } else if (squad.partyId && !alive) {
            await Database.setAuxiliarySquadParty({ squadId: squad.id, partyId: null, generation: Number(squad.generation) + 1 });
        }
        squad = await Database.fetchAuxiliarySquad(squadId) || squad;
        if (squad.injectedMemberIds.length) {
            await releaseInjection({ squadId: squad.id, clanId: squad.clanId,
                memberIds: squad.injectedMemberIds, injected: squad.injected });
        }
        return { ok: true, status: 'paused', squadId: squad.id };
    }
    const injection = await applyInjection(squad);
    squad = { ...squad, injected: injection.injected };
    if (alive) {
        // A hot squad keeps its row (its members are near a player): the
        // directive already reached their control, the roster waits for the cold
        // step that ends the activation.
        if (party.status === 'hot') return { ok: true, status: 'hot', partyId: party.partyId, squadId: squad.id };
        if (!sameIds(party.memberIds, squad.memberIds)) {
            const dissolved = await dissolveSquadParty(squad, 'clan_squad_roster_changed');
            if (!dissolved.ok) return { ok: true, status: 'active', reason: dissolved.reason, partyId: party.partyId };
            squad = await Database.fetchAuxiliarySquad(squadId) || squad;
        } else {
            const synced = await syncParty(squad, party);
            return { ok: true, status: 'active', partyId: party.partyId, squadId: squad.id, changed: synced.changed };
        }
    } else if (squad.partyId) {
        await Database.setAuxiliarySquadParty({ squadId: squad.id, partyId: null, generation: Number(squad.generation) + 1 });
        squad = await Database.fetchAuxiliarySquad(squadId) || squad;
    }
    const verdicts = await memberVerdicts(squad, squad.memberIds);
    const formed = await formSquadParty(squad, verdicts);
    return { ...formed, squadId: squad.id, reason: formed.ok ? reason : (formed.reason || formed.code) };
}

// One bot serves one squad: a member of another squad of the same clan is
// refused (the two would fight over its party and its control).
async function ownershipCheck(clanId, memberIds, exceptSquadId = 0) {
    if (!memberIds.length) return null;
    const squads = await Database.fetchAuxiliarySquads(clanId);
    const taken = new Map();
    for (const squad of squads) {
        if (Number(squad.id) === Number(exceptSquadId)) continue;
        for (const id of squad.memberIds) if (memberIds.includes(id)) taken.set(id, Number(squad.id));
    }
    if (!taken.size) return null;
    return { ok: false, code: Policy.CODE.MEMBER_ALREADY_IN_SQUAD,
        memberIds: [...taken.keys()], squads: Object.fromEntries(taken) };
}

async function clanGuard(clanId) {
    const clan = Number(clanId);
    if (!Number.isSafeInteger(clan) || clan <= 0) return { ok: false, code: Policy.CODE.INVALID_CLAN };
    if (await clanMode(clan) !== 'player_managed') return { ok: false, code: Policy.CODE.CLAN_NOT_PLAYER_MANAGED };
    return { ok: true, clanId: clan };
}

const squadView = row => (row ? Policy.view(row) : null);

async function listSquads({ clanId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const squads = await Database.fetchAuxiliarySquads(guard.clanId);
    return { ok: true, clanId: guard.clanId, squads: squads.map(row => {
        const party = runningParty(row);
        return { ...squadView(row), running: !!party && ['active', 'hot'].includes(party.status),
            partyStatus: party?.status || null };
    }) };
}

async function getSquad({ clanId, squadId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const row = await Database.fetchAuxiliarySquad(squadId);
    if (!row || row.clanId !== guard.clanId) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
    const party = runningParty(row);
    return { ok: true, squad: squadView(row),
        party: party ? { partyId: party.partyId, status: party.status, spotId: party.spotId,
            memberIds: [...party.memberIds], revision: party.revision } : null };
}

// The squad's ground: a catalog field (the spot a farm_spot holds); anything
// else is refused before a row names it. Main's catalog, never the worker's.
function validateSpot(squad) {
    const spotId = squad.spotId;
    if (!spotId) return { ok: true, spotId: null };
    let spots = null;
    try { spots = invoke('GameServer/Clan/ClanBotControlService').listAssignableSpots(); } catch (_) { spots = null; }
    if (!Array.isArray(spots) || !spots.length) return { ok: true, spotId };
    if (!spots.some(spot => String(spot.id) === String(spotId))) return { ok: false, code: Policy.CODE.INVALID_SPOT };
    return { ok: true, spotId };
}

// A squad the player asks for: its roster read from the clan's own bots, its
// control injected at once (a member that stood by in a town starts on the
// squad's ground), and its party formed as soon as the roster is free.
async function createSquad({ clanId, name, memberIds, directive = 'auto', spotId = null, status = null } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const validation = Policy.validateCreate({ clanId: guard.clanId, name, memberIds, directive, spotId,
        status: status || Policy.STATUS.ENABLED });
    if (!validation.ok) return { ok: false, code: validation.code };
    const roster = await clanRoster(guard.clanId);
    const outsiders = validation.squad.memberIds.filter(id => !roster.has(id));
    if (outsiders.length) return { ok: false, code: 'not_clan_member', memberIds: outsiders };
    const ownership = await ownershipCheck(guard.clanId, validation.squad.memberIds);
    if (ownership) return ownership;
    const spot = validateSpot(validation.squad);
    if (!spot.ok) return { ok: false, code: spot.code };
    const created = await Database.createAuxiliarySquad({ ...validation.squad, spotId: spot.spotId });
    if (!created.ok) return created;
    const injection = await applyInjection(created.row);
    const formation = await reconcileSquad({ squadId: created.row.id, reason: 'created' });
    const row = await Database.fetchAuxiliarySquad(created.row.id) || created.row;
    return { ok: true, squad: squadView(row), formation, injection: { applied: injection.applied, refused: injection.refused } };
}

async function updateSquad({ clanId, squadId, expectedRevision = null, patch = {} } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const row = await Database.fetchAuxiliarySquad(squadId);
    if (!row || row.clanId !== guard.clanId) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
    const validation = Policy.validatePatch(patch, row);
    if (!validation.ok) return { ok: false, code: validation.code };
    // A spot is validated only when the patch names one: a ground the catalog
    // dropped must not block an unrelated edit (a rename, a roster change).
    const touchesSpot = Object.hasOwn(patch, 'spotId') || Object.hasOwn(patch, 'directive');
    const spot = touchesSpot ? validateSpot(validation.squad) : { ok: true, spotId: validation.squad.spotId };
    if (!spot.ok) return { ok: false, code: spot.code };
    const roster = await clanRoster(guard.clanId);
    const outsiders = validation.squad.memberIds.filter(id => !roster.has(id));
    if (outsiders.length) return { ok: false, code: 'not_clan_member', memberIds: outsiders };
    const added = validation.squad.memberIds.filter(id => !row.memberIds.includes(id));
    const ownership = await ownershipCheck(guard.clanId, added, row.id);
    if (ownership) return ownership;
    const saved = await Database.saveAuxiliarySquad({ squadId: row.id, expectedRevision,
        patch: { ...patch, spotId: spot.spotId } });
    if (!saved.ok) return saved;
    const removed = row.memberIds.filter(id => !saved.row.memberIds.includes(id));
    if (removed.length) {
        await releaseInjection({ squadId: row.id, clanId: guard.clanId, memberIds: removed, injected: saved.row.injected });
    }
    const formation = await reconcileSquad({ squadId: row.id, reason: 'updated' });
    const next = await Database.fetchAuxiliarySquad(row.id) || saved.row;
    return { ok: true, changed: true, squad: squadView(next), formation };
}

// The player's squad gone: its party ended, every member's own control back, the
// row deleted. A hot party cannot be ended here (its members stand near a
// player): the squad is paused and the reconcile tick ends it when it is cold.
async function deleteSquad({ clanId, squadId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const row = await Database.fetchAuxiliarySquad(squadId);
    if (!row || row.clanId !== guard.clanId) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
    const party = runningParty(row);
    if (party && party.status === 'hot') {
        const paused = await Database.saveAuxiliarySquad({ squadId: row.id, patch: { status: Policy.STATUS.PAUSED } });
        return { ok: true, pending: true, reason: 'party_hot', squad: squadView(paused?.row || row) };
    }
    const dissolved = party ? await dissolveSquadParty(row, 'clan_squad_deleted') : null;
    const released = await releaseInjection({ clanId: guard.clanId, memberIds: row.injectedMemberIds, injected: row.injected });
    const deleted = await Database.deleteAuxiliarySquad(row.id);
    if (!deleted.ok) return deleted;
    return { ok: true, deleted: true, squad: squadView(row), dissolved: !!dissolved?.dissolved,
        released: released.released };
}

function parsePreset(rows) {
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row?.rosterJson) return null;
    try {
        const value = JSON.parse(row.rosterJson);
        return value && typeof value === 'object' && value.version === 1 ? value : null;
    } catch (_) { return null; }
}

// The player's saved party composition (PlayerPartyPreset) read as squads: each
// addition group becomes a squad of the clan's bots (members the clan does not
// have are left out; a group another squad already holds is skipped).
async function importFromPartyPreset({ clanId, leaderCharacterId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const leaderId = Number(leaderCharacterId);
    if (!Number.isSafeInteger(leaderId) || leaderId <= 0) return { ok: false, code: 'invalid_target' };
    const roster = parsePreset(await Database.fetchPartyPreset(leaderId));
    if (!roster || !Array.isArray(roster.additional) || !roster.additional.length) {
        return { ok: false, code: 'preset_empty' };
    }
    const bots = await clanRoster(guard.clanId);
    const existing = await Database.fetchAuxiliarySquads(guard.clanId);
    const taken = new Set(existing.flatMap(squad => squad.memberIds));
    const created = [], skipped = [];
    for (const [index, group] of roster.additional.entries()) {
        const members = (Array.isArray(group?.members) ? group.members : [])
            .map(member => Number(member?.id)).filter(id => bots.has(id));
        const available = members.filter(id => !taken.has(id));
        const name = String((Array.isArray(group?.members) ? group.members : [])
            .find(member => Number(member?.id) === Number(group?.leaderId))?.name || `Squad ${index + 1}`).slice(0, Policy.MAX_NAME);
        if (available.length < Policy.MIN_MEMBERS) {
            skipped.push({ index, name, reason: members.length ? 'members_taken' : 'not_clan_member' });
            continue;
        }
        const result = await createSquad({ clanId: guard.clanId, name, memberIds: available.slice(0, Policy.MAX_MEMBERS),
            directive: 'auto' });
        if (!result.ok) skipped.push({ index, name, code: result.code });
        else {
            available.forEach(id => taken.add(id));
            created.push(result.squad);
        }
    }
    return { ok: true, clanId: guard.clanId, created, skipped };
}

// The clan's active squads written back into the player's saved composition: the
// main party is the player's own and stays exactly as saved (no saved main party,
// no export: the composition needs a base to add squads to); each squad becomes
// one addition group, its members the bots the main party does not already hold.
// `.partyload` then summons the main party and the squads together.
async function exportToPartyPreset({ clanId, leaderCharacterId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const leaderId = Number(leaderCharacterId);
    if (!Number.isSafeInteger(leaderId) || leaderId <= 0) return { ok: false, code: 'invalid_target' };
    const roster = parsePreset(await Database.fetchPartyPreset(leaderId));
    const main = Array.isArray(roster?.main) ? roster.main : [];
    if (!main.length) return { ok: false, code: 'main_party_preset_required' };
    const mainIds = new Set(main.map(member => Number(member?.id)).filter(id => id > 0));
    const squads = await Database.fetchAuxiliarySquads(guard.clanId);
    const additional = [];
    for (const squad of squads) {
        if (squad.status !== Policy.STATUS.ENABLED) continue;
        const members = (squad.members || [])
            .filter(member => member.characterId !== leaderId && !mainIds.has(member.characterId))
            .slice(0, Policy.MAX_MEMBERS)
            .map(member => ({ id: member.characterId, name: member.name || `#${member.characterId}` }));
        if (members.length < Policy.MIN_MEMBERS) continue;
        const groupLeader = members.some(member => member.id === squad.leaderId) ? squad.leaderId : members[0].id;
        additional.push({ leaderId: groupLeader, members });
    }
    const next = { version: 1, main: main.map(member => ({ id: Number(member.id), name: String(member.name || `#${member.id}`) })),
        additional: additional.length ? additional : (Array.isArray(roster.additional) ? roster.additional : []) };
    await Database.savePartyPreset(leaderId, next);
    return { ok: true, clanId: guard.clanId, roster: next, squads: additional.length,
        total: next.main.length + additional.reduce((sum, group) => sum + group.members.length, 0) };
}

// A member left the clan (ClanService.removeMemberById): it leaves every squad of
// that clan, its control goes back to it, and a squad under its minimum is paused
// with its party ended.
async function onMemberRemoved(clanId, characterId) {
    const clan = Number(clanId), id = Number(characterId);
    if (!Number.isSafeInteger(clan) || clan <= 0 || !Number.isSafeInteger(id) || id <= 0) {
        return { ok: false, code: 'invalid_target' };
    }
    const squads = await Database.fetchAuxiliarySquads(clan);
    const touched = [];
    for (const squad of squads) {
        if (!squad.memberIds.includes(id)) continue;
        await releaseInjection({ squadId: squad.id, clanId: clan, memberIds: [id], injected: squad.injected });
        const trimmed = await Database.trimAuxiliarySquadMembers({ squadId: squad.id,
            memberIds: squad.memberIds.filter(member => member !== id) });
        const result = await reconcileSquad({ squadId: squad.id, reason: 'member_removed' });
        touched.push({ squadId: squad.id, trimmed: !!trimmed?.ok, status: result?.status || result?.code || null });
    }
    return { ok: true, clanId: clan, characterId: id, squads: touched };
}

// The clan is gone (ClanService.dissolve): its squads end with it. The members'
// control is not rewritten (the disbanded clan can carry none): their rows are
// cleared by the dissolution itself.
async function onClanDisbanded(clanId) {
    const clan = Number(clanId);
    if (!Number.isSafeInteger(clan) || clan <= 0) return { ok: false, code: 'invalid_target' };
    const squads = await Database.fetchAuxiliarySquads(clan);
    const ended = [];
    for (const squad of squads) {
        const party = runningParty(squad);
        let dissolved = false;
        if (party && party.status !== 'hot') {
            try {
                dissolved = !!(await dissolveSquadParty(squad, 'clan_disbanded')).dissolved;
            } catch (_) { dissolved = false; }
        }
        ended.push({ squadId: squad.id, partyId: squad.partyId, dissolved });
    }
    const deleted = await Database.deleteClanAuxiliarySquads(clan);
    return { ok: true, clanId: clan, squads: ended, deleted: deleted?.rows?.length || 0 };
}

// One squad re-formed now (the player's button): the same pass the tick runs.
async function reconcileSquadNow({ clanId, squadId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const row = await Database.fetchAuxiliarySquad(squadId);
    if (!row || row.clanId !== guard.clanId) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
    return reconcileSquad({ squadId: row.id, reason: 'requested' });
}

async function reconcileClan({ clanId } = {}) {
    const guard = await clanGuard(clanId);
    if (!guard.ok) return guard;
    const squads = await Database.fetchAuxiliarySquads(guard.clanId);
    const results = [];
    for (const squad of squads) {
        try { results.push({ squadId: squad.id, ...(await reconcileSquad({ squadId: squad.id, reason: 'clan' })) }); }
        catch (error) { results.push({ squadId: squad.id, ok: false, code: 'reconcile_failed', reason: error?.message }); }
    }
    return { ok: true, clanId: guard.clanId, results };
}

let ticking = false;
// The registry's pass (the population's clan_squads job): each registered squad
// reconciled, one at a time, no re-entry. Cheap when nothing changed (the party
// rows are main's own cache).
async function pulse() {
    if (ticking) return { skipped: true, reason: 'busy' };
    if (typeof Database.isReady === 'function' && !Database.isReady()) return { skipped: true, reason: 'db_not_ready' };
    ticking = true;
    try {
        const squads = await Database.fetchAuxiliarySquads(0);
        const results = [];
        for (const squad of squads) {
            try { results.push({ squadId: squad.id, ...(await reconcileSquad({ squadId: squad.id, reason: 'tick' })) }); }
            catch (error) { results.push({ squadId: squad.id, ok: false, code: 'reconcile_failed', reason: error?.message }); }
        }
        return { ok: true, squads: results.length, results };
    } finally { ticking = false; }
}

module.exports = {
    TICK_INTERVAL_MS,
    DIRECTIVES: Policy.DIRECTIVES,
    STATUS: Policy.STATUS,
    CODE: Policy.CODE,
    listSquads, getSquad, createSquad, updateSquad, deleteSquad,
    reconcileSquad: reconcileSquadNow, reconcileClan, pulse,
    importFromPartyPreset, exportToPartyPreset, onMemberRemoved, onClanDisbanded
};
