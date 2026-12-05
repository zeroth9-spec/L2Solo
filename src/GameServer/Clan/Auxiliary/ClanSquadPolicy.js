'use strict';
// Auxiliary squads (Clan/Auxiliary): the facts main and the cold worker share
// about a persistent squad of a player-managed clan. A squad lives in two
// places: its registry row (clan_auxiliary_squads, what the player asked for)
// and the party row it runs in (bot_background_parties, stats.auxiliarySquad,
// partyId aux_<squadId>_<generation>). A running party's copy is the one the
// population reads; the registry row is the one a reconcile forms from.
// Pure and worker-safe: no Database, no main-only module at load time.

const PREFIX = 'aux_';
const MIN_MEMBERS = 2;
const MAX_MEMBERS = 9;
const MAX_NAME = 48;
const MAX_SPOT_ID = 64;
// A squad's directive is a party-level edition of a personal one: a squad never
// stands by in a town (standby_town is what joining a squad ends).
const DIRECTIVES = Object.freeze(['auto', 'farm_spot', 'earn_adena']);
const STATUS = Object.freeze({ ENABLED: 'enabled', PAUSED: 'paused', DISBANDED: 'disbanded' });
const CODE = Object.freeze({
    INVALID_CLAN: 'invalid_clan',
    INVALID_NAME: 'invalid_name',
    INVALID_MEMBERS: 'invalid_members',
    INVALID_PATCH: 'invalid_patch',
    SQUAD_TOO_SMALL: 'squad_too_small',
    SQUAD_TOO_LARGE: 'squad_too_large',
    INVALID_DIRECTIVE: 'invalid_directive',
    INVALID_SPOT: 'invalid_assigned_spot',
    SPOT_REQUIRED: 'assigned_spot_required',
    INVALID_STATUS: 'invalid_status',
    MEMBER_ALREADY_IN_SQUAD: 'member_already_in_squad',
    MEMBER_BUSY: 'member_busy',
    NOT_CLAN_MEMBER: 'not_clan_member',
    SQUAD_NOT_FOUND: 'squad_not_found',
    SQUAD_CHANGED: 'squad_changed',
    SQUAD_NAME_TAKEN: 'squad_name_taken',
    CLAN_NOT_PLAYER_MANAGED: 'clan_not_player_managed'
});

function partyIdOf(squadId, generation = 0) {
    const id = Number(squadId), gen = Math.max(0, Math.floor(Number(generation) || 0));
    return Number.isSafeInteger(id) && id > 0 ? `${PREFIX}${id}_${gen}` : null;
}

function squadIdOfPartyId(partyId) {
    const match = new RegExp(`^${PREFIX}(\\d+)_(\\d+)$`).exec(String(partyId || ''));
    return match ? Number(match[1]) : null;
}

const isSquadPartyId = partyId => String(partyId || '').startsWith(PREFIX);

// The squad a party row runs for, or null: its own stats copy first (the party
// that is running), the id's generation second (a row written by an older build).
function squadOf(party) {
    const stats = party?.stats?.auxiliarySquad;
    if (stats && Number(stats.squadId) > 0) {
        return { version: Number(stats.version) || 1, squadId: Number(stats.squadId), clanId: Number(stats.clanId),
            name: String(stats.name || ''), directive: stats.directive, generation: Number(stats.generation) || 0,
            formedAt: Number(stats.formedAt) || 0 };
    }
    if (!isSquadPartyId(party?.partyId)) return null;
    const generation = Number(new RegExp(`^${PREFIX}\\d+_(\\d+)$`).exec(String(party.partyId))?.[1]) || 0;
    return { version: 1, squadId: squadIdOfPartyId(party.partyId), clanId: Number(party?.stats?.clanId) || 0,
        name: '', directive: 'auto', generation, formedAt: 0 };
}

const isSquadParty = party => !!squadOf(party) || isSquadPartyId(party?.partyId);

