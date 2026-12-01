'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rootDir = path.resolve(__dirname, '..');
const isolated = require('./helpers/isolatedSocialDatabase')('clan-bot-class-plan', rootDir);
require('./helpers/databaseIsolation');
const { DatabaseSync } = require('node:sqlite');

require('../src/Global');

isolated.assertConfigured(options.default);
const DataCache = invoke('GameServer/DataCache');
DataCache.init();

const ClassProgression = invoke('GameServer/ClassProgression');
const BotClassProgression = invoke('GameServer/Bot/BotClassProgression');
const BotRoles = invoke('GameServer/Bot/AI/BotRoles');
const GearAcquisitionPlanner = invoke('GameServer/Bot/AI/GearAcquisitionPlanner');
const SpotValueTable = invoke('GameServer/Bot/AI/SpotValueTable');
const ColdCombatProfile = invoke('GameServer/Bot/Population/ColdCombatProfile');
const ColdClassPolicy = invoke('GameServer/Bot/Population/ColdClassPolicy');
const SavedStats = invoke('GameServer/Bot/SavedStats');
const ColdStateWire = invoke('GameServer/Bot/Population/ColdStateWire');
const ColdStateDelta = require('../src/GameServer/Bot/Population/ColdStateDelta');
const ColdSimulationOwner = invoke('GameServer/Bot/Population/ColdSimulationOwner');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BotManager = invoke('GameServer/Bot/BotManager');
const BotSkillTraining = invoke('GameServer/Bot/BotSkillTraining');
const ClanService = invoke('GameServer/Clan/ClanService');
const ClanBotControlService = invoke('GameServer/Clan/ClanBotControlService');
const Database = invoke('Database');

const databasePath = isolated.world;

function removeDatabaseFiles() {
    [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]
        .forEach((file) => fs.rmSync(file, { force: true }));
}

function findIdForNext(classId, level, predicate) {
    for (let id = 100001; id < 150000; id++) {
        if (predicate(BotClassProgression.nextClass(classId, level, id), id)) return id;
    }
    throw new Error(`Could not find id matching progression predicate for class ${classId}`);
}

