'use strict';

const { isMainThread } = require('node:worker_threads');

const CONTROL_PATCH_KEYS = Object.freeze([
    'classPlan',
    'levelLock',
    'combatStance',
    'buffMode',
    'supportOnly',
    'spoilFirst',
    'directive',
    'assignedSpotId',
    'standbyTown'
]);
const COMBAT_STANCES = Object.freeze(['balanced', 'aggressive', 'defensive', 'ranged']);
const BUFF_MODES = Object.freeze(['auto', 'physical', 'magic', 'minimal']);
const DIRECTIVES = Object.freeze(['auto', 'farm_spot', 'earn_adena', 'standby_town']);
const STANDBY_RESOLVE_MS = 300000;

const CONTROL_PATCH_KEY_SET = new Set(CONTROL_PATCH_KEYS);
const COMBAT_STANCE_SET = new Set(COMBAT_STANCES);
const BUFF_MODE_SET = new Set(BUFF_MODES);
const DIRECTIVE_SET = new Set(DIRECTIVES);

function ProgressionCap() {
    return invoke('GameServer/Progression/ProgressionCap');
}

function TownRespawn() {
    return invoke('GameServer/World/TownRespawn');
}

function Karma() {
    return invoke('GameServer/Karma');
}

function listStandbyTowns() {
    const towns = Object.values(TownRespawn().towns || {});
    return towns
        .map((town) => town.name)
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
}

function findStandbyTownRecord(value, { allowKey = false } = {}) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return null;
    const towns = TownRespawn().towns || {};
    if (allowKey && towns[trimmed]) {
        return { ...towns[trimmed] };
    }
    for (const town of Object.values(towns)) {
        if (String(town?.name || '').trim().toLowerCase() === trimmed) {
            return { ...town };
        }
    }
    return null;
}

function resolveSpotById(spotId, spots = null) {
    const id = typeof spotId === 'string' ? spotId.trim() : '';
    if (!id) return null;
    if (Array.isArray(spots)) {
        return invoke('GameServer/Bot/AI/SpotIndex').spotById(spots, id) || null;
    }
    return invoke('GameServer/Bot/Population/SpotProfiles').findById(id) || null;
}

function validatePatchStructure(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, code: 'invalid_control_patch' };
    }
    const keys = Object.keys(patch);
    if (!keys.length || keys.some((key) => !CONTROL_PATCH_KEY_SET.has(key))) {
        return { ok: false, code: 'invalid_control_patch' };
    }
    return { ok: true, keys };
}

function validateLevelLock(currentLevel, value, effectiveCap = ProgressionCap().effectiveLevelCap()) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (value === undefined || typeof value === 'boolean' || typeof value === 'object') {
        return { ok: false, code: 'invalid_level_lock' };
    }
    if (typeof value === 'string' && value.trim() === '') {
        return { ok: false, code: 'invalid_level_lock' };
    }
    const parsed = Number(value);
    const cap = Math.max(1, Number(effectiveCap) || 1);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > cap) {
        return { ok: false, code: 'invalid_level_lock' };
    }
    const floor = Math.max(1, Math.floor(Number(currentLevel) || 1));
    if (parsed < floor) {
        return { ok: false, code: 'level_lock_below_current' };
    }
    return { ok: true, value: parsed };
}

function validateCombatStance(value) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_combat_stance' };
    }
    const normalized = value.trim().toLowerCase();
    if (!COMBAT_STANCE_SET.has(normalized)) {
        return { ok: false, code: 'invalid_combat_stance' };
    }
    return { ok: true, value: normalized };
}

function validateBuffMode(value) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_buff_mode' };
    }
    const normalized = value.trim().toLowerCase();
    if (!BUFF_MODE_SET.has(normalized)) {
        return { ok: false, code: 'invalid_buff_mode' };
    }
    return { ok: true, value: normalized };
}

function validateBooleanFlag(value, errorCode) {
    if (value === null) {
        return { ok: true, value: false };
    }
    if (typeof value !== 'boolean') {
        return { ok: false, code: errorCode };
    }
    return { ok: true, value };
}