// A squad holds its members: no voluntary leave (an outleveled member, a funded
// weapon or armour bridge, a sooner solo answer). The party step reads this.
const keepsMembers = party => isSquadParty(party);

// A squad's trip is a leave with a return ticket (PartyMarketBreak.departure):
// the member unloads at its floor and comes back to the same roster.
const duty = party => isSquadParty(party);

// The ground a farm_spot squad holds, else null (its route picks as any party does).
function heldSpotId(party) {
    const squad = squadOf(party), spotId = party?.spotId;
    if (!squad || squad.directive !== 'farm_spot' || !spotId) return null;
    return String(spotId);
}

// The party's stats a route state carries for the squad's economics
// (SpotEconomics.moneyWeight: an earn_adena squad weighs money first, as a solo
// bot's earn_adena directive does). Null for any other party.
function routeStats(party) {
    const squad = squadOf(party);
    return squad
        ? { auxiliarySquad: { directive: squad.directive, squadId: squad.squadId, generation: squad.generation } }
        : null;
}

// The members a hot activation places on the squad's ground: the party's spot
// stands for its roster (HotPartyLifecycle.activate reads each state's spotId).
function withHeldSpot(party, states) {
    const spotId = party?.spotId;
    if (!isSquadParty(party) || !spotId || !Array.isArray(states)) return states;
    return states.map(state => (state && String(state.spotId || '') !== String(spotId) ? { ...state, spotId } : state));
}

// The stats a formed party carries: the squad it runs for (the worker reads its
// directive, its id and its generation from here).
function partyStats(squad, formedAt) {
    return { version: 1, squadId: Number(squad.squadId), clanId: Number(squad.clanId), name: String(squad.name || ''),
        directive: squad.directive || 'auto', generation: Number(squad.generation) || 0,
        spotId: squad.spotId || null, formedAt: Number(formedAt) || Date.now() };
}

// The control a member needs while it serves in a squad: the squad's directive
// and its ground, and no standby hold (a standby member in a squad is an army
// that never leaves town). Applied through Database.updateClanBotControl only.
function injectionPatch(squad) {
    return { directive: squad?.directive || 'auto',
        assignedSpotId: squad?.directive === 'farm_spot' ? (squad.spotId || null) : null,
        standbyTown: null };
}

// What a member gets back when its squad lets it go: its own directive, no spot
// of the squad's and no town hold the squad placed (Database.updateClanBotControl
// keeps the rest of its control: stance, buffs, level lock, class plan).
function releasePatch(previous) {
    const value = previous && typeof previous === 'object' ? previous : {};
    return { directive: DIRECTIVES.includes(value.directive) ? value.directive : 'auto',
        assignedSpotId: value.assignedSpotId ? String(value.assignedSpotId) : null,
        standbyTown: value.standbyTown ? String(value.standbyTown) : null };
}

function memberIds(value) {
    if (!Array.isArray(value) || !value.length) return null;
    const ids = [], seen = new Set();
    for (const entry of value) {
        const id = Number(entry);
        if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return null;
        seen.add(id);
        ids.push(id);
    }
    return ids;
}

function normalizeDirective(value) {
    const text = String(value ?? '').trim().toLowerCase();
    return DIRECTIVES.includes(text) ? text : null;
}

function normalizeSpotId(value) {
    if (value === undefined || value === null || value === '') return null;
    const text = String(value).trim();
    return text.length && text.length <= MAX_SPOT_ID ? text : undefined;
}

function normalizeStatus(value) {
    const text = String(value ?? '').trim().toLowerCase();
    return Object.values(STATUS).includes(text) ? text : null;
}

const isRaidSpotId = spotId => /^raid:/i.test(String(spotId || ''));