function testPureTreeAndProgression() {
    assert.deepStrictEqual(ClassProgression.reachableBranches(0), [88, 89, 90, 91, 92, 93]);
    assert.deepStrictEqual(ClassProgression.reachableBranches(7), [92, 93]);
    assert.deepStrictEqual(ClassProgression.reachableBranches(11), [94, 95, 96]);
    assert.deepStrictEqual(ClassProgression.reachableBranches(9), []);
    assert.deepStrictEqual(ClassProgression.reachableBranches(92), []);

    assert.deepStrictEqual(ClassProgression.validateClassPlan(0, null), { ok: true, classPlan: null });
    assert.deepStrictEqual(ClassProgression.validateClassPlan(0, 92), { ok: true, classPlan: 92 });
    assert.deepStrictEqual(ClassProgression.validateClassPlan(7, '93'), { ok: true, classPlan: 93 });
    assert.strictEqual(ClassProgression.validateClassPlan(0, 94).ok, false);
    assert.strictEqual(ClassProgression.validateClassPlan(0, 94).code, 'unreachable_class_plan');
    assert.strictEqual(ClassProgression.validateClassPlan(0, 99).ok, false);
    assert.strictEqual(ClassProgression.validateClassPlan(0, 99).code, 'unreachable_class_plan');
    assert.strictEqual(ClassProgression.validateClassPlan(7, 88).ok, false);
    assert.strictEqual(ClassProgression.validateClassPlan(7, 88).code, 'unreachable_class_plan');
    assert.strictEqual(ClassProgression.validateClassPlan(7, 9).ok, false);
    assert.strictEqual(ClassProgression.validateClassPlan(7, 9).code, 'invalid_class_plan');
    assert.strictEqual(ClassProgression.validateClassPlan(9, 92).code, 'class_branch_locked');
    assert.strictEqual(ClassProgression.validateClassPlan(9, null).code, 'class_branch_locked');
    assert.strictEqual(ClassProgression.validateClassPlan(92, null).code, 'class_branch_locked');

    assert.strictEqual(ClassProgression.nextStepToward(0, 92), 7);
    assert.strictEqual(ClassProgression.nextStepToward(7, 92), 9);
    assert.strictEqual(ClassProgression.nextStepToward(9, 92), 92);
    assert.strictEqual(ClassProgression.nextStepToward(92, 92), null);
    assert.strictEqual(ClassProgression.nextStepToward(1, 92), null);

    // Ensure futureClass with explicit classPlan neither reads nor pollutes futureMemo.
    const thRogueId = findIdForNext(7, 40, (picked) => picked === 8);
    assert.strictEqual(BotClassProgression.futureClass(7, thRogueId), 8);
    assert.strictEqual(BotClassProgression.futureClass(7, thRogueId, 92), 9);
    assert.strictEqual(BotClassProgression.futureClass(7, thRogueId), 8, 'futureMemo must not be polluted by classPlan');

    // Fresh un-memoized id: query with classPlan first, then without classPlan.
    const thFreshId = findIdForNext(7, 40, (picked, id) => picked === 8 && id !== thRogueId);
    assert.strictEqual(BotClassProgression.futureClass(7, thFreshId, 92), 9);
    assert.strictEqual(BotClassProgression.futureClass(7, thFreshId), 8, 'unplanned futureClass must stay deterministic');

    const nonRogueFighterId = findIdForNext(0, 20, (picked) => picked !== 7);
    assert.deepStrictEqual(
        BotClassProgression.plan({ classId: 0, level: 76, seed: nonRogueFighterId, classPlan: 92 }),
        { classId: 92, transitions: [7, 9, 92] }
    );
    assert.strictEqual(
        BotClassProgression.nextClass(0, 20, nonRogueFighterId, 92),
        7
    );

    // Split-kit role & cold profile obey classPlan only when playerManagedClan !== false.
    const managedRogueState = {
        characterId: thRogueId,
        accountName: 'bot_pop_1',
        level: 30,
        playerManagedClan: true,
        stats: { classId: 7, clanId: 10, clanControl: { classPlan: 92 } },
        inventory: {}
    };
    assert.strictEqual(BotRoles.kitClassId(managedRogueState), 9);
    assert.strictEqual(BotRoles.inferRole(managedRogueState), 'archer');
    assert.strictEqual(GearAcquisitionPlanner.roleFor(managedRogueState), 'archer');
    assert.strictEqual(SpotValueTable.roleFor(managedRogueState), '9');
    const coldProfileManaged = ColdCombatProfile.profileFor(managedRogueState, Date.now(), { store: false });
    assert.strictEqual(coldProfileManaged.classPlan, 92);
    const coldSelectActor = ColdClassPolicy.actorFor(coldProfileManaged, { hp: 100, mp: 100, cooldowns: {}, time: 0 });
    assert.strictEqual(BotRoles.inferRole(coldSelectActor), 'archer');

    // Non-player_managed clan ignores clanControl completely.
    const autoRogueState = { ...managedRogueState, playerManagedClan: false };
    assert.strictEqual(BotRoles.kitClassId(autoRogueState), 8);
    assert.strictEqual(BotRoles.inferRole(autoRogueState), 'dagger');
    assert.strictEqual(SpotValueTable.roleFor(autoRogueState), '8');

    // Summoner split-kit check (Wizard 11 -> Warlock 14 -> Arcana Lord 96).
    const sorcWizardId = findIdForNext(11, 40, (picked) => picked === 12);
    assert.strictEqual(BotRoles.isSummoner({
        characterId: sorcWizardId,
        accountName: 'bot_pop_2',
        playerManagedClan: true,
        stats: { classId: 11, clanId: 10, clanControl: { classPlan: 96 } }
    }), true);
    assert.strictEqual(BotRoles.isSummoner({
        characterId: sorcWizardId,
        accountName: 'bot_pop_2',
        playerManagedClan: false,
        stats: { classId: 11, clanId: 10, clanControl: { classPlan: 96 } }
    }), false);
}