function normalizeDirective(value) {
    if (typeof value !== 'string') return 'auto';
    const normalized = value.trim().toLowerCase();
    return DIRECTIVE_SET.has(normalized) ? normalized : 'auto';
}

function validateDirective(value) {
    if (value === null) {
        return { ok: true, value: 'auto' };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_directive' };
    }
    const normalized = value.trim().toLowerCase();
    if (!DIRECTIVE_SET.has(normalized)) {
        return { ok: false, code: 'invalid_directive' };
    }
    return { ok: true, value: normalized };
}

function validateAssignedSpotId(value, spots = null) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_assigned_spot' };
    }
    const id = value.trim();
    if (!id) {
        return { ok: false, code: 'invalid_assigned_spot' };
    }
    const spot = resolveSpotById(id, spots);
    if (!spot) {
        return { ok: false, code: 'invalid_assigned_spot' };
    }
    if (spot.raidBoss === true) {
        return { ok: false, code: 'raid_spot_not_allowed' };
    }
    return { ok: true, value: String(spot.id) };
}

function validateStandbyTown(value) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_standby_town' };
    }
    const town = findStandbyTownRecord(value);
    if (!town) {
        return { ok: false, code: 'invalid_standby_town' };
    }
    return { ok: true, value: town.name };
}

function reconcileDirectivePatch(prevControl = {}, normalizedPatch = {}, patchKeys = [], spots = null) {
    const patch = { ...normalizedPatch };
    const prevDirective = normalizeDirective(prevControl?.directive);
    const prevAssignedSpotId = typeof prevControl?.assignedSpotId === 'string' && prevControl.assignedSpotId.trim()
        ? prevControl.assignedSpotId.trim()
        : null;
    const hasDirective = patchKeys.includes('directive');
    const hasAssignedSpot = patchKeys.includes('assignedSpotId');

    if (hasAssignedSpot && patch.assignedSpotId === null && !hasDirective && prevDirective === 'farm_spot') {
        patch.directive = 'auto';
    }

    const nextDirective = Object.hasOwn(patch, 'directive') ? patch.directive : prevDirective;
    const nextAssignedSpotId = hasAssignedSpot ? patch.assignedSpotId : prevAssignedSpotId;
    if (nextDirective === 'farm_spot') {
        if (!nextAssignedSpotId) {
            return { ok: false, code: 'assigned_spot_required' };
        }
        if (!hasAssignedSpot) {
            const existingValidation = validateAssignedSpotId(nextAssignedSpotId, spots);
            if (!existingValidation.ok) {
                return { ok: false, code: 'assigned_spot_required' };
            }
        }
    }
    return { ok: true, patch };
}

function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractContext(subject, actorOverride = null) {
    if (!subject || typeof subject !== 'object') {
        if (!actorOverride || typeof actorOverride !== 'object') return null;
        return extractContext(actorOverride, null);
    }
    if (subject.session || subject.actor) {
        const session = subject.session || (typeof subject.fetchId === 'function' ? subject.session : subject);
        const actor = actorOverride || subject.actor || (typeof subject.fetchId === 'function' ? subject : null);
        return { session, actor, state: session?.coldLifeState || null };
    }
    if (typeof subject.fetchId === 'function') {
        return { session: subject.session || null, actor: subject, state: subject.session?.coldLifeState || null };
    }
    if (Object.hasOwn(subject, 'botSession') || Object.hasOwn(subject, 'clanControl') || Object.hasOwn(subject, 'coldLifeState')) {
        return { session: subject, actor: actorOverride || subject.actor || null, state: subject.coldLifeState || null };
    }
    return { session: null, actor: actorOverride, state: subject };
}

