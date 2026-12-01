'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rootDir = path.resolve(__dirname, '..');
const isolated = require('./helpers/isolatedSocialDatabase')('clan-bot-stage2-control', rootDir);
require('./helpers/databaseIsolation');
const { DatabaseSync } = require('node:sqlite');

require('../src/Global');

isolated.assertConfigured(options.default);
const DataCache = invoke('GameServer/DataCache');
DataCache.init();

const ProgressionCap = invoke('GameServer/Progression/ProgressionCap');
const ExperienceReward = invoke('GameServer/Actor/Generics/ExperienceReward');
const CharacterWriteQueue = invoke('GameServer/Persistence/CharacterWriteQueue');
const ServerResponse = invoke('GameServer/Network/Response');
const BotClassProgression = invoke('GameServer/Bot/BotClassProgression');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BotManager = invoke('GameServer/Bot/BotManager');
const ColdSimulationOwner = invoke('GameServer/Bot/Population/ColdSimulationOwner');
const ColdStateWire = invoke('GameServer/Bot/Population/ColdStateWire');
const ColdStateDelta = require('../src/GameServer/Bot/Population/ColdStateDelta');
const NeedsEvaluator = invoke('GameServer/Bot/Goals/NeedsEvaluator');
const HotBotPolicyOverlay = invoke('GameServer/Bot/AI/HotBotPolicyOverlay');
const PartyBuffLoadout = invoke('GameServer/Bot/AI/PartyBuffLoadout');
const BotSupportPlanner = invoke('GameServer/Bot/AI/BotSupportPlanner');
const BotCombatUtility = invoke('GameServer/Bot/AI/BotCombatUtility');
const PendingSweep = invoke('GameServer/Bot/AI/PendingSweep');
const BotAI = invoke('GameServer/Bot/BotAI');
const C4SkillRules = invoke('GameServer/Skills/C4SkillRules');
const SpoilSweep = invoke('GameServer/Npc/SpoilSweep');
const World = invoke('GameServer/World/World');
const ClanService = invoke('GameServer/Clan/ClanService');
const ClanBotControlService = invoke('GameServer/Clan/ClanBotControlService');
const ClanBotControlPolicy = invoke('GameServer/Clan/ClanBotControlPolicy');
const Database = invoke('Database');

const databasePath = isolated.world;

function removeDatabaseFiles() {
    [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]
        .forEach((file) => fs.rmSync(file, { force: true }));
}

function findIdForNext(classId, level, predicate) {
    for (let id = 200001; id < 250000; id++) {
        if (predicate(BotClassProgression.nextClass(classId, level, id), id)) return id;
    }
    throw new Error(`Could not find id matching progression predicate for class ${classId}`);
}