// The squad a create request names; codes as ClanSquadService returns them.
function validateCreate(input = {}) {
    const clanId = Number(input.clanId);
    if (!Number.isSafeInteger(clanId) || clanId <= 0) return { ok: false, code: CODE.INVALID_CLAN };
    const name = String(input.name ?? '').trim();
    if (!name.length || name.length > MAX_NAME) return { ok: false, code: CODE.INVALID_NAME };
    const ids = memberIds(input.memberIds);
    if (!ids) return { ok: false, code: CODE.INVALID_MEMBERS };
    if (ids.length < MIN_MEMBERS) return { ok: false, code: CODE.SQUAD_TOO_SMALL };
    if (ids.length > MAX_MEMBERS) return { ok: false, code: CODE.SQUAD_TOO_LARGE };
    const directive = input.directive === undefined || input.directive === null ? 'auto' : normalizeDirective(input.directive);
    if (!directive) return { ok: false, code: CODE.INVALID_DIRECTIVE };
    const spotId = normalizeSpotId(input.spotId);
    if (spotId === undefined || spotId && isRaidSpotId(spotId)) return { ok: false, code: CODE.INVALID_SPOT };
    if (directive === 'farm_spot' && !spotId) return { ok: false, code: CODE.SPOT_REQUIRED };
    const status = input.status === undefined || input.status === null ? STATUS.ENABLED : normalizeStatus(input.status);
    if (!status || status === STATUS.DISBANDED) return { ok: false, code: CODE.INVALID_STATUS };
    return { ok: true, squad: { clanId, name, memberIds: ids, directive, spotId, status } };
}

// The patch an update request applies to a stored squad. Keys absent from the
// patch keep their row's value; an explicit null clears the optional ones.
function validatePatch(patch, current = {}) {
    const value = patch && typeof patch === 'object' ? patch : null;
    if (!value) return { ok: false, code: CODE.INVALID_PATCH };
    const next = { name: String(current.name || ''), memberIds: Array.isArray(current.memberIds) ? [...current.memberIds] : [],
        directive: current.directive || 'auto', spotId: current.spotId || null, status: current.status || STATUS.ENABLED };
    const keys = [];
    if (Object.hasOwn(value, 'name')) {
        const name = String(value.name ?? '').trim();
        if (!name.length || name.length > MAX_NAME) return { ok: false, code: CODE.INVALID_NAME };
        next.name = name;
        keys.push('name');
    }
    if (Object.hasOwn(value, 'memberIds')) {
        const ids = memberIds(value.memberIds);
        if (!ids) return { ok: false, code: CODE.INVALID_MEMBERS };
        if (ids.length < MIN_MEMBERS) return { ok: false, code: CODE.SQUAD_TOO_SMALL };
        if (ids.length > MAX_MEMBERS) return { ok: false, code: CODE.SQUAD_TOO_LARGE };
        next.memberIds = ids;
        keys.push('memberIds');
    }
    if (Object.hasOwn(value, 'directive')) {
        const directive = value.directive === null || value.directive === undefined ? 'auto' : normalizeDirective(value.directive);
        if (!directive) return { ok: false, code: CODE.INVALID_DIRECTIVE };
        next.directive = directive;
        keys.push('directive');
    }
    if (Object.hasOwn(value, 'spotId')) {
        const spotId = normalizeSpotId(value.spotId);
        if (spotId === undefined || spotId && isRaidSpotId(spotId)) return { ok: false, code: CODE.INVALID_SPOT };
        next.spotId = spotId;
        keys.push('spotId');
    }
    if (Object.hasOwn(value, 'status')) {
        const status = normalizeStatus(value.status);
        if (!status || status === STATUS.DISBANDED) return { ok: false, code: CODE.INVALID_STATUS };
        next.status = status;
        keys.push('status');
    }
    if (next.directive === 'farm_spot' && !next.spotId) return { ok: false, code: CODE.SPOT_REQUIRED };
    return { ok: true, keys, squad: next };
}