function effectiveControl(subject, actorOverride = null) {
    const ctx = extractContext(subject, actorOverride);
    if (!ctx) return null;
    const { session, actor, state } = ctx;

    const raw = session?.clanControl
        ?? session?.coldLifeState?.stats?.clanControl
        ?? state?.stats?.clanControl
        ?? state?.clanControl
        ?? null;
    if (!isPlainObject(raw)) return null;

    if (session) {
        if (session.botSession === false) return null;
        if (session.accountId && !String(session.accountId).startsWith('bot_') && session.botSession !== true) {
            return null;
        }
    }
    if (state?.accountName && !String(state.accountName).startsWith('bot_')) {
        return null;
    }

    const clanId = Number(
        actor?.fetchClanId?.()
        ?? state?.stats?.clanId
        ?? state?.clanId
        ?? 0
    );
    if (!(clanId > 0)) return null;

    let dbManaged = null;
    try {
        const Database = invoke('Database');
        if (Database?.isReady?.()) {
            dbManaged = Database.isPlayerManagedClanSync(clanId);
        }
    } catch (_) {
        // In isolated worker threads or unit tests without Database, rely on explicit flag/presence.
    }
    if (dbManaged === false) return null;

    if (dbManaged === null) {
        const explicitFlag = [
            session?.playerManagedClan,
            session?.coldLifeState?.playerManagedClan,
            actor?.playerManagedClan,
            state?.playerManagedClan
        ].find((flag) => flag === true || flag === false);
        if (explicitFlag === false) return null;
    }

    return raw;
}

function effectiveLevelLock(subject, actorOverride = null, config = options.default) {
    const control = effectiveControl(subject, actorOverride);
    if (!control || control.levelLock === null || control.levelLock === undefined) {
        return null;
    }
    const lock = Number(control.levelLock);
    if (!Number.isInteger(lock) || lock < 1) {
        return null;
    }
    return Math.min(lock, ProgressionCap().effectiveLevelCap(config));
}

function effectiveLevelCap(subject, actorOverride = null, config = options.default) {
    const globalCap = ProgressionCap().effectiveLevelCap(config);
    const lock = effectiveLevelLock(subject, actorOverride, config);
    return lock === null ? globalCap : Math.min(lock, globalCap);
}

function effectiveCombatPolicy(subject, actorOverride = null) {
    const control = effectiveControl(subject, actorOverride);
    const rawStance = typeof control?.combatStance === 'string'
        ? control.combatStance.trim().toLowerCase()
        : null;
    const rawBuffMode = typeof control?.buffMode === 'string'
        ? control.buffMode.trim().toLowerCase()
        : null;
    return {
        combatStance: rawStance && COMBAT_STANCE_SET.has(rawStance) ? rawStance : null,
        buffMode: rawBuffMode && BUFF_MODE_SET.has(rawBuffMode) ? rawBuffMode : 'auto',
        supportOnly: control?.supportOnly === true,
        spoilFirst: control?.spoilFirst === true
    };
}

function normalizeControlSummary(raw) {
    const control = isPlainObject(raw) ? raw : {};
    const rawStance = typeof control.combatStance === 'string'
        ? control.combatStance.trim().toLowerCase()
        : null;
    const rawBuffMode = typeof control.buffMode === 'string'
        ? control.buffMode.trim().toLowerCase()
        : null;
    const assignedSpotId = typeof control.assignedSpotId === 'string' && control.assignedSpotId.trim()
        ? control.assignedSpotId.trim()
        : null;
    const standbyTown = findStandbyTownRecord(control.standbyTown)?.name || null;
    return {
        classPlan: control.classPlan ?? null,
        levelLock: control.levelLock ?? null,
        combatStance: rawStance && COMBAT_STANCE_SET.has(rawStance) ? rawStance : null,
        buffMode: rawBuffMode && BUFF_MODE_SET.has(rawBuffMode) ? rawBuffMode : null,
        supportOnly: control.supportOnly === true,
        spoilFirst: control.spoilFirst === true,
        directive: normalizeDirective(control.directive),
        assignedSpotId,
        standbyTown
    };
}

function effectiveDirectivePolicy(subject, actorOverride = null) {
    const control = effectiveControl(subject, actorOverride);
    if (!control) {
        return {
            active: false,
            directive: 'auto',
            assignedSpotId: null,
            standbyTown: null
        };
    }
    const directive = normalizeDirective(control.directive);
    const assignedSpotId = typeof control.assignedSpotId === 'string' && control.assignedSpotId.trim()
        ? control.assignedSpotId.trim()
        : null;
    const standbyTown = findStandbyTownRecord(control.standbyTown)?.name || null;
    return {
        active: true,
        directive,
        assignedSpotId,
        standbyTown
    };
}

