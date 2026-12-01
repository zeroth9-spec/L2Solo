'use strict';

const Database = invoke('Database');
const ClassProgression = invoke('GameServer/ClassProgression');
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

function syncHotSession(session, result) {
    if (!session) return false;
    session.clanControl = { ...result.clanControl };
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
            stats,
            simulation: { ...(state.simulation || {}), revision }
        };
    }
    if (session.botStatus) {
        session.botStatus = { ...session.botStatus, role: result.role };
    }
    BotLifeState.notifyNearFacts(session, 'clan_bot_control');
    return true;
}

async function setClassPlan({ clanId, characterId, classPlan } = {}) {
    const clan = Number(clanId);
    const id = Number(characterId);
    if (!Number.isInteger(clan) || clan <= 0 || !Number.isInteger(id) || id <= 0) {
        return { ok: false, code: 'invalid_target' };
    }

    return BotLifeState.serializeClanLevelUp(id, async () => {
        const result = await Database.updateClanBotControl({
            clanId: clan,
            characterId: id,
            classPlan
        });
        if (!result?.ok) return result;

        ColdCombatProfile.forgetBuild(result.characterId);
        BotLifeState.acceptClanBotControlState(result.row);

        const session = BotManager.findSessionById(result.characterId);
        const hotSynced = syncHotSession(session, result);

        return {
            ok: true,
            clanId: result.clanId,
            characterId: result.characterId,
            changed: result.changed,
            previousClassPlan: result.previousClassPlan,
            classPlan: result.classPlan,
            clanControl: result.clanControl,
            role: result.role,
            equipmentPlanCleared: result.equipmentPlanCleared,
            simulationRevision: Number(result.row?.simulationRevision || 0),
            hotSynced
        };
    });
}

async function updateControl({ clanId, characterId, patch = {} } = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, code: 'invalid_control_patch' };
    }
    if (!Object.hasOwn(patch, 'classPlan')) {
        return { ok: false, code: 'invalid_control_patch' };
    }
    return setClassPlan({
        clanId,
        characterId,
        classPlan: patch.classPlan
    });
}

module.exports = {
    isClanEquipmentPlan,
    getClassPlanOptions,
    setClassPlan,
    updateControl
};
