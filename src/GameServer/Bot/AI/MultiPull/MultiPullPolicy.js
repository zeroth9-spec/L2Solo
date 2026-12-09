// Configuration and role rules of the party multi-pull ("train"): how many
// mobs a puller brings at once, who may pull them, and the limits every other
// module of this folder reads. Pure reads: no world scan, no state write, so a
// caller can ask it before it decides whether to touch anything at all.
// Disabled (`enabled = false`) or a single-mob pull (`pullCount = 1`) must keep
// the vanilla behaviour byte for byte; every other module relies on that.
const BotRoles = invoke('GameServer/Bot/AI/BotRoles');
const ClassProgression = invoke('GameServer/ClassProgression');

// The polearm line: Warlord/Dreadnought (3/89), Orc Raider (45) and
// Destroyer/Titan (46/113). Their party role is `dps`, so the vanilla puller
// ranks cannot tell them from a dagger or an archer; these ids can.
const POLEARM_CLASS_IDS = new Set([3, 45, 46, 89, 113]);
// The party roles the vanilla panel already offers as a puller.
const VANILLA_PULLER_ROLES = new Set(['tank', 'dagger', 'dps']);
// Between a tank (0) and a dagger (1): an explicit tank still wins the
// automatic choice, an explicit order (`.pull <name>`) still names anyone.
const POLEARM_RANK = 0.5;
// The puller ranks `PartyPulling.resolvePuller` filters out.
const EXCLUDED_RANK = Number.MAX_SAFE_INTEGER;
// A party has at most nine members, and a pull they could not fight is a wipe;
// the file setting cannot ask for more.
const MAX_PULL_COUNT_LIMIT = 6;

const DEFAULTS = Object.freeze({
    enabled: true,
    // A player's companion party and a hot background party are separate
    // estates: a server may want the player's train but not the autopilot one.
    playerPartyEnabled: true,
    backgroundPartyEnabled: false,
    // Warlord, Orc Raider and Destroyer keep a polearm kit and hit several
    // mobs at once; a server may keep the train to the classic tank line only.
    allowPolearmPullers: true,
    // Provoke (286) is an aggro aura of 500-900, not a single taunt: it is used
    // only when its whole aura still fits the train (see PartyMultiPull).
    allowProvoke: true,
    maxPullCount: 6,
    // The puller turns back below this HP share, and the train waits while the
    // healer's MP is below its share: a train nobody can heal is a wipe.
    minPullerHpRatio: 0.55,
    minHealerMpRatio: 0.35,
    // A train that is still being assembled this long is delivered as it is.
    maxGatherMs: 14000,
    // Take the whole pack off the puller with Hate Aura once it reaches camp.
    deliverMassTaunt: true,
    // Do not root/sleep the mobs a pull is delivering: the tank taunts them.
    suppressCrowdControl: true
});

function section() {
    return global.options?.default?.PartyMultiPull || {};
}

function asBoolean(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'boolean') return value;
    const normalized = String(value).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
    return fallback;
}

function asNumber(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function coerceValue(value, fallback) {
    if (typeof fallback === 'boolean') return asBoolean(value, fallback);
    if (typeof fallback === 'number') return asNumber(value, fallback);
    return value === undefined || value === null || value === '' ? fallback : value;
}

function between(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

// Read on every call (not once at load): a test or an operator changing the
// section must see the new numbers without a restart, and the read is a plain
// object walk. Unknown keys and junk values fall back to the defaults.
function config() {
    const source = section();
    const merged = { ...DEFAULTS };
    Object.keys(DEFAULTS).forEach((key) => {
        merged[key] = coerceValue(source[key], DEFAULTS[key]);
    });
    merged.maxPullCount = between(Math.floor(merged.maxPullCount), 1, MAX_PULL_COUNT_LIMIT);
    merged.minPullerHpRatio = between(merged.minPullerHpRatio, 0, 1);
    merged.minHealerMpRatio = between(merged.minHealerMpRatio, 0, 1);
    merged.maxGatherMs = Math.max(1000, Math.floor(merged.maxGatherMs));
    return merged;
}

function isEnabled() {
    return config().enabled === true;
}

// 1 (vanilla, one mob) for anything that is not a usable count: a malformed
// setting must never look more aggressive than the default.
function clampPullCount(value) {
    const parsed = Number(value);
    const limit = config().maxPullCount;
    if (!Number.isFinite(parsed)) return 1;
    return between(Math.floor(parsed), 1, limit);
}

// The player's party is in train mode only when the mode is an autonomous bot
// puller and the count is at least two: `pullMode: 'auto'` keeps its vanilla
// single-mob tank fallback, and `'leader'` pulls with the player.
function canPlayerMultiPull(settings) {
    const cfg = config();
    if (cfg.enabled !== true || cfg.playerPartyEnabled !== true) return false;
    if (settings?.pullMode !== 'bot') return false;
    return clampPullCount(settings?.pullCount) >= 2;
}

function canBackgroundMultiPull() {
    const cfg = config();
    return cfg.enabled === true && cfg.backgroundPartyEnabled === true;
}

function classIdOf(actor) {
    const classId = Number(actor?.fetchClassId?.());
    return Number.isFinite(classId) ? classId : null;
}

function isPolearmClass(actor) {
    const classId = classIdOf(actor);
    if (classId === null) return false;
    const lineage = Number(ClassProgression.getThirdClass(classId)?.parentClassId || classId);
    return POLEARM_CLASS_IDS.has(lineage);
}

function isAlive(actor) {
    if (!actor) return false;
    return actor.isDead?.() !== true && actor.state?.fetchDead?.() !== true;
}

// Who may pull a train. The polearm test comes before the role tests: a
// polearm's role is `dps`, so only the class ids can exclude it, and with
// `allowPolearmPullers = false` they must be excluded from a train.
// A single-mob pull keeps every role the vanilla panel offers.
function isEligiblePuller(actor, { pullCount = 1 } = {}) {
    if (!isAlive(actor)) return false;
    if (isPolearmClass(actor)) return config().allowPolearmPullers === true;
    const role = BotRoles.inferRole(actor);
    if (role === 'tank') return true;
    if (clampPullCount(pullCount) >= 2) return false;
    return VANILLA_PULLER_ROLES.has(role);
}

// The puller rank `PartyPulling.resolvePuller` sorts by. `undefined` means
// "vanilla rank": the module is off, or the leader pulls a single mob. A train
// admits a tank (0) and, when the server allows them, a polearm (0.5); every
// other role is filtered out by the vanilla `rank < MAX_SAFE_INTEGER` test.
function autoPullerRank(actor, settings) {
    if (!canPlayerMultiPull(settings)) return undefined;
    if (isPolearmClass(actor)) return config().allowPolearmPullers === true ? POLEARM_RANK : EXCLUDED_RANK;
    return BotRoles.inferRole(actor) === 'tank' ? 0 : EXCLUDED_RANK;
}

module.exports = {
    DEFAULTS,
    POLEARM_CLASS_IDS,
    POLEARM_RANK,
    MAX_PULL_COUNT_LIMIT,
    config,
    isEnabled,
    clampPullCount,
    canPlayerMultiPull,
    canBackgroundMultiPull,
    isPolearmClass,
    isEligiblePuller,
    autoPullerRank
};