function seedDatabase(ids) {
    removeDatabaseFiles();
    const seed = new DatabaseSync(databasePath);
    seed.exec(fs.readFileSync(path.join(rootDir, 'database', 'sql', 'sqlite.sql'), 'utf8'));

    const insertAccount = seed.prepare('INSERT INTO accounts(username, password) VALUES (?, ?)');
    for (const account of [
        'managed_leader',
        'bot_pop_rogue',
        'bot_pop_prophet',
        'bot_pop_spoiler',
        'bot_pop_hot',
        'bot_pop_high',
        'bot_pop_auto_leader',
        'bot_pop_auto_member'
    ]) {
        insertAccount.run(account, 'test-only');
    }

    const exp39 = Number(DataCache.experience[38]);
    const exp40 = Number(DataCache.experience[39]);
    const exp45 = Number(DataCache.experience[44]);

    const insertCharacter = seed.prepare(`INSERT INTO characters(
        id, username, name, classId, race, level, exp, sp, maxHp, maxMp,
        sex, face, hair, hairColor, locX, locY, locZ, clanId, clanPrivileges
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1000, 500, 0, 0, 0, 0, 83400, 148600, -3400, ?, ?)`);

    insertCharacter.run(ids.leader, 'managed_leader', 'ManagedLead', 4, 0, 60, Number(DataCache.experience[59]), ids.managedClan, 2047);
    insertCharacter.run(ids.botRogue, 'bot_pop_rogue', 'Stage2Rogue', 7, 0, 39, exp39, ids.managedClan, 0);
    insertCharacter.run(ids.botProphet, 'bot_pop_prophet', 'Stage2Prophet', 17, 0, 45, exp45, ids.managedClan, 0);
    insertCharacter.run(ids.botSpoiler, 'bot_pop_spoiler', 'Stage2Spoiler', 54, 4, 40, exp40, ids.managedClan, 0);
    insertCharacter.run(ids.botHot, 'bot_pop_hot', 'Stage2Hot', 7, 0, 40, exp40, ids.managedClan, 0);
    insertCharacter.run(ids.botHigh, 'bot_pop_high', 'Stage2High', 9, 0, 45, exp45, ids.managedClan, 0);
    insertCharacter.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead', 4, 0, 60, Number(DataCache.experience[59]), ids.autoClan, 2047);
    insertCharacter.run(ids.autoMember, 'bot_pop_auto_member', 'AutoMember', 7, 0, 40, exp40, ids.autoClan, 0);

    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.managedClan, 'ManagedStage2', ids.leader);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.autoClan, 'AutoStage2', ids.autoLeader);
    seed.prepare(`INSERT INTO clan_simulation_clans(clanId, version, mode, createdAt, updatedAt, stateJson)
        VALUES (?, 1, 'autonomous', 1000, 1000, ?)`)
        .run(ids.autoClan, JSON.stringify({
            clanId: ids.autoClan,
            mode: 'autonomous',
            leaderId: ids.autoLeader,
            memberIds: [ids.autoLeader, ids.autoMember]
        }));

    seed.prepare(`INSERT INTO items(id, selfId, name, amount, enchant, equipped, slot, characterId)
        VALUES (910001, 224, 'Maingauche', 1, 0, 1, 7, ?)`).run(ids.botRogue);

    const insertLife = seed.prepare(`INSERT INTO bot_life_state(
        characterId, accountName, characterName, level, exp, sp, activity, phase,
        inventorySummary, statsJson, simulationRevision, updatedAt
    ) VALUES (?, ?, ?, ?, ?, 0, 'hunting', 'cold', ?, ?, 1, 1000)`);

    const weaponSummary = JSON.stringify({
        '224': { selfId: 224, name: 'Maingauche', amount: 1, stackable: false, equipped: true, slot: 7, instances: [{ id: 910001, amount: 1, equipped: true, slot: 7, enchant: 0 }] }
    });

    insertLife.run(ids.botRogue, 'bot_pop_rogue', 'Stage2Rogue', 39, exp39, weaponSummary, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.botProphet, 'bot_pop_prophet', 'Stage2Prophet', 45, exp45, '{}', JSON.stringify({
        generatedCold: true, classId: 17, role: 'buffer', clanId: ids.managedClan
    }));
    insertLife.run(ids.botSpoiler, 'bot_pop_spoiler', 'Stage2Spoiler', 40, exp40, '{}', JSON.stringify({
        generatedCold: true, classId: 54, role: 'spoiler', clanId: ids.managedClan
    }));
    insertLife.run(ids.botHot, 'bot_pop_hot', 'Stage2Hot', 40, exp40, weaponSummary, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.botHigh, 'bot_pop_high', 'Stage2High', 45, exp45, '{}', JSON.stringify({
        generatedCold: true,
        classId: 9,
        role: 'archer',
        clanId: ids.managedClan,
        clanControl: { levelLock: 40, combatStance: 'ranged' }
    }));
    insertLife.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead', 60, Number(DataCache.experience[59]), '{}', JSON.stringify({
        generatedCold: true, classId: 4, role: 'tank', clanId: ids.autoClan
    }));
    insertLife.run(ids.autoMember, 'bot_pop_auto_member', 'AutoMember', 40, exp40, '{}', JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.autoClan,
        clanControl: { levelLock: 40, combatStance: 'aggressive', buffMode: 'minimal', supportOnly: true, spoilFirst: true }
    }));

    seed.close();
}

function makeSupportSkill(id, level = 1) {
    const semantic = C4SkillRules.resolve({ selfId: id, level });
    return {
        fetchSelfId: () => id,
        fetchLevel: () => level,
        fetchName: () => semantic.effect,
        fetchSemantic: () => semantic,
        fetchPassive: () => false,
        fetchConsumedMp: () => 10,
        fetchPower: () => 0,
        fetchTargetKind: () => semantic.target,
        fetchDistance: () => semantic.target === 'party' ? -1 : 600,
        fetchBuffTime: () => semantic.isDance ? 120000 : semantic.durationMs || 1200000
    };
}

function makeEnemySkill(id, { power = 80, cost = 15, range = 600, spell = false, skillType = C4SkillRules.DAMAGE } = {}) {
    return {
        fetchSelfId: () => id,
        fetchName: () => `Skill_${id}`,
        fetchPassive: () => false,
        fetchSkillType: () => skillType,
        fetchTargetKind: () => 'enemy',
        fetchSemantic: () => ({ skillType }),
        fetchPower: () => power,
        fetchConsumedMp: () => cost,
        fetchConsumedHp: () => 0,
        fetchDistance: () => range,
        fetchHitTime: () => 500,
        fetchSpell: () => spell
    };
}

function makeUtilitySkill(id, cost = 20) {
    return {
        fetchSelfId: () => id,
        fetchName: () => id === 254 ? 'Spoil' : 'Sweeper',
        fetchConsumedMp: () => cost
    };
}

function hotActor({ id, level, exp, sp = 0, karma = 0, clanId, classId = 7 }) {
    let currentLevel = level;
    let currentExp = exp;
    let currentSp = sp;
    let currentKarma = karma;
    const actor = {
        effects: {},
        fetchId: () => id,
        fetchName: () => `Bot_${id}`,
        fetchClassId: () => classId,
        fetchLevel: () => currentLevel,
        fetchExp: () => currentExp,
        fetchSp: () => currentSp,
        fetchKarma: () => currentKarma,
        fetchPvp: () => 0,
        fetchPk: () => 0,
        fetchClanId: () => clanId,
        setExpSp: (nextExp, nextSp) => { currentExp = nextExp; currentSp = nextSp; },
        setLevel: (nextLevel) => { currentLevel = nextLevel; },
        setKarma: (nextKarma) => { currentKarma = nextKarma; },
        refreshVitalsRegeneration: () => {},
        snapshot: () => ({ level: currentLevel, exp: currentExp, sp: currentSp, karma: currentKarma })
    };
    return actor;
}

