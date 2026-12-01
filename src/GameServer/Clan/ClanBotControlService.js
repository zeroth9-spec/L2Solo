'use strict';

const Database = invoke('Database');
const ClassProgression = invoke('GameServer/ClassProgression');
const ProgressionCap = invoke('GameServer/Progression/ProgressionCap');
const ClanBotControlPolicy = invoke('GameServer/Clan/ClanBotControlPolicy');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BotManager = invoke('GameServer/Bot/BotManager');
const ColdCombatProfile = invoke('GameServer/Bot/Population/ColdCombatProfile');
const GearAcquisitionPlanner = invoke('GameServer/Bot/AI/GearAcquisitionPlanner');

function isClanEquipmentPlan(plan) {
    return Boolean(plan && (
        GearAcquisitionPlanner.isClanOwnedPlan(plan)
        || Number(plan?.clanGoal?.orderId || 0) > 0
    ));
}

function getClassPlanOptions(currentClassId) {
    const branches = ClassProgression.reachableBranches(currentClassId);
    return {
        currentClassId: Number(currentClassId),
        editable: branches.length > 0,
        reachableBranches: branches
    };
}

function getControlOptions(currentClassId, currentLevel = 1) {
    const classOptions = getClassPlanOptions(currentClassId);
    const effectiveCap = ProgressionCap.effectiveLevelCap();
    const minLevelLock = Math.max(1, Math.min(effectiveCap, Math.floor(Number(currentLevel) || 1)));
    return {
        ...classOptions,
        minLevelLock,
        maxLevelLock: effectiveCap,
        combatStances: [...ClanBotControlPolicy.COMBAT_STANCES],
        buffModes: [...ClanBotControlPolicy.BUFF_MODES]
    };
}

function syncHotSession(session, result) {
    if (!session) return false;
    session.clanControl = { ...result.clanControl };
    session.playerManagedClan = true;
    const revision = Math.max(0, Number(result.row?.simulationRevision || 0));
    for (const key of ['coldLifeState', 'coldCraftState']) {
        const state = session[key];
        if (!state) continue;
        const stats = {
            ...(state.stats || {}),
            clanControl: { ...result.clanControl },
            role: result.role
        };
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
    BotLifeState.notifyNearFacts(session, 'clan_bot_control');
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
    isClanEquipmentPlan,
    getClassPlanOptions,
    getControlOptions,
    setClassPlan,
    updateControl
};