function seedDatabase(ids) {
    removeDatabaseFiles();
    const seed = new DatabaseSync(databasePath);
    seed.exec(fs.readFileSync(path.join(rootDir, 'database', 'sql', 'sqlite.sql'), 'utf8'));

    const insertAccount = seed.prepare('INSERT INTO accounts(username, password) VALUES (?, ?)');
    for (const account of [
        'managed_leader', 'player_member',
        'bot_pop_fighter', 'bot_pop_rogue', 'bot_pop_locked', 'bot_pop_hot',
        'bot_pop_auto_leader', 'bot_pop_auto_member', 'bot_pop_solo', 'bot_pop_expel'
    ]) {
        insertAccount.run(account, 'test-only');
    }

    const insertCharacter = seed.prepare(`INSERT INTO characters(
        id, username, name, classId, race, level, maxHp, maxMp,
        sex, face, hair, hairColor, locX, locY, locZ, clanId, clanPrivileges
    ) VALUES (?, ?, ?, ?, ?, ?, 500, 250, 0, 0, 0, 0, 83400, 148600, -3400, ?, ?)`);

    insertCharacter.run(ids.leader, 'managed_leader', 'ManagedLead', 4, 0, 60, ids.managedClan, 2047);
    insertCharacter.run(ids.playerMember, 'player_member', 'HumanMember', 0, 0, 15, ids.managedClan, 0);
    insertCharacter.run(ids.botFighter, 'bot_pop_fighter', 'BotFighter', 0, 0, 76, ids.managedClan, 0);
    insertCharacter.run(ids.botRogue, 'bot_pop_rogue', 'BotRogue', 7, 0, 30, ids.managedClan, 0);
    insertCharacter.run(ids.botLocked, 'bot_pop_locked', 'BotLocked', 9, 0, 55, ids.managedClan, 0);
    insertCharacter.run(ids.botHot, 'bot_pop_hot', 'BotHot', 7, 0, 40, ids.managedClan, 0);
    insertCharacter.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead', 4, 0, 60, ids.autoClan, 2047);
    insertCharacter.run(ids.autoMember, 'bot_pop_auto_member', 'AutoRogue', 7, 0, 30, ids.autoClan, 0);
    insertCharacter.run(ids.botSolo, 'bot_pop_solo', 'SoloRogue', 7, 0, 30, 0, 0);
    insertCharacter.run(ids.botExpel, 'bot_pop_expel', 'ExpelRogue', 7, 0, 30, ids.autoClan, 0);

    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.managedClan, 'ManagedClan', ids.leader);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.autoClan, 'AutoClan', ids.autoLeader);
    seed.prepare(`INSERT INTO clan_simulation_clans(clanId, version, mode, createdAt, updatedAt, stateJson)
        VALUES (?, 1, 'autonomous', 1000, 1000, ?)`)
        .run(ids.autoClan, JSON.stringify({
            clanId: ids.autoClan,
            mode: 'autonomous',
            leaderId: ids.autoLeader,
            memberIds: [ids.autoLeader, ids.autoMember, ids.botExpel]
        }));

    // Give botRogue a weapon item in items table to verify inventory never breaks.
    seed.prepare(`INSERT INTO items(id, selfId, name, amount, enchant, equipped, slot, characterId)
        VALUES (900001, 224, 'Maingauche', 1, 0, 1, 7, ?)`).run(ids.botRogue);

    const insertLife = seed.prepare(`INSERT INTO bot_life_state(
        characterId, accountName, characterName, level, activity, phase,
        inventorySummary, statsJson, simulationRevision, updatedAt
    ) VALUES (?, ?, ?, ?, 'hunting', 'cold', ?, ?, 1, 1000)`);

    const weaponSummary = JSON.stringify({
        '224': { selfId: 224, name: 'Maingauche', amount: 1, stackable: false, equipped: true, slot: 7, instances: [{ id: 900001, amount: 1, equipped: true, slot: 7, enchant: 0 }] }
    });

    insertLife.run(ids.botFighter, 'bot_pop_fighter', 'BotFighter', 76, '{}', JSON.stringify({
        generatedCold: true, classId: 0, role: 'dps', clanId: ids.managedClan
    }));
    insertLife.run(ids.botRogue, 'bot_pop_rogue', 'BotRogue', 30, weaponSummary, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.botLocked, 'bot_pop_locked', 'BotLocked', 55, '{}', JSON.stringify({
        generatedCold: true, classId: 9, role: 'archer', clanId: ids.managedClan
    }));
    insertLife.run(ids.botHot, 'bot_pop_hot', 'BotHot', 40, weaponSummary, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead', 60, '{}', JSON.stringify({
        generatedCold: true, classId: 4, role: 'tank', clanId: ids.autoClan
    }));
    insertLife.run(ids.autoMember, 'bot_pop_auto_member', 'AutoRogue', 30, '{}', JSON.stringify({
        generatedCold: true, classId: 7, role: 'dagger', clanId: ids.autoClan, clanControl: { classPlan: 92 }
    }));
    insertLife.run(ids.botSolo, 'bot_pop_solo', 'SoloRogue', 30, '{}', JSON.stringify({
        generatedCold: true, classId: 7, role: 'dagger', clanId: 0
    }));
    insertLife.run(ids.botExpel, 'bot_pop_expel', 'ExpelRogue', 30, '{}', JSON.stringify({
        generatedCold: true, classId: 7, role: 'dagger', clanId: ids.autoClan, clanControl: { classPlan: 92 }
    }));

    seed.close();
}