async function main() {
    const thRogueId = findIdForNext(7, 40, (picked) => picked === 8);
    let hotId = thRogueId + 100000;
    while (BotClassProgression.nextClass(7, 40, hotId) !== 8) hotId++;
    let autoId = hotId + 1;
    while (BotClassProgression.nextClass(7, 40, autoId) !== 8) autoId++;

    const ids = {
        managedClan: 7300001,
        autoClan: 7300002,
        leader: 7310001,
        botRogue: thRogueId,
        botProphet: 7310003,
        botSpoiler: 7310004,
        botHot: hotId,
        botHigh: 7310006,
        autoLeader: 7310007,
        autoMember: autoId
    };

    seedDatabase(ids);
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();

    const originalResponse = {
        userInfo: ServerResponse.userInfo,
        consoleText: ServerResponse.consoleText,
        charInfo: ServerResponse.charInfo,
        relationChanged: ServerResponse.relationChanged
    };
    const originalExperienceWrite = CharacterWriteQueue.experience;
    const originalKarmaWrite = CharacterWriteQueue.karma;
    const ActorModule = invoke(global.path.actor);
    const originalLevelUp = ActorModule.levelUp;
    const originalCalcStats = ActorModule.calculateStats;
    const originalNow = Date.now;

    try {
        const synced = await Database.syncPlayerManagedClan(ids.managedClan);
        assert.strictEqual(synced.ok, true);
        assert.strictEqual(synced.mode, 'player_managed');

        // 1. Validation of updateControl & error codes
        const effectiveCap = ProgressionCap.effectiveLevelCap();
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: null
        })).code, 'invalid_control_patch');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: {}
        })).code, 'invalid_control_patch');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { unknownKey: true }
        })).code, 'invalid_control_patch');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { levelLock: 39 }
        })).code, 'level_lock_below_current');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { levelLock: effectiveCap + 1 }
        })).code, 'invalid_level_lock');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { levelLock: 40.5 }
        })).code, 'invalid_level_lock');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { levelLock: 'abc' }
        })).code, 'invalid_level_lock');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { levelLock: 0 }
        })).code, 'invalid_level_lock');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { combatStance: 'berserk' }
        })).code, 'invalid_combat_stance');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { buffMode: 'raid' }
        })).code, 'invalid_buff_mode');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { supportOnly: 'yes' }
        })).code, 'invalid_support_only');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botHot, patch: { spoilFirst: 1 }
        })).code, 'invalid_spoil_first');
        assert.strictEqual((await ClanBotControlService.updateControl({
            clanId: ids.autoClan, characterId: ids.autoMember, patch: { levelLock: 45 }
        })).code, 'target_not_player_managed');

        // 2. Partial atomic patches do not overwrite siblings, keep personal equipmentPlan & inventory
        const beforeInv = JSON.stringify(BotLifeState.cachedState(ids.botRogue).inventory);
        const setLevelAndStance = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botRogue,
            patch: { levelLock: 40, combatStance: 'aggressive', supportOnly: false }
        });
        assert.strictEqual(setLevelAndStance.ok, true);
        assert.strictEqual(setLevelAndStance.changed, true);
        assert.deepStrictEqual(setLevelAndStance.changedKeys, ['levelLock', 'combatStance']);
        assert.strictEqual(setLevelAndStance.classPlanChanged, false);
        assert.strictEqual(setLevelAndStance.equipmentPlanCleared, false,
            'updating levelLock/combat policy must NOT clear personal equipmentPlan');
        assert.ok(BotLifeState.cachedState(ids.botRogue).stats.equipmentPlan,
            'personal equipmentPlan must remain intact after levelLock/combat update');
        assert.strictEqual(JSON.stringify(BotLifeState.cachedState(ids.botRogue).inventory), beforeInv);

        const setBuffAndSpoil = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botRogue,
            patch: { buffMode: 'physical', spoilFirst: true }
        });
        assert.strictEqual(setBuffAndSpoil.ok, true);
        assert.deepStrictEqual(setBuffAndSpoil.clanControl, {
            levelLock: 40,
            combatStance: 'aggressive',
            supportOnly: false,
            buffMode: 'physical',
            spoilFirst: true
        });
        assert.strictEqual(setBuffAndSpoil.equipmentPlanCleared, false);

        // Now change classPlan — personal equipmentPlan clears while new Stage 2 fields stay intact.
        const setClassRes = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botRogue,
            patch: { classPlan: 92 }
        });
        assert.strictEqual(setClassRes.ok, true);
        assert.strictEqual(setClassRes.classPlanChanged, true);
        assert.strictEqual(setClassRes.equipmentPlanCleared, true);
        assert.strictEqual(setClassRes.role, 'archer');
        assert.deepStrictEqual(setClassRes.clanControl, {
            levelLock: 40,
            combatStance: 'aggressive',
            supportOnly: false,
            buffMode: 'physical',
            spoilFirst: true,
            classPlan: 92
        });

        // 3. Hot ExperienceReward & Quest levelLock behavior
        ServerResponse.userInfo = () => Buffer.alloc(0);
        ServerResponse.consoleText = () => Buffer.alloc(0);
        ServerResponse.charInfo = () => Buffer.alloc(0);
        ServerResponse.relationChanged = () => Buffer.alloc(0);
        CharacterWriteQueue.experience = () => {};
        CharacterWriteQueue.karma = () => {};
        ActorModule.calculateStats = () => {};
        ActorModule.levelUp = (session, actor, nextLevel) => {
            actor.setLevel(nextLevel);
        };

        const level40Max = ProgressionCap.maximumAllowedExperienceForLevel(40);
        const level39Actor = hotActor({
            id: ids.botRogue,
            level: 39,
            exp: Number(DataCache.experience[38]),
            sp: 100,
            karma: 500,
            clanId: ids.managedClan
        });
        const rogueHotSession = {
            accountId: 'bot_pop_rogue',
            botSession: true,
            clanControl: { ...setClassRes.clanControl },
            playerManagedClan: true,
            actor: level39Actor,
            dataSendToMe() {},
            dataSendToOthers() {}
        };
        level39Actor.session = rogueHotSession;

        // Huge EXP award levels 39 -> 40 and stops at experience[40] - 1 (no level 41!)
        const award1 = ExperienceReward(rogueHotSession, level39Actor, 999999999, 250);
        assert.strictEqual(level39Actor.snapshot().level, 40, 'bot must stop at levelLock 40');
        assert.strictEqual(level39Actor.snapshot().exp, level40Max);
        assert.strictEqual(level39Actor.snapshot().sp, 350);
        assert(award1.discardedExp > 0);

        // Next EXP award at cap: accepted = 0, level stays 40, SP still granted, karma untouched
        const karmaBeforeCap = level39Actor.snapshot().karma;
        const award2 = ExperienceReward(rogueHotSession, level39Actor, 500000, 120);
        assert.strictEqual(award2.grantedExp, 0);
        assert.strictEqual(award2.discardedExp, 500000);
        assert.strictEqual(level39Actor.snapshot().level, 40);
        assert.strictEqual(level39Actor.snapshot().exp, level40Max);
        assert.strictEqual(level39Actor.snapshot().sp, 470, 'SP must still accrue at levelLock');
        assert.strictEqual(level39Actor.snapshot().karma, karmaBeforeCap, 'discarded EXP must not wash karma');

        // Quest step EXP in DB obeys levelLock, never lowers or exceeds lock, still grants SP and items
        await Database.execute([
            'UPDATE characters SET level = 40, exp = ?, sp = 50 WHERE id = ?',
            [level40Max - 10, ids.botRogue]
        ]);
        const questRes = await Database.applyQuestStep(
            ids.botRogue,
            211,
            { state: 'created', variables: {} },
            { state: 'completed', variables: { revision: '1' } },
            [],
            [],
            { exp: 50000, sp: 300 },
            null,
            null,
            []
        );
        assert.strictEqual(questRes.experience.level, 40);
        assert.strictEqual(questRes.experience.totalExp, level40Max);
        assert.strictEqual(questRes.experience.grantedExp, 10);
        assert.strictEqual(questRes.experience.totalSp, 350);

        // Bot ALREADY above levelLock (45 > 40): EXP is discarded, NEVER lowers level or EXP, SP still awarded
        const highExpBefore = Number(DataCache.experience[44]) + 12345;
        const highActor = hotActor({
            id: ids.botHigh,
            level: 45,
            exp: highExpBefore,
            sp: 10,
            clanId: ids.managedClan
        });
        const highSession = {
            accountId: 'bot_pop_high',
            botSession: true,
            clanControl: { levelLock: 40 },
            playerManagedClan: true,
            actor: highActor,
            dataSendToMe() {},
            dataSendToOthers() {}
        };
        highActor.session = highSession;
        const highAward = ExperienceReward(highSession, highActor, 500000, 75);
        assert.strictEqual(highAward.grantedExp, 0);
        assert.strictEqual(highActor.snapshot().level, 45, 'levelLock must NEVER lower existing level');
        assert.strictEqual(highActor.snapshot().exp, highExpBefore, 'levelLock must NEVER lower existing EXP');
        assert.strictEqual(highActor.snapshot().sp, 85, 'SP must still accrue when level > levelLock');

        // Autonomous clan bot ignores stats.clanControl.levelLock and levels up normally
        const autoActor = hotActor({
            id: ids.autoMember,
            level: 40,
            exp: level40Max,
            sp: 0,
            clanId: ids.autoClan
        });
        const autoSession = {
            accountId: 'bot_pop_auto_member',
            botSession: true,
            clanControl: { levelLock: 40, combatStance: 'aggressive', buffMode: 'minimal', supportOnly: true, spoilFirst: true },
            playerManagedClan: false,
            actor: autoActor,
            dataSendToMe() {},
            dataSendToOthers() {}
        };
        autoActor.session = autoSession;
        const autoAward = ExperienceReward(autoSession, autoActor, 10000000, 50);
        assert(autoAward.grantedExp > 0, 'autonomous clan bot must ignore levelLock');
        assert(autoActor.snapshot().level > 40, 'autonomous clan bot must level up past ignored levelLock');

        // Resetting levelLock to null restores normal leveling for player_managed bot
        const clearLockRes = await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botRogue, patch: { levelLock: null }
        });
        assert.strictEqual(clearLockRes.ok, true);
        assert.strictEqual(clearLockRes.levelLock, null);
        rogueHotSession.clanControl = { ...clearLockRes.clanControl };
        const unlockedAward = ExperienceReward(rogueHotSession, level39Actor, 10000000, 50);
        assert(unlockedAward.grantedExp > 0);
        assert(level39Actor.snapshot().level > 40, 'clearing levelLock to null must resume leveling');

        // 4. Cold simulation levelLock + NeedsEvaluator compatibility
        await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botSpoiler, patch: { levelLock: 40 }
        });
        const spoilerBase = BotLifeState.cachedState(ids.botSpoiler);
        const spoilerAtCap = {
            ...spoilerBase,
            level: 40,
            exp: level40Max,
            sp: 100,
            adena: 500,
            stats: { ...spoilerBase.stats, karma: 400 }
        };
        const coldLocked = await BotLifeState.prepareResolve(spoilerAtCap, {
            materialize: { exp: 250000, sp: 80, adena: 1500, items: [{ selfId: 1864, amount: 3, name: 'Coal', stackable: true }] },
            patch: {},
            debug: { fights: 5, wins: 5 },
            nextResolveAt: 60001
        }, { timestamp: 2000, persist: false, projectClassProgression: true });
        assert.strictEqual(coldLocked.level, 40);
        assert.strictEqual(coldLocked.exp, level40Max);
        assert.strictEqual(coldLocked.sp, 180);
        assert.strictEqual(coldLocked.adena, 2000);
        assert.strictEqual(coldLocked.inventory['1864'].amount, 3);
        assert.strictEqual(coldLocked.stats.expEarned, 0);
        assert.strictEqual(coldLocked.stats.karma, 400);

        // Cold already above levelLock (45 > 40) never lowers level/exp
        const highColdState = BotLifeState.cachedState(ids.botHigh);
        const coldAboveLock = await BotLifeState.prepareResolve({
            ...highColdState,
            exp: highExpBefore
        }, {
            materialize: { exp: 500000, sp: 40, adena: 200, items: [] },
            patch: {},
            debug: { fights: 2, wins: 2 },
            nextResolveAt: 60002
        }, { timestamp: 3000, persist: false, projectClassProgression: true });
        assert.strictEqual(coldAboveLock.level, 45, 'cold prepareResolve must NEVER lower existing level');
        assert.strictEqual(coldAboveLock.exp, highExpBefore, 'cold prepareResolve must NEVER lower existing EXP');
        assert.strictEqual(coldAboveLock.sp, Number(highColdState.sp || 0) + 40);
        assert.strictEqual(coldAboveLock.stats.expEarned, 0);

        // NeedsEvaluator at personal levelLock does not emit progress_level for 41 and keeps hunting/gearing
        const lockedNeeds = NeedsEvaluator.evaluate({
            ...spoilerAtCap,
            adena: 100000,
            activity: 'hunting',
            vitals: { hp: 1000, maxHp: 1000, mp: 500, maxMp: 500 },
            inventory: {}
        }, { now: 1, spot: { id: 'test', risk: 0 } });
        assert(!lockedNeeds.some((goal) => goal.type === 'progress_level'),
            'bot at personal levelLock must not schedule progress_level for level 41');

        // 5. HotBotPolicyOverlay permanent fallback + temporary override + clear/TTL survival
        const hotSession = {
            accountId: 'bot_pop_hot',
            botSession: true,
            botStatus: { role: 'dagger' },
            coldLifeState: { ...BotLifeState.cachedState(ids.botHot) },
            actor: {
                fetchId: () => ids.botHot,
                fetchClassId: () => 7,
                fetchLevel: () => 40,
                fetchClanId: () => ids.managedClan
            }
        };
        hotSession.actor.session = hotSession;
        BotManager.sessions.push(hotSession);
        try {
            const syncRes = await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botHot,
                patch: { combatStance: 'aggressive', buffMode: 'physical', supportOnly: true, spoilFirst: true, levelLock: 42 }
            });
            assert.strictEqual(syncRes.ok, true);
            assert.strictEqual(syncRes.hotSynced, true);
            assert.strictEqual(syncRes.equipmentPlanCleared, false);
            assert.strictEqual(hotSession.playerManagedClan, true);
            assert.deepStrictEqual(hotSession.clanControl, {
                combatStance: 'aggressive',
                buffMode: 'physical',
                supportOnly: true,
                spoilFirst: true,
                levelLock: 42
            });

            // Base policy comes from clanControl
            let policy = HotBotPolicyOverlay.combatPolicy(hotSession);
            assert.strictEqual(policy.stance, 'aggressive');
            assert.strictEqual(policy.buffMode, 'physical');
            assert.strictEqual(policy.supportOnly, true);
            assert.strictEqual(policy.spoilFirst, true);

            // Temporary overlay overrides stance while active
            let nowMs = 100000;
            Date.now = () => nowMs;
            HotBotPolicyOverlay.set(hotSession, { combatStance: 'defensive', ttlMs: 5000 }, { ownerId: ids.leader });
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'defensive');

            // TTL expiry restores permanent clanControl stance
            nowMs = 106000;
            assert.strictEqual(HotBotPolicyOverlay.get(hotSession), null);
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'aggressive');

            // clearForDeath / clearForCold / clearForPartyDetach also keep permanent clanControl
            HotBotPolicyOverlay.set(hotSession, { combatStance: 'ranged', ttlMs: 10000 }, { ownerId: ids.leader });
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'ranged');
            HotBotPolicyOverlay.clearForDeath(hotSession);
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'aggressive');

            HotBotPolicyOverlay.set(hotSession, { combatStance: 'defensive', ttlMs: 10000 }, { ownerId: ids.leader });
            HotBotPolicyOverlay.clearForCold(hotSession);
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'aggressive');

            HotBotPolicyOverlay.set(hotSession, { combatStance: 'ranged', ttlMs: 10000 }, { ownerId: ids.leader });
            HotBotPolicyOverlay.clearForPartyDetach(hotSession);
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'aggressive');

            // Autonomous session ignores permanent clanControl combat settings
            const autoPolicy = HotBotPolicyOverlay.combatPolicy(autoSession);
            assert.strictEqual(autoPolicy.stance, 'balanced');
            assert.strictEqual(autoPolicy.buffMode, 'auto');
            assert.strictEqual(autoPolicy.supportOnly, false);
            assert.strictEqual(autoPolicy.spoilFirst, false);

            // 6. Real combat effects:
            // 6a. combatStance
            const meleeSkill = makeEnemySkill(9001, { power: 100, cost: 10, range: 40 });
            const rangedSkill = makeEnemySkill(9002, { power: 100, cost: 10, range: 600 });
            assert(BotCombatUtility.policyAdjustment(meleeSkill, 'dps', 40, 10, 100, { stance: policy.stance }) > 0,
                'permanent aggressive stance must boost offensive skill score');
            await ClanBotControlService.updateControl({
                clanId: ids.managedClan, characterId: ids.botHot, patch: { combatStance: 'ranged' }
            });
            policy = HotBotPolicyOverlay.combatPolicy(hotSession);
            assert.strictEqual(policy.stance, 'ranged');
            assert(BotCombatUtility.policyAdjustment(rangedSkill, 'dps', 600, 10, 100, { stance: policy.stance }) > 0);
            assert(BotCombatUtility.policyAdjustment(meleeSkill, 'dps', 40, 10, 100, { stance: policy.stance }) < 0);

            // 6b. buffMode (physical / magic / minimal / auto)
            const prophetSkills = [1040, 1036, 1045, 1204, 1068, 1086, 1077, 1059, 1085, 1078].map((id) => makeSupportSkill(id));
            const prophetActor = {
                fetchId: () => ids.botProphet,
                fetchClassId: () => 17,
                fetchClanId: () => ids.managedClan,
                fetchMp: () => 500,
                fetchMaxMp: () => 500,
                fetchHp: () => 500,
                fetchMaxHp: () => 500,
                isDead: () => false,
                state: { fetchDead: () => false, fetchHits: () => false, fetchCasts: () => false, fetchTowards: () => false },
                skillset: { fetchSkills: () => prophetSkills },
                backpack: { fetchTotalWeaponKind: () => 'Weapon.Etc', fetchItems: () => [] }
            };
            const prophetSession = {
                accountId: 'bot_pop_prophet',
                botSession: true,
                playerManagedClan: true,
                clanControl: { buffMode: 'physical' },
                actor: prophetActor
            };
            prophetActor.session = prophetSession;
            const effectSet = (actor) => new Set(
                BotSupportPlanner.supportSkills(actor).map((s) => PartyBuffLoadout.normalize(s.fetchSemantic().effect))
            );

            let effects = effectSet(prophetActor);
            assert(effects.has('might') && effects.has('haste') && effects.has('shield'), 'physical mode keeps physical & core buffs');
            assert(!effects.has('empower') && !effects.has('acumen') && !effects.has('concentration'), 'physical mode drops magic buffs');

            prophetSession.clanControl = { buffMode: 'magic' };
            effects = effectSet(prophetActor);
            assert(effects.has('empower') && effects.has('acumen') && effects.has('shield'), 'magic mode keeps magic & core buffs');
            assert(!effects.has('might') && !effects.has('haste') && !effects.has('focus'), 'magic mode drops physical buffs');

            prophetSession.clanControl = { buffMode: 'minimal' };
            effects = effectSet(prophetActor);
            assert.deepStrictEqual([...effects].sort(), ['blessed_body', 'magic_barrier', 'shield', 'wind_walk'],
                'minimal mode keeps only core survival/speed buffs');

            prophetSession.clanControl = { buffMode: 'auto' };
            effects = effectSet(prophetActor);
            assert(effects.has('might') && effects.has('empower') && effects.has('wind_walk'), 'auto mode restores full buffs');

            // 6c. supportOnly blocks offensive MP skills for healer/buffer, never for DPS
            const nukeSkill = makeEnemySkill(1177, { power: 50, cost: 15, range: 600, spell: true });
            const bufferBot = {
                fetchId: () => ids.botProphet,
                fetchClassId: () => 17,
                fetchLevel: () => 45,
                fetchHp: () => 1000,
                fetchMaxHp: () => 1000,
                fetchMp: () => 500,
                fetchMaxMp: () => 500,
                fetchLocX: () => 0,
                fetchLocY: () => 0,
                canUseSkill: () => true,
                skillset: { skills: [nukeSkill], fetchSkills: () => [nukeSkill] },
                session: prophetSession
            };
            const mobTarget = {
                fetchId: () => 999001,
                fetchSelfId: () => 20001,
                fetchHp: () => 500,
                fetchMaxHp: () => 500,
                fetchLocX: () => 100,
                fetchLocY: () => 0,
                isDead: () => false,
                fetchAttackable: () => true,
                state: { fetchDead: () => false }
            };
            prophetSession.clanControl = { supportOnly: true };
            const rejectedSupportPolicy = { ...HotBotPolicyOverlay.combatPolicy(prophetSession), rejectedAlternatives: [] };
            assert.strictEqual(BotCombatUtility.select(bufferBot, mobTarget, 'buffer', rejectedSupportPolicy), null,
                'supportOnly must prevent healer/buffer from selecting offensive MP skills');
            assert(rejectedSupportPolicy.rejectedAlternatives.some((entry) => entry.reason === 'support_only'));

            prophetSession.clanControl = { supportOnly: false };
            assert.ok(BotCombatUtility.select(bufferBot, mobTarget, 'buffer', HotBotPolicyOverlay.combatPolicy(prophetSession)),
                'turning supportOnly off restores offensive skill selection');

            // DPS bot is unaffected even if supportOnly is somehow true
            const dpsBot = { ...bufferBot, fetchId: () => ids.botHot, fetchClassId: () => 12, session: null };
            assert.ok(BotCombatUtility.select(dpsBot, mobTarget, 'mage', { supportOnly: true }),
                'supportOnly must only restrict healer/buffer roles');

            // 6d. spoilFirst: MP reserve, Spoil retry, and PendingSweep priority over next mob
            const spoilableEntry = DataCache.npcRewards.find((entry) => Array.isArray(entry.spoils) && entry.spoils.some((g) => (g.items || []).length > 0));
            assert.ok(spoilableEntry, 'DataCache must have at least one spoilable NPC template');
            const spoilNpcSelfId = Number(spoilableEntry.selfId);

            const spoilSkill = makeUtilitySkill(254, 15);
            const sweepSkill = makeUtilitySkill(42, 10);
            const spoilDpsSkill = makeEnemySkill(260, { power: 200, cost: 25, range: 40 });
            const spoilerSession = {
                accountId: 'bot_pop_spoiler',
                botSession: true,
                playerManagedClan: true,
                clanControl: { spoilFirst: true },
                plan: 'hunting'
            };
            const spoilerActor = {
                fetchId: () => ids.botSpoiler,
                fetchClassId: () => 54,
                fetchClanId: () => ids.managedClan,
                fetchLevel: () => 40,
                fetchHp: () => 1000,
                fetchMaxHp: () => 1000,
                fetchMp: () => 45, // 45 - 25 = 20 (>= 10% reserve), < 15 (spoil) + 10 (sweep) = 25 -> must reserve MP!
                fetchMaxMp: () => 100,
                fetchLocX: () => 0,
                fetchLocY: () => 0,
                canUseSkill: () => true,
                state: { fetchDead: () => false, fetchHits: () => false, fetchCasts: () => false, fetchTowards: () => false, fetchSeated: () => false },
                skillset: {
                    skills: [spoilDpsSkill],
                    fetchSkills: () => [spoilDpsSkill],
                    fetchSkill: (sid) => sid === 254 ? spoilSkill : sid === 42 ? sweepSkill : null
                },
                session: spoilerSession
            };
            spoilerSession.actor = spoilerActor;
            const spoilableMob = {
                fetchId: () => 88001,
                fetchSelfId: () => spoilNpcSelfId,
                fetchHp: () => 500,
                fetchMaxHp: () => 500,
                fetchLocX: () => 20,
                fetchLocY: () => 0,
                isDead: () => false,
                fetchAttackable: () => true,
                state: { fetchDead: () => false },
                model: {}
            };
            const spoilPolicy = { ...HotBotPolicyOverlay.combatPolicy(spoilerSession), rejectedAlternatives: [] };
            assert.strictEqual(BotCombatUtility.select(spoilerActor, spoilableMob, 'spoiler', spoilPolicy), null,
                'spoilFirst must reserve MP for Spoil + Sweep');
            assert(spoilPolicy.rejectedAlternatives.some((entry) => entry.reason === 'spoil_mp_reserve'));

            // With plenty of MP: PendingSweep runs BEFORE engaging next live mob even under threat, and Spoil retries on resist
            spoilerActor.fetchMp = () => 300;
            const origNpcRef = World.npc;
            const origFindNpc = World.fetchNpc;
            const deadSpoiledCorpse = {
                fetchId: () => 88002,
                fetchSelfId: () => spoilNpcSelfId,
                isDead: () => true,
                fetchAttackable: () => true,
                state: { fetchDead: () => true },
                model: { spoil: { spoiled: true, swept: false, spoilerId: ids.botSpoiler } }
            };
            const skillCalls = [];
            const mockGenerics = {
                skillExec: (_s, _a, cmd) => skillCalls.push(cmd),
                attackExec: () => {}
            };
            try {
                World.npc = { grid: {}, spawns: [deadSpoiledCorpse, spoilableMob], byId: new Map([[88002, deadSpoiledCorpse], [88001, spoilableMob]]) };
                World.fetchNpc = async (id) => World.npc.byId.get(id) || null;
                PendingSweep.enqueue(spoilerSession, deadSpoiledCorpse);
                const didSweepFirst = BotAI.executeCombat(spoilerSession, spoilerActor, spoilableMob, mockGenerics);
                assert.strictEqual(didSweepFirst, true);
                assert.deepStrictEqual(skillCalls[0], { id: 88002, selfId: 42, ctrl: true },
                    'spoilFirst must sweep spoiled corpse before attacking next mob');
                spoilerSession.pendingSweeps?.clear();
                delete spoilerSession.pendingSweeps;

                // Retry Spoil on resist (up to SPOIL_FIRST_MAX_ATTEMPTS = 3)
                assert.strictEqual(BotAI.executeCombat(spoilerSession, spoilerActor, spoilableMob, mockGenerics), true);
                assert.strictEqual(skillCalls[1].selfId, 254);
                // First Spoil resisted (spoilableMob.model.spoil still unset): spoilFirst retries
                assert.strictEqual(BotAI.executeCombat(spoilerSession, spoilerActor, spoilableMob, mockGenerics), true);
                assert.strictEqual(skillCalls[2].selfId, 254);
                // Once Spoil lands, it stops spoiling and moves to DPS
                spoilableMob.model.spoil = { spoiled: true, swept: false, spoilerId: ids.botSpoiler };
                assert.strictEqual(BotAI.executeCombat(spoilerSession, spoilerActor, spoilableMob, mockGenerics), true);
                assert.strictEqual(skillCalls[3].selfId, 260, 'after Spoil lands, spoiler proceeds to DPS');
            } finally {
                World.npc = origNpcRef;
                World.fetchNpc = origFindNpc;
            }

            // 7. Cold-simulation wire/delta/commit survival for all new clanControl fields
            const rogueState = BotLifeState.cachedState(ids.botRogue);
            const packed = ColdStateWire.packState(rogueState);
            const unpacked = ColdStateWire.unpackState(packed);
            assert.deepStrictEqual(unpacked.stats.clanControl, rogueState.stats.clanControl);
            const delta = ColdStateDelta.create({ stats: {} }, rogueState);
            const applied = ColdStateDelta.apply({ stats: {} }, delta);
            assert.deepStrictEqual(applied.stats.clanControl, rogueState.stats.clanControl);

            const [commitRes] = await ColdSimulationOwner.commitBatch([{
                revision: rogueState.simulation.revision,
                nextState: {
                    ...rogueState,
                    stats: { ...rogueState.stats, clanControl: { classPlan: 93, levelLock: 99, combatStance: 'defensive' } }
                },
                proposal: { bagChanged: false }
            }], { timestamp: Date.now() });
            assert.strictEqual(commitRes.ok, true);
            const [dbRogueAfterCommit] = await Database.execute([
                'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botRogue]
            ]);
            assert.deepStrictEqual(JSON.parse(dbRogueAfterCommit.statsJson).clanControl, rogueState.stats.clanControl,
                'DB preserveClanControlSql must preserve all Stage 2 clanControl fields on worker commit');

            // 8. Kick / leave / dissolve clears all Stage 2 clanControl fields
            await Database.removeCharacterFromClan(ids.botHot, 0);
            const [hotAfterKick] = await Database.execute([
                'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botHot]
            ]);
            assert.strictEqual(Object.hasOwn(JSON.parse(hotAfterKick.statsJson), 'clanControl'), false);
            assert.strictEqual(Object.hasOwn(BotLifeState.cachedState(ids.botHot).stats, 'clanControl'), false);
            assert.strictEqual(hotSession.clanControl, undefined);
            assert.strictEqual(Object.hasOwn(hotSession.coldLifeState.stats, 'clanControl'), false);
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).stance, 'balanced');
            assert.strictEqual(HotBotPolicyOverlay.combatPolicy(hotSession).supportOnly, false);

            await Database.dissolveClan({ clanId: ids.managedClan, leaderId: ids.leader });
            const [rogueAfterDissolve] = await Database.execute([
                'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botRogue]
            ]);
            assert.strictEqual(Object.hasOwn(JSON.parse(rogueAfterDissolve.statsJson), 'clanControl'), false);
        } finally {
            BotManager.sessions = BotManager.sessions.filter((entry) => entry !== hotSession);
        }

        console.log('Clan bot stage 2 control checks passed');
    } finally {
        Date.now = originalNow;
        ServerResponse.userInfo = originalResponse.userInfo;
        ServerResponse.consoleText = originalResponse.consoleText;
        ServerResponse.charInfo = originalResponse.charInfo;
        ServerResponse.relationChanged = originalResponse.relationChanged;
        CharacterWriteQueue.experience = originalExperienceWrite;
        CharacterWriteQueue.karma = originalKarmaWrite;
        ActorModule.levelUp = originalLevelUp;
        ActorModule.calculateStats = originalCalcStats;
        await Database.close();
        fs.rmSync(isolated.directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