// Whether a bot may join or stay in a squad now: null when it may, else why not.
// opts: { now, session (main's live session of the bot, when it has one),
// partyOf (main's party reader, BackgroundPartyState.find), squadId (this squad) }.
function eligibility(state, opts = {}) {
    const now = Number(opts.now) || Date.now();
    const session = opts.session || null;
    if (!state || !Number(state.characterId)) return 'missing_state';
    if (!String(state.accountName || '').startsWith('bot_')) return 'not_bot';
    const stats = state.stats || {};
    // A live session carries what a cold row does not: the siege enlistments and
    // the player's own parties, both of which outrank any clan directive.
    if (session) {
        if (session.playerAutopilot) return 'player_autopilot';
        if (session.botSiegeParty || session.botSiegeCastleId || session.playerSiegeCastle) return 'siege';
        if (session.partyCompanion || session.followPlayerSession) return 'player_party';
    }
    let supply = null;
    try { supply = require('../../Bot/Population/RaidSupplyPolicy'); } catch (_) { supply = null; }
    if (supply?.occupation(state, now)) return 'siege_supply';
    if (stats.playerPartyTakeover || stats.partyCompanion || stats.followPlayerSession
        || stats.constPartySession?.active) return 'player_party';
    if (stats.clanPartyObjective || stats.clanGoal || stats.clanAllianceQuest) return 'clan_task';
    if (stats.tradeMeeting || stats.pvpEncounter || stats.pveEncounter) return 'busy';
    if (stats.partyMarketReturn) return 'market_trip';
    if (stats.travel) return 'traveling';
    if (state.activity === 'dead' || Number(state.vitals?.hp) <= 0) return 'dead';
    return partyEvidence(state, opts);
}

// A member already in the squad's own party is fine (the squad's party step
// carries it); any other party says whether the squad may take it over.
function partyEvidence(state, opts = {}) {
    const partyId = String(state.party?.partyId || state.partyId || '');
    if (!partyId) return null;
    if (isSquadPartyId(partyId)) {
        const squadId = squadIdOfPartyId(partyId);
        return opts.squadId && squadId === Number(opts.squadId) ? null : CODE.MEMBER_ALREADY_IN_SQUAD;
    }
    const party = typeof opts.partyOf === 'function' ? opts.partyOf(partyId) : null;
    const objective = party?.stats?.objective;
    if (objective?.clanGoalKey || objective?.priority === 'required' || party?.stats?.warOperation) return 'clan_task';
    if (party?.stats?.raidAdmission || objective?.raidBoss || objective?.opportunisticRaid) return 'raid';
    // An ordinary party of the free population is releasable when the squad forms
    // (PopulationService.releaseOrdinaryPartyMember).
    return null;
}

// The squad a stored row describes, for the readers that must not touch it
// (the diagnostics and the tests): the registry row plus its party's id.
function view(row = {}) {
    return { squadId: Number(row.id) || 0, clanId: Number(row.clanId) || 0, name: String(row.name || ''),
        status: String(row.status || STATUS.ENABLED), directive: String(row.directive || 'auto'),
        spotId: row.spotId || null, memberIds: Array.isArray(row.memberIds) ? row.memberIds.map(Number) : [],
        leaderId: Number(row.leaderId) || 0, partyId: row.partyId || null, generation: Number(row.generation) || 0,
        revision: Number(row.revision) || 0, minSize: Number(row.minSize) || MIN_MEMBERS,
        injectedMemberIds: Array.isArray(row.injectedMemberIds) ? row.injectedMemberIds.map(Number)
            : Object.keys(row.injected?.members || {}).map(Number).filter(id => id > 0),
        createdAt: Number(row.createdAt) || 0, updatedAt: Number(row.updatedAt) || 0,
        members: Array.isArray(row.members) ? row.members : [] };
}

module.exports = {
    PREFIX, MIN_MEMBERS, MAX_MEMBERS, MAX_NAME, MAX_SPOT_ID, DIRECTIVES, STATUS, CODE,
    partyIdOf, squadIdOfPartyId, isSquadPartyId, squadOf, isSquadParty, keepsMembers, duty,
    heldSpotId, routeStats, withHeldSpot, partyStats, injectionPatch, releasePatch,
    normalizeDirective, normalizeSpotId, normalizeStatus, validateCreate, validatePatch,
    eligibility, partyEvidence, view
};