function directiveCacheKey(subject, actorOverride = null) {
    const policy = effectiveDirectivePolicy(subject, actorOverride);
    return `${policy.active ? 1 : 0}|${policy.directive}|${policy.assignedSpotId ?? ''}|${policy.standbyTown ?? ''}`;
}

function hasActiveClanEquipmentPlan(plan) {
    if (!plan || typeof plan !== 'object') return false;
    const isClanGoal = Number(plan.clanGoal?.clanId || 0) > 0 || Number(plan.clanGoal?.orderId || 0) > 0;
    if (!isClanGoal) return false;
    const status = String(plan.status || '').trim().toLowerCase();
    return !['complete', 'completed', 'cancelled', 'abandoned'].includes(status);
}

function hasHigherPriorityDuty(subject, actorOverride = null, timestamp = Date.now()) {
    const ctx = extractContext(subject, actorOverride);
    if (!ctx) return false;
    const { session, state } = ctx;
    if (session) {
        if (session.partyCompanion === true
            || Boolean(session.followPlayerSession)
            || session.clanCommandParty?.active === true
            || Boolean(session.clanAllianceQuest)
            || Boolean(session.hotBackgroundPartyId)
            || Boolean(session.clanHallVisit)
            || Boolean(session.supplyErrandPhase)
            || Boolean(session.tradeMeetingPresence)
            // A castle siege outranks a personal directive: an enlisted assault party
            // (BotSiege.syncParties), a registered player-led siege (PlayerSiege) and a
            // live siege supply order all own the body while they run.
            || Boolean(session.botSiegeParty)
            || Boolean(session.botSiegeCastleId)
            || Boolean(session.playerSiegeCastle)
            || Boolean(session.siegeSupply)) {
            return true;
        }
    }
    const stats = state?.stats || null;
    if (state?.party?.partyId || state?.partyId) return true;
    if (stats?.clanPartyObjective?.status === 'open' && Boolean(stats.clanPartyObjective.clanGoalKey)) return true;
    if (hasActiveClanEquipmentPlan(stats?.equipmentPlan)) return true;
    if (stats?.clanAllianceQuest || stats?.tradeMeeting || stats?.supplyErrand || stats?.clanHallVisit) return true;
    if (stats?.raidSupplyPreparation?.id && Number(stats.raidSupplyPreparation.expiresAt || 0) > timestamp) return true;
    if (stats?.siegeSupplyPreparation?.id && Number(stats.siegeSupplyPreparation.expiresAt || 0) > timestamp) return true;
    return false;
}

function hasKarmaRestriction(subject, actorOverride = null) {
    const ctx = extractContext(subject, actorOverride);
    if (!ctx) return false;
    const karma = Number(ctx.actor?.fetchKarma?.() ?? ctx.state?.stats?.karma ?? 0);
    return Karma().closesTowns(karma);
}

function effectiveAssignedSpot(subject, spots = null, actorOverride = null, timestamp = Date.now()) {
    const policy = effectiveDirectivePolicy(subject, actorOverride);
    if (!policy.active || policy.directive !== 'farm_spot' || !policy.assignedSpotId) {
        return null;
    }
    if (hasHigherPriorityDuty(subject, actorOverride, timestamp) || hasKarmaRestriction(subject, actorOverride)) {
        return null;
    }
    const spot = resolveSpotById(policy.assignedSpotId, spots);
    if (!spot || spot.raidBoss === true) return null;
    return spot;
}

function isEarnAdenaDirective(subject, actorOverride = null, timestamp = Date.now()) {
    const policy = effectiveDirectivePolicy(subject, actorOverride);
    return policy.active
        && policy.directive === 'earn_adena'
        && !hasHigherPriorityDuty(subject, actorOverride, timestamp)
        && !hasKarmaRestriction(subject, actorOverride);
}

function isStandbyTownDirective(subject, actorOverride = null, timestamp = Date.now()) {
    const policy = effectiveDirectivePolicy(subject, actorOverride);
    return policy.active
        && policy.directive === 'standby_town'
        && !hasHigherPriorityDuty(subject, actorOverride, timestamp);
}

