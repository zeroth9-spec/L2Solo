'use strict';

const Database = invoke('Database');
const ClassProgression = invoke('GameServer/ClassProgression');
const ProgressionCap = invoke('GameServer/Progression/ProgressionCap');
const ClanBotControlPolicy = invoke('GameServer/Clan/ClanBotControlPolicy');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BotManager = invoke('GameServer/Bot/BotManager');
const ColdCombatProfile = invoke('GameServer/Bot/Population/ColdCombatProfile');
const GearAcquisitionPlanner = invoke('GameServer/Bot/AI/GearAcquisitionPlanner');
const SpotProfiles = invoke('GameServer/Bot/Population/SpotProfiles');
const WorldAreaCatalog = invoke('GameServer/World/WorldAreaCatalog');
const TownRespawn = invoke('GameServer/World/TownRespawn');
const SurvivalFloor = invoke('GameServer/Bot/Population/SurvivalFloor');
const RestPolicy = invoke('GameServer/Bot/AI/RestPolicy');

let cachedSpotsSource = null;
let cachedAssignableSpots = null;

function isClanEquipmentPlan(plan) {
    return Boolean(plan && (
        GearAcquisitionPlanner.isClanOwnedPlan(plan)
        || Number(plan?.clanGoal?.orderId || 0) > 0
    ));
}

function listAssignableSpots() {
    const profiles = SpotProfiles.ensure();
    if (cachedSpotsSource === profiles && Array.isArray(cachedAssignableSpots)) {
        return cachedAssignableSpots.map((spot) => ({ ...spot }));
    }
    const items = [];
    for (const spot of profiles) {
        if (!spot || spot.raidBoss === true) continue;
        const center = spot.center || null;
        const minLevel = Number(spot.minLevel || 1);
        const maxLevel = Number(spot.maxLevel || minLevel);
        const avgLevel = Number(spot.avgLevel || minLevel);
        const areaName = spot.area?.name || (center ? WorldAreaCatalog.resolve(center)?.name : null) || null;
        const regionGroup = center && Number.isFinite(Number(center.locX)) && Number.isFinite(Number(center.locY))
            ? TownRespawn.getRegionGroup(Number(center.locX), Number(center.locY), Number(center.locZ ?? 0))
            : null;
        const region = (regionGroup && TownRespawn.towns?.[regionGroup]?.name) || null;
        items.push({
            id: String(spot.id),
            name: String(spot.name || spot.id),
            minLevel,
            maxLevel,
            avgLevel,
            areaName,
            region
        });
    }
    items.sort((a, b) => (
        a.avgLevel - b.avgLevel
        || a.name.localeCompare(b.name)
        || a.id.localeCompare(b.id)
    ));
    cachedSpotsSource = profiles;
    cachedAssignableSpots = items;
    return items.map((spot) => ({ ...spot }));
}

function listStandbyTowns() {
    return ClanBotControlPolicy.listStandbyTowns();
}

function getClassPlanOptions(currentClassId) {
    const branches = ClassProgression.reachableBranches(currentClassId);
    return {
        currentClassId: Number(currentClassId),
        editable: branches.length > 0,
        reachableBranches: branches
    };
}

function getControlOptions(currentClassId, currentLevel = 1, currentControl = null) {
    const classOptions = getClassPlanOptions(currentClassId);
    const effectiveCap = ProgressionCap.effectiveLevelCap();
    const minLevelLock = Math.max(1, Math.min(effectiveCap, Math.floor(Number(currentLevel) || 1)));
    const summary = ClanBotControlPolicy.normalizeControlSummary(currentControl);
    return {
        ...classOptions,
        minLevelLock,
        maxLevelLock: effectiveCap,
        combatStances: [...ClanBotControlPolicy.COMBAT_STANCES],
        buffModes: [...ClanBotControlPolicy.BUFF_MODES],
        directives: [...ClanBotControlPolicy.DIRECTIVES],
        standbyTowns: listStandbyTowns(),
        directive: summary.directive,
        assignedSpotId: summary.assignedSpotId,
        standbyTown: summary.standbyTown
    };
}

function applyHotDirectiveReaction(session, result) {
    const directiveChanged = Array.isArray(result.changedKeys) && result.changedKeys.some(
        (key) => key === 'directive' || key === 'assignedSpotId' || key === 'standbyTown'
    );
    if (!directiveChanged) return;
    const actor = session.actor;
    if (!actor || ClanBotControlPolicy.hasHigherPriorityDuty(session, actor)) return;

    const directive = result.directive || 'auto';
    if (session.spotRelocation) {
        const relocationMismatch = directive === 'standby_town'
            || directive === 'earn_adena'
            || (directive === 'farm_spot' && String(session.spotRelocation.spotId || '') !== String(result.assignedSpotId || ''));
        if (relocationMismatch) {
            try {
                invoke('GameServer/Bot/AI/BotSpotTravel').cancel(session, actor, 'clan_directive_changed');
            } catch (_) {
                session.spotRelocation = undefined;
            }
        }
    }

    if (directive !== 'standby_town') {
        delete session.standbyTownHold;
        delete session.standbyTravel;
        if (!actor.isDead?.()) {
            const hpRatio = Number(actor.fetchHp?.() || 0) / Math.max(1, Number(actor.fetchMaxHp?.() || 1));
            const mpRatio = Number(actor.fetchMp?.() || 0) / Math.max(1, Number(actor.fetchMaxMp?.() || 1));
            const floor = SurvivalFloor.forActor(actor, session.coldLifeState);
            const needsRest = Boolean(floor?.action === 'rest' || RestPolicy.needsRest(actor, hpRatio, mpRatio));
            const idleShopping = session.plan === 'shopping'
                && !session.companionShopping
                && !session.shoppingTarget
                && !session.townEscape;
            if ((session.plan === 'resting' && !needsRest) || idleShopping) {
                actor.state?.setSeated?.(false);
                session.plan = 'hunting';
            }
        }
        return;
    }

    session.pendingFarmDepartureAnnouncement = false;
    if (actor.isDead?.()) return;
    let inCombat = false;
    try {
        inCombat = invoke('GameServer/Bot/AI/BotTownTravel').inCombat(session, actor);
    } catch (_) {
        inCombat = Boolean(session.currentTargetId || actor.state?.fetchHits?.() || actor.state?.fetchCasts?.());
    }
    if (inCombat || session.plan === 'shopping' || session.plan === 'crafting') return;

    const targetTown = ClanBotControlPolicy.resolveStandbyTown(session, {}, actor);
    if (ClanBotControlPolicy.isAtStandbyTown(session, targetTown, actor)) {
        session.currentSpot = null;
        session.standbyTownHold = targetTown.name;
        session.plan = 'resting';
    }
}