async function main() {
    testPureTreeAndProgression();

    const nonRogueFighterId = findIdForNext(0, 20, (picked) => picked !== 7);
    const thRogueId = findIdForNext(7, 40, (picked) => picked === 8);
    // Offset high enough to avoid colliding with test ids while preserving exact progression hash for BotRogue/BotFighter.
    const ids = {
        managedClan: 7200001,
        autoClan: 7200002,
        leader: 7100001,
        playerMember: 7100002,
        botFighter: nonRogueFighterId,
        botRogue: thRogueId,
        botLocked: 7100005,
        botHot: thRogueId + 100000,
        autoLeader: 7100007,
        autoMember: thRogueId + 200000,
        botSolo: 7100009,
        botExpel: 7100010
    };
    // Ensure autoMember & botHot also default to Treasure Hunter (8) when unplanned.
    while (BotClassProgression.nextClass(7, 40, ids.botHot) !== 8) ids.botHot++;
    while (BotClassProgression.nextClass(7, 40, ids.autoMember) !== 8 || ids.autoMember === ids.botHot) ids.autoMember++;

    seedDatabase(ids);
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();

    try {
        const synced = await Database.syncPlayerManagedClan(ids.managedClan);
        assert.strictEqual(synced.ok, true);
        assert.strictEqual(synced.mode, 'player_managed');

        // 1. Class plan options helper
        assert.deepStrictEqual(ClanBotControlService.getClassPlanOptions(7), {
            currentClassId: 7,
            editable: true,
            reachableBranches: [92, 93]
        });
        assert.deepStrictEqual(ClanBotControlService.getClassPlanOptions(9), {
            currentClassId: 9,
            editable: false,
            reachableBranches: []
        });

        // 2. Validation rejections in ClanBotControlService
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.autoClan, characterId: ids.autoMember, classPlan: 92
        })).code, 'target_not_player_managed');
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botSolo, classPlan: 92
        })).code, 'not_clan_member');
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.playerMember, classPlan: 92
        })).code, 'target_not_bot');
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 88
        })).code, 'unreachable_class_plan');
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 99
        })).code, 'unreachable_class_plan');
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botLocked, classPlan: 92
        })).code, 'class_branch_locked');
        assert.strictEqual((await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botLocked, classPlan: null
        })).code, 'class_branch_locked');

        // 3. Successful setClassPlan on cold bot + personal equipmentPlan reset + inventory preserved
        const beforeInv = JSON.stringify(BotLifeState.cachedState(ids.botRogue).inventory);
        const setRes = await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 92
        });
        assert.strictEqual(setRes.ok, true);
        assert.strictEqual(setRes.changed, true);
        assert.strictEqual(setRes.classPlan, 92);
        assert.strictEqual(setRes.role, 'archer');
        assert.strictEqual(setRes.equipmentPlanCleared, true);

        const cachedRogue = BotLifeState.cachedState(ids.botRogue);
        assert.deepStrictEqual(cachedRogue.stats.clanControl, { classPlan: 92 });
        assert.strictEqual(cachedRogue.stats.role, 'archer');
        assert.strictEqual(cachedRogue.stats.equipmentPlan, undefined);
        assert.strictEqual(JSON.stringify(cachedRogue.inventory), beforeInv, 'inventory must remain untouched');
        assert.strictEqual(BotRoles.kitClassId(cachedRogue), 9);

        // Re-submitting identical classPlan must NOT clear personal equipmentPlan.
        const withPersonalPlan = await BotLifeState.upsertState({
            ...cachedRogue,
            stats: {
                ...cachedRogue.stats,
                equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 280, slot: 14 } }
            }
        }, 'test_personal_plan');
        assert.ok(withPersonalPlan.stats.equipmentPlan);
        const sameRes = await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 92
        });
        assert.strictEqual(sameRes.ok, true);
        assert.strictEqual(sameRes.changed, false);
        assert.strictEqual(sameRes.equipmentPlanCleared, false);
        assert.ok(BotLifeState.cachedState(ids.botRogue).stats.equipmentPlan, 'no-op change keeps personal plan');

        // 4. Clan-owned equipmentPlan must NOT be cleared when classPlan changes
        const clanGoalPlan = {
            status: 'active',
            strategy: 'npc',
            target: { selfId: 280, slot: 14 },
            clanGoal: { clanId: ids.managedClan, goalKey: 'goal-1', orderId: 42 }
        };
        const withClanPlan = await BotLifeState.upsertState({
            ...BotLifeState.cachedState(ids.botRogue),
            stats: {
                ...BotLifeState.cachedState(ids.botRogue).stats,
                equipmentPlan: clanGoalPlan
            }
        }, 'test_clan_plan');
        assert.deepStrictEqual(withClanPlan.stats.equipmentPlan, clanGoalPlan);
        const changeToDaggerRes = await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 93
        });
        assert.strictEqual(changeToDaggerRes.ok, true);
        assert.strictEqual(changeToDaggerRes.changed, true);
        assert.strictEqual(changeToDaggerRes.role, 'dagger');
        assert.strictEqual(changeToDaggerRes.equipmentPlanCleared, false);
        assert.deepStrictEqual(BotLifeState.cachedState(ids.botRogue).stats.equipmentPlan, clanGoalPlan,
            'clan-owned equipmentPlan must survive classPlan change');

        // Switch back to 92 for worker survival tests.
        await ClanBotControlService.setClassPlan({ clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 92 });

        // 5. Cold-simulation serialization & worker commit survival
        const currentRogue = BotLifeState.cachedState(ids.botRogue);
        const wirePacked = ColdStateWire.packState(currentRogue);
        const wireUnpacked = ColdStateWire.unpackState(wirePacked);
        assert.deepStrictEqual(wireUnpacked.stats.clanControl, { classPlan: 92 });

        const { body, mind } = SavedStats.split(currentRogue.stats);
        assert.deepStrictEqual(SavedStats.merge(body, mind).clanControl, { classPlan: 92 });
        assert.strictEqual(Object.hasOwn(mind, 'clanControl'), false, 'clanControl must stay in statsJson body');

        const delta = ColdStateDelta.create({ stats: { a: 1 } }, currentRogue);
        assert.deepStrictEqual(ColdStateDelta.apply({ stats: { a: 1 } }, delta).stats.clanControl, { classPlan: 92 });

        const patch = ColdSimulationOwner.persistencePatch(currentRogue, Date.now());
        assert.deepStrictEqual(JSON.parse(patch.statsJson).clanControl, { classPlan: 92 });

        // Simulate a cold worker tick that holds an OLD/MISSING clanControl in proposed nextState.
        const workerStaleProposed = {
            ...currentRogue,
            exp: currentRogue.exp + 500,
            stats: {
                ...currentRogue.stats,
                clanControl: { classPlan: 93 }, // stale worker value!
                lastReason: 'cold_hunt_step'
            }
        };
        const [commitResult] = await ColdSimulationOwner.commitBatch([{
            revision: currentRogue.simulation.revision,
            nextState: workerStaleProposed,
            proposal: { bagChanged: false }
        }], { timestamp: Date.now() });
        assert.strictEqual(commitResult.ok, true, `cold commit failed: ${JSON.stringify(commitResult)}`);
        assert.deepStrictEqual(BotLifeState.cachedState(ids.botRogue).stats.clanControl, { classPlan: 92 },
            'cache after cold commit must preserve DB clanControl');
        const [dbAfterCommit] = await Database.execute([
            'SELECT statsJson, simulationRevision FROM bot_life_state WHERE characterId = ?',
            [ids.botRogue]
        ]);
        assert.deepStrictEqual(JSON.parse(dbAfterCommit.statsJson).clanControl, { classPlan: 92 },
            'DB statsJson after cold commit must preserve clanControl');

        // Stale-snapshot BotLifeState.upsertState without clanControl must also NOT erase DB clanControl.
        const staleSaved = await BotLifeState.upsertState({
            ...BotLifeState.cachedState(ids.botRogue),
            stats: { classId: 7, clanId: ids.managedClan, role: 'dagger' }
        }, 'stale_main_save');
        assert.deepStrictEqual(staleSaved.stats.clanControl, { classPlan: 92 },
            'BotLifeState.save must preserve DB clanControl against stale writes');

        // Stale-revision worker commit after a newer setClassPlan must be refused stale_revision.
        const revBefore = BotLifeState.cachedState(ids.botRogue).simulation.revision;
        await ClanBotControlService.setClassPlan({ clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 93 });
        const [staleCommit] = await ColdSimulationOwner.commitBatch([{
            revision: revBefore,
            nextState: { ...BotLifeState.cachedState(ids.botRogue), exp: 9999 },
            proposal: { bagChanged: false }
        }], { timestamp: Date.now() });
        assert.strictEqual(staleCommit.ok, false);
        assert.strictEqual(staleCommit.reason, 'stale_revision');
        assert.deepStrictEqual(BotLifeState.cachedState(ids.botRogue).stats.clanControl, { classPlan: 93 });

        // 6. Progression at 20/40/76 strictly follows classPlan in DB, while autonomous ignores it
        await ClanBotControlService.setClassPlan({ clanId: ids.managedClan, characterId: ids.botFighter, classPlan: 92 });
        const progressed = await BotLifeState.reviewTrainingAfterCommit(BotLifeState.cachedState(ids.botFighter));
        assert.strictEqual(progressed.stats.classId, 92);
        assert.deepStrictEqual(progressed.stats.classTransitions, [7, 9, 92]);
        assert.strictEqual(progressed.stats.role, 'archer');

        // Autonomous bot has stats.clanControl = { classPlan: 92 }, but autonomous clan ignores it (uses TH=8).
        const autoState = BotLifeState.cachedState(ids.autoMember);
        assert.strictEqual(BotRoles.kitClassId(autoState), 8);
        assert.strictEqual(BotRoles.inferRole(autoState), 'dagger');
        const leveledAuto = await BotLifeState.upsertState({ ...autoState, level: 40 }, 'test_level_40');
        const autoProgressed = await BotLifeState.reviewTrainingAfterCommit(leveledAuto);
        assert.strictEqual(autoProgressed.stats.classId, 8, 'autonomous clan bot must ignore stats.clanControl');

        // 7. Reset to null (Auto) & verify { classPlan: null } survives worker commit
        const resetRes = await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: null
        });
        assert.strictEqual(resetRes.ok, true);
        assert.strictEqual(resetRes.classPlan, null);
        assert.strictEqual(resetRes.role, 'dagger');
        const afterResetState = BotLifeState.cachedState(ids.botRogue);
        assert.deepStrictEqual(afterResetState.stats.clanControl, { classPlan: null });
        const [commitAfterNull] = await ColdSimulationOwner.commitBatch([{
            revision: afterResetState.simulation.revision,
            nextState: { ...afterResetState, stats: { ...afterResetState.stats, clanControl: { classPlan: 92 } } },
            proposal: { bagChanged: false }
        }], { timestamp: Date.now() });
        assert.strictEqual(commitAfterNull.ok, true);
        const [dbAfterNull] = await Database.execute([
            'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botRogue]
        ]);
        assert.deepStrictEqual(JSON.parse(dbAfterNull.statsJson).clanControl, { classPlan: null },
            'explicit { classPlan: null } must survive worker commit without collapsing to {}');

        // 8. Hot BotSession synchronization + BotSkillTraining.review
        let hotClassId = 7;
        const hotSession = {
            accountId: 'bot_pop_hot',
            botSession: true,
            botStatus: { role: 'dagger' },
            coldLifeState: { ...BotLifeState.cachedState(ids.botHot) },
            actor: {
                fetchId: () => ids.botHot,
                fetchClassId: () => hotClassId,
                setClassId: (next) => { hotClassId = Number(next); },
                fetchLevel: () => 40,
                fetchSp: () => 1000000,
                fetchClanId: () => ids.managedClan,
                skillset: {
                    fetchSkills: () => [],
                    populate: async () => {}
                },
                backpack: {
                    fetchItems: () => [{ fetchSelfId: () => 224, fetchAmount: () => 1 }]
                }
            }
        };
        hotSession.actor.session = hotSession;
        BotManager.sessions.push(hotSession);
        try {
            const hotSyncRes = await ClanBotControlService.setClassPlan({
                clanId: ids.managedClan, characterId: ids.botHot, classPlan: 92
            });
            assert.strictEqual(hotSyncRes.ok, true);
            assert.strictEqual(hotSyncRes.hotSynced, true);
            assert.strictEqual(hotSyncRes.equipmentPlanCleared, true);
            assert.deepStrictEqual(hotSession.clanControl, { classPlan: 92 });
            assert.deepStrictEqual(hotSession.coldLifeState.stats.clanControl, { classPlan: 92 });
            assert.strictEqual(hotSession.coldLifeState.stats.role, 'archer');
            assert.strictEqual(hotSession.coldLifeState.stats.equipmentPlan, undefined);
            assert.strictEqual(hotSession.botStatus.role, 'archer');

            const ActorModule = invoke(global.path.actor);
            const origCalc = ActorModule.calculateStats;
            ActorModule.calculateStats = () => {};
            try {
                const reviewResult = await BotSkillTraining.review(hotSession);
                assert.strictEqual(reviewResult.classId, 9, 'hot bot must advance to Hawkeye (9) via classPlan 92');
                assert.strictEqual(hotClassId, 9);
            } finally {
                ActorModule.calculateStats = origCalc;
            }

            // 9. Leaving / kick from clan clears stats.clanControl in DB, cache, and hot session
            await Database.removeCharacterFromClan(ids.botHot, 0);
            const [hotRowAfterKick] = await Database.execute([
                'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botHot]
            ]);
            assert.strictEqual(Object.hasOwn(JSON.parse(hotRowAfterKick.statsJson), 'clanControl'), false,
                'removing bot from clan must clear stats.clanControl in DB');
            assert.strictEqual(Object.hasOwn(BotLifeState.cachedState(ids.botHot).stats, 'clanControl'), false,
                'removing bot from clan must clear stats.clanControl in BotLifeState cache');
            assert.strictEqual(hotSession.clanControl, undefined, 'hot session clanControl must be cleared');
            assert.strictEqual(Object.hasOwn(hotSession.coldLifeState.stats, 'clanControl'), false);
        } finally {
            BotManager.sessions = BotManager.sessions.filter((entry) => entry !== hotSession);
        }

        // 10. Clan dissolve clears stats.clanControl on remaining members
        await ClanBotControlService.setClassPlan({
            clanId: ids.managedClan, characterId: ids.botRogue, classPlan: 92
        });
        await Database.dissolveClan({ clanId: ids.managedClan, leaderId: ids.leader });
        const [rogueAfterDissolve] = await Database.execute([
            'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botRogue]
        ]);
        assert.strictEqual(Object.hasOwn(JSON.parse(rogueAfterDissolve.statsJson), 'clanControl'), false,
            'dissolveClan must clear stats.clanControl');
        assert.strictEqual(Object.hasOwn(BotLifeState.cachedState(ids.botRogue).stats, 'clanControl'), false);

        // 11. Discipline expulsion clears stats.clanControl
        const nowAt = Date.now();
        await Database.execute([
            `INSERT INTO clan_social_memory(clanId, snapshotJson, updatedAt) VALUES (?, ?, ?)
             ON CONFLICT(clanId) DO UPDATE SET snapshotJson = excluded.snapshotJson, updatedAt = excluded.updatedAt`,
            [ids.autoClan, JSON.stringify({
                clanId: ids.autoClan,
                revision: 5,
                relations: [{
                    kind: 'character',
                    targetId: ids.botExpel,
                    discipline: {
                        stage: 'expulsion_pending',
                        score: 20,
                        at: nowAt - 1000,
                        stageAt: nowAt - 1000,
                        warningAt: nowAt - 3000,
                        probationAt: nowAt - 2000,
                        lastOffenseAt: nowAt - 1000,
                        reason: 'pk'
                    }
                }]
            }), nowAt]
        ]);
        const expelRes = await Database.expelDisciplinedClanMember(ids.autoClan, ids.botExpel, 5);
        assert.strictEqual(expelRes.ok, true, `expel failed: ${JSON.stringify(expelRes)}`);
        const [expelledRow] = await Database.execute([
            'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botExpel]
        ]);
        assert.strictEqual(Object.hasOwn(JSON.parse(expelledRow.statsJson), 'clanControl'), false,
            'expelDisciplinedClanMember must clear stats.clanControl');

        console.log('Clan bot class plan checks passed');
    } finally {
        await Database.close();
        fs.rmSync(isolated.directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