function coordinatesOf(actor, state) {
    const locX = Number(actor?.fetchLocX?.() ?? state?.loc?.locX);
    const locY = Number(actor?.fetchLocY?.() ?? state?.loc?.locY);
    const locZ = Number(actor?.fetchLocZ?.() ?? state?.loc?.locZ ?? 0);
    if (!Number.isFinite(locX) || !Number.isFinite(locY)) return null;
    return { locX, locY, locZ: Number.isFinite(locZ) ? locZ : 0 };
}

function resolveStandbyTown(subject, options = {}, actorOverride = null) {
    const ctx = extractContext(subject, actorOverride) || {};
    const { actor, state } = ctx;
    const towns = TownRespawn().towns || {};
    if (hasKarmaRestriction(subject, actorOverride)) {
        return { ...towns.floran_village };
    }
    const policy = effectiveDirectivePolicy(subject, actorOverride);
    if (policy.standbyTown) {
        const explicit = findStandbyTownRecord(policy.standbyTown);
        if (explicit) return explicit;
    }
    let clanHallTown = options.clanHallTown || null;
    if (!clanHallTown && isMainThread) {
        const clanId = Number(actor?.fetchClanId?.() ?? state?.stats?.clanId ?? state?.clanId ?? 0);
        if (clanId > 0) {
            try {
                clanHallTown = invoke('GameServer/ClanHall/Runtime').owned(clanId)?.town || null;
            } catch (_) {
                clanHallTown = null;
            }
        }
    }
    if (clanHallTown) {
        const hallTown = findStandbyTownRecord(clanHallTown, { allowKey: true });
        if (hallTown) return hallTown;
    }
    const point = coordinatesOf(actor, state);
    if (point) {
        const closest = TownRespawn().getClosestTown(point.locX, point.locY, point.locZ);
        if (closest) {
            const safe = towns[closest.respawnTown] || closest;
            return { ...safe };
        }
    }
    const home = findStandbyTownRecord(state?.homeRegion, { allowKey: true });
    if (home) return home;
    return { ...towns.giran_town };
}

function isAtStandbyTown(subject, targetTown, actorOverride = null) {
    if (!targetTown) return false;
    const ctx = extractContext(subject, actorOverride) || {};
    const { actor, state } = ctx;
    if (actor && isMainThread) {
        try {
            const here = invoke('GameServer/Bot/AI/TownTransitPolicy').townAt(actor);
            if (here && here === targetTown.name) return true;
        } catch (_) {
            // Fall through to coordinate proximity check.
        }
    }
    const point = coordinatesOf(actor, state);
    if (!point) return false;
    if (Math.hypot(point.locX - Number(targetTown.locX), point.locY - Number(targetTown.locY)) <= 2500) {
        return true;
    }
    if (state?.loc) {
        try {
            const plan = invoke('GameServer/Bot/Population/ColdTrip').townPlan(state, targetTown);
            if (plan?.here === true) return true;
        } catch (_) {
            // Ignore if ColdTrip cannot evaluate.
        }
    }
    return false;
}

module.exports = {
    CONTROL_PATCH_KEYS,
    COMBAT_STANCES,
    BUFF_MODES,
    DIRECTIVES,
    STANDBY_RESOLVE_MS,
    listStandbyTowns,
    findStandbyTownRecord,
    validatePatchStructure,
    validateLevelLock,
    validateCombatStance,
    validateBuffMode,
    validateBooleanFlag,
    validateDirective,
    validateAssignedSpotId,
    validateStandbyTown,
    reconcileDirectivePatch,
    effectiveControl,
    effectiveLevelLock,
    effectiveLevelCap,
    effectiveCombatPolicy,
    effectiveDirectivePolicy,
    directiveCacheKey,
    hasHigherPriorityDuty,
    hasKarmaRestriction,
    effectiveAssignedSpot,
    isEarnAdenaDirective,
    isStandbyTownDirective,
    resolveStandbyTown,
    isAtStandbyTown,
    normalizeControlSummary
};