function syncHotSession(session, result) {
    if (!session) return false;
    session.clanControl = { ...result.clanControl };
    session.playerManagedClan = true;
    const revision = Math.max(0, Number(result.row?.simulationRevision || 0));
    const clearStandbyHold = result.directive !== 'standby_town';
    for (const key of ['coldLifeState', 'coldCraftState']) {
        const state = session[key];
        if (!state) continue;
        const stats = {
            ...(state.stats || {}),
            clanControl: { ...result.clanControl },
            role: result.role
        };
        if (clearStandbyHold && stats.standbyTownHold) {
            delete stats.standbyTownHold;
        }
        if (result.equipmentPlanCleared && !isClanEquipmentPlan(stats.equipmentPlan)) {
            delete stats.equipmentPlan;
        }
        const party = state.party && !state.party.partyId
            ? { ...state.party, role: result.role }
            : state.party;
        session[key] = {
            ...state,
            ...(party ? { party } : {}),
            playerManagedClan: true,
            stats,
            simulation: { ...(state.simulation || {}), revision }
        };
    }
    if (session.botStatus) {
        session.botStatus = { ...session.botStatus, role: result.role };
    }
    try {
        invoke('GameServer/Bot/AI/BotSupportPlanner').invalidatePartyActionCache?.();
    } catch (_) {
        // Ignore if support planner is unavailable in isolated unit contexts.
    }
    applyHotDirectiveReaction(session, result);
    BotLifeState.notifyNearFacts(session, 'clan_bot_control');
    try {
        invoke('GameServer/Bot/BotAI').wakeup?.(session, { urgent: true });
    } catch (_) {
        // Ignore if BotAI is unavailable in isolated unit contexts.
    }
    return true;
}

async function updateControl({ clanId, characterId, patch } = {}) {
    const clan = Number(clanId);
    const id = Number(characterId);
    if (!Number.isInteger(clan) || clan <= 0 || !Number.isInteger(id) || id <= 0) {
        return { ok: false, code: 'invalid_target' };
    }
    const patchValidation = ClanBotControlPolicy.validatePatchStructure(patch);
    if (!patchValidation.ok) {
        return { ok: false, code: patchValidation.code };
    }

    return BotLifeState.serializeClanLevelUp(id, async () => {
        const existingSession = BotManager.findSessionById(id);
        const liveLevel = Number(existingSession?.actor?.fetchLevel?.() || 0) || undefined;
        const result = await Database.updateClanBotControl({
            clanId: clan,
            characterId: id,
            patch,
            liveLevel
        });
        if (!result?.ok) return result;

        if (result.classPlanChanged) {
            ColdCombatProfile.forgetBuild(result.characterId);
        }
        BotLifeState.acceptClanBotControlState(result.row);

        const session = BotManager.findSessionById(result.characterId) || existingSession;
        const hotSynced = syncHotSession(session, result);

        return {
            ok: true,
            clanId: result.clanId,
            characterId: result.characterId,
            changed: result.changed,
            changedKeys: result.changedKeys,
            classPlanChanged: result.classPlanChanged,
            previousClassPlan: result.previousClassPlan,
            classPlan: result.classPlan,
            levelLock: result.levelLock,
            combatStance: result.combatStance,
            buffMode: result.buffMode,
            supportOnly: result.supportOnly,
            spoilFirst: result.spoilFirst,
            directive: result.directive,
            assignedSpotId: result.assignedSpotId,
            standbyTown: result.standbyTown,
            clanControl: result.clanControl,
            role: result.role,
            equipmentPlanCleared: result.equipmentPlanCleared,
            simulationRevision: Number(result.row?.simulationRevision || 0),
            hotSynced
        };
    });
}

async function setClassPlan({ clanId, characterId, classPlan } = {}) {
    return updateControl({
        clanId,
        characterId,
        patch: { classPlan }
    });
}

module.exports = {
    CONTROL_PATCH_KEYS: ClanBotControlPolicy.CONTROL_PATCH_KEYS,
    COMBAT_STANCES: ClanBotControlPolicy.COMBAT_STANCES,
    BUFF_MODES: ClanBotControlPolicy.BUFF_MODES,
    DIRECTIVES: ClanBotControlPolicy.DIRECTIVES,
    isClanEquipmentPlan,
    listAssignableSpots,
    listStandbyTowns,
    getClassPlanOptions,
    getControlOptions,
    setClassPlan,
    updateControl
};
