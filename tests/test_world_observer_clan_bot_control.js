'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { DatabaseSync } = require('node:sqlite');
const vm = require('vm');

const rootDir = path.resolve(__dirname, '..');
const isolated = require('./helpers/isolatedSocialDatabase')('observer-clan-bot-control', rootDir);
require('./helpers/databaseIsolation');

require('../src/Global');
isolated.assertConfigured(options.default);

const DataCache = invoke('GameServer/DataCache');
DataCache.init();

const Database = invoke('Database');
const BotClassProgression = invoke('GameServer/Bot/BotClassProgression');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const ClanService = invoke('GameServer/Clan/ClanService');
const World = invoke('GameServer/World/World');
const PlayerActivitySignal = invoke('GameServer/Bot/Population/PlayerActivitySignal');
const PopulationConfig = invoke('GameServer/Bot/Population/PopulationConfig');
const ProgressionCap = invoke('GameServer/Progression/ProgressionCap');
const Observer = invoke('WorldObserver/WorldObserverServer');

function callRoute(method, url, { body, address = '127.0.0.1', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const request = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
        Object.assign(request, { url, method, headers, socket: { remoteAddress: address } });
        const out = { status: null, headers: null, body: undefined, writes: 0 };
        const timer = setTimeout(() => reject(new Error(`${method} ${url} timed out`)), 5000);
        const response = {
            writeHead(status, head) { out.writes += 1; out.status = status; out.headers = head; },
            end(data) {
                clearTimeout(timer);
                out.body = data;
                assert.strictEqual(out.writes, 1, `${method} ${url} must write head once`);
                resolve(out);
            }
        };
        Observer.route(request, response);
    });
}

function parseJson(out) {
    return JSON.parse(Buffer.isBuffer(out.body) ? out.body.toString('utf8') : out.body);
}

function findIdForNext(classId, level, predicate) {
    for (let id = 100001; id < 150000; id++) {
        if (predicate(BotClassProgression.nextClass(classId, level, id), id)) return id;
    }
    throw new Error(`Could not find id for class ${classId}`);
}

function seedDatabase(ids) {
    [isolated.world, `${isolated.world}-wal`, `${isolated.world}-shm`]
        .forEach((file) => fs.rmSync(file, { force: true }));
    const seed = new DatabaseSync(isolated.world);
    seed.exec(fs.readFileSync(path.join(rootDir, 'database', 'sql', 'sqlite.sql'), 'utf8'));

    const insertAccount = seed.prepare('INSERT INTO accounts(username, password) VALUES (?, ?)');
    for (const account of [
        'managed_leader',
        'bot_pop_dark_mystic', 'bot_pop_rogue', 'bot_pop_locked',
        'bot_pop_healer', 'bot_pop_spoiler',
        'bot_pop_auto_leader', 'bot_pop_auto_rogue', 'bot_pop_solo'
    ]) {
        insertAccount.run(account, 'test-only');
    }

    const insertChar = seed.prepare(`INSERT INTO characters(
        id, username, name, classId, race, level, maxHp, maxMp,
        sex, face, hair, hairColor, locX, locY, locZ, clanId, clanPrivileges
    ) VALUES (?, ?, ?, ?, ?, ?, 500, 250, 0, 0, 0, 0, 83400, 148600, -3400, ?, ?)`);

    insertChar.run(ids.leader, 'managed_leader', 'HumanLeader', 4, 0, 60, ids.managedClan, 2047);
    insertChar.run(ids.botDarkMystic, 'bot_pop_dark_mystic', 'MysticBot', 38, 2, 15, ids.managedClan, 0);
    insertChar.run(ids.botRogue, 'bot_pop_rogue', 'RogueBot', 7, 0, 30, ids.managedClan, 0);
    insertChar.run(ids.botLocked, 'bot_pop_locked', 'LockedBot', 9, 0, 55, ids.managedClan, 0);
    insertChar.run(ids.botHealer, 'bot_pop_healer', 'HealerBot', 15, 0, 30, ids.managedClan, 0);
    insertChar.run(ids.botSpoiler, 'bot_pop_spoiler', 'SpoilerBot', 54, 4, 30, ids.managedClan, 0);
    insertChar.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead', 4, 0, 60, ids.autoClan, 2047);
    insertChar.run(ids.autoRogue, 'bot_pop_auto_rogue', 'AutoRogue', 7, 0, 30, ids.autoClan, 0);
    insertChar.run(ids.botSolo, 'bot_pop_solo', 'SoloBot', 7, 0, 30, 0, 0);

    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.managedClan, 'ManagedVanguard', ids.leader);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.autoClan, 'AutoVanguard', ids.autoLeader);
    seed.prepare(`INSERT INTO clan_simulation_clans(clanId, version, mode, createdAt, updatedAt, stateJson)
        VALUES (?, 1, 'autonomous', 1000, 1000, ?)`).run(ids.autoClan, JSON.stringify({
        clanId: ids.autoClan,
        mode: 'autonomous',
        leaderId: ids.autoLeader,
        memberIds: [ids.autoLeader, ids.autoRogue]
    }));

    const insertLife = seed.prepare(`INSERT INTO bot_life_state(
        characterId, accountName, characterName, level, activity, phase,
        inventorySummary, statsJson, simulationRevision, updatedAt
    ) VALUES (?, ?, ?, ?, 'hunting', 'cold', '{}', ?, 1, 1000)`);

    insertLife.run(ids.botDarkMystic, 'bot_pop_dark_mystic', 'MysticBot', 15, JSON.stringify({
        generatedCold: true, classId: 38, role: 'mage', clanId: ids.managedClan
    }));
    insertLife.run(ids.botRogue, 'bot_pop_rogue', 'RogueBot', 30, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.botLocked, 'bot_pop_locked', 'LockedBot', 55, JSON.stringify({
        generatedCold: true, classId: 9, role: 'archer', clanId: ids.managedClan
    }));
    insertLife.run(ids.botHealer, 'bot_pop_healer', 'HealerBot', 30, JSON.stringify({
        generatedCold: true, classId: 15, role: 'healer', clanId: ids.managedClan
    }));
    insertLife.run(ids.botSpoiler, 'bot_pop_spoiler', 'SpoilerBot', 30, JSON.stringify({
        generatedCold: true, classId: 54, role: 'spoiler', clanId: ids.managedClan
    }));
    insertLife.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead', 60, JSON.stringify({
        generatedCold: true, classId: 4, role: 'tank', clanId: ids.autoClan
    }));
    insertLife.run(ids.autoRogue, 'bot_pop_auto_rogue', 'AutoRogue', 30, JSON.stringify({
        generatedCold: true, classId: 7, role: 'dagger', clanId: ids.autoClan
    }));
    insertLife.run(ids.botSolo, 'bot_pop_solo', 'SoloBot', 30, JSON.stringify({
        generatedCold: true, classId: 7, role: 'dagger', clanId: 0
    }));

    seed.close();
}

async function runApiTests() {
    const thRogueId = findIdForNext(7, 40, (picked) => picked === 8);
    const ids = {
        managedClan: 7300001,
        autoClan: 7300002,
        leader: 7200001,
        botDarkMystic: 7200002,
        botRogue: thRogueId,
        botLocked: 7200005,
        botHealer: 7200010,
        botSpoiler: 7200011,
        autoLeader: 7200007,
        autoRogue: 7200008,
        botSolo: 7200009
    };

    seedDatabase(ids);
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();

    const originalUser = World.user;
    const originalDeveloperDiagnostics = PopulationConfig.developerDiagnostics;
    try {
        PopulationConfig.developerDiagnostics = true;
        const effectiveCap = ProgressionCap.effectiveLevelCap();
        const synced = await Database.syncPlayerManagedClan(ids.managedClan);
        assert.strictEqual(synced.ok, true);

        // 1. GET player_managed clan detail returns Stage 1 & Stage 2 control fields for bots only.
        const managedRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        assert.strictEqual(managedRes.status, 200);
        const managedDetail = parseJson(managedRes);
        assert.deepStrictEqual(managedDetail.botControlOptions, {
            combatStances: ['balanced', 'aggressive', 'defensive', 'ranged'],
            buffModes: ['auto', 'physical', 'magic', 'minimal']
        });

        const humanMember = managedDetail.members.find((m) => m.id === ids.leader);
        assert.strictEqual(humanMember.isBot, false);
        for (const field of [
            'classPlan', 'classPlanEditable', 'availableBranches',
            'levelLock', 'minLevelLock', 'maxLevelLock',
            'combatStance', 'buffMode', 'supportOnly', 'spoilFirst'
        ]) {
            assert.strictEqual(Object.hasOwn(humanMember, field), false, `human member must not expose ${field}`);
        }

        const mysticMember = managedDetail.members.find((m) => m.id === ids.botDarkMystic);
        assert.strictEqual(mysticMember.classPlan, null);
        assert.strictEqual(mysticMember.classPlanEditable, true);
        assert.strictEqual(mysticMember.levelLock, null);
        assert.strictEqual(mysticMember.minLevelLock, 15);
        assert.strictEqual(mysticMember.maxLevelLock, effectiveCap);
        assert.strictEqual(mysticMember.combatStance, null);
        assert.strictEqual(mysticMember.buffMode, null);
        assert.strictEqual(mysticMember.supportOnly, false);
        assert.strictEqual(mysticMember.spoilFirst, false);
        assert(mysticMember.availableBranches.some((b) => (
            b.targetClassId === 110
            && b.targetClassName === 'Storm Screamer'
            && b.path === 'Dark Wizard → Spellhowler → Storm Screamer'
            && b.role === 'mage'
        )), 'Dark Mystic must expose readable 3rd-class lineage path and role');

        const rogueMember = managedDetail.members.find((m) => m.id === ids.botRogue);
        assert.strictEqual(rogueMember.classPlan, null);
        assert.strictEqual(rogueMember.classPlanEditable, true);
        assert.strictEqual(rogueMember.role, 'dagger');
        assert.strictEqual(rogueMember.minLevelLock, 30);
        assert.strictEqual(rogueMember.maxLevelLock, effectiveCap);
        assert.deepStrictEqual(
            rogueMember.availableBranches.map((b) => [b.targetClassId, b.role]),
            [[92, 'archer'], [93, 'dagger']]
        );

        const lockedMember = managedDetail.members.find((m) => m.id === ids.botLocked);
        assert.strictEqual(lockedMember.classPlanEditable, false);
        assert.deepStrictEqual(lockedMember.availableBranches, []);
        assert.strictEqual(lockedMember.minLevelLock, 55);
        assert.strictEqual(lockedMember.maxLevelLock, effectiveCap);

        const healerMember = managedDetail.members.find((m) => m.id === ids.botHealer);
        assert.strictEqual(healerMember.role, 'healer');
        assert.strictEqual(healerMember.buffMode, null);
        assert.strictEqual(healerMember.supportOnly, false);

        const spoilerMember = managedDetail.members.find((m) => m.id === ids.botSpoiler);
        assert.strictEqual(spoilerMember.role, 'spoiler');
        assert.strictEqual(spoilerMember.spoilFirst, false);

        // 2. GET autonomous clan detail does NOT include bot control fields or options.
        const autoRes = await callRoute('GET', `/observer/api/clan/${ids.autoClan}`);
        assert.strictEqual(autoRes.status, 200);
        const autoDetail = parseJson(autoRes);
        assert.strictEqual(Object.hasOwn(autoDetail, 'botControlOptions'), false);
        const autoBot = autoDetail.members.find((m) => m.id === ids.autoRogue);
        for (const field of [
            'classPlan', 'classPlanEditable', 'availableBranches',
            'levelLock', 'minLevelLock', 'maxLevelLock',
            'combatStance', 'buffMode', 'supportOnly', 'spoilFirst'
        ]) {
            assert.strictEqual(Object.hasOwn(autoBot, field), false, `autonomous bot must not expose ${field}`);
        }

        // 3. Prime 30s snapshot cache + clan directory cache while a real player is online, then POST update.
        PlayerActivitySignal.reset();
        World.user = {
            sessions: [{
                accountId: 'managed_leader',
                actor: {
                    fetchId: () => ids.leader,
                    fetchName: () => 'HumanLeader',
                    fetchLevel: () => 60,
                    fetchClassId: () => 4,
                    fetchRace: () => 0,
                    fetchExp: () => 0,
                    fetchHp: () => 500,
                    fetchMaxHp: () => 500,
                    fetchMp: () => 250,
                    fetchMaxMp: () => 250,
                    fetchLocX: () => 83400,
                    fetchLocY: () => 148600,
                    fetchLocZ: () => -3400,
                    fetchIsOnline: () => true,
                    fetchKarma: () => 0,
                    backpack: { fetchItemFromSelfId: () => null, fetchItems: () => [] }
                }
            }]
        };
        assert.strictEqual(Observer.observerCacheTtl(), 30000);
        const snapshotBefore = JSON.parse(await Observer.snapshotJson());
        const snapshotRogueBefore = snapshotBefore.bots.find((b) => Number(b.id) === ids.botRogue);
        assert.strictEqual(snapshotRogueBefore.role, 'dagger');
        await callRoute('GET', '/observer/api/clans');

        // 4. POST settings to Sagittarius (92): succeeds, invalidates caches, clears personal equipmentPlan.
        const postHeaders = { 'content-type': 'application/json' };
        const updateRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(updateRes.status, 200);
        const updateBody = parseJson(updateRes);
        assert.strictEqual(updateBody.ok, true);
        assert.strictEqual(updateBody.changed, true);
        assert.strictEqual(updateBody.classPlan, 92);
        assert.strictEqual(updateBody.classPlanEditable, true);
        assert.strictEqual(updateBody.role, 'archer');
        assert.strictEqual(updateBody.levelLock, null);
        assert.strictEqual(updateBody.minLevelLock, 30);
        assert.strictEqual(updateBody.maxLevelLock, effectiveCap);
        assert.strictEqual(updateBody.combatStance, null);
        assert.strictEqual(updateBody.buffMode, null);
        assert.strictEqual(updateBody.supportOnly, false);
        assert.strictEqual(updateBody.spoilFirst, false);
        assert.strictEqual(updateBody.equipmentPlanCleared, true);
        assert.strictEqual(updateBody.hotSynced, false);
        assert.strictEqual(updateBody.availableBranches.length, 2);

        // Immediate GET clan detail sees updated classPlan and role without cache rollback.
        const afterGetRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        assert.strictEqual(afterGetRes.status, 200);
        const afterRogue = parseJson(afterGetRes).members.find((m) => m.id === ids.botRogue);
        assert.strictEqual(afterRogue.classPlan, 92);
        assert.strictEqual(afterRogue.role, 'archer');

        // Immediate snapshotJson (well within 30s TTL) sees invalidated/rebuilt role.
        const snapshotAfter = JSON.parse(await Observer.snapshotJson());
        const snapshotRogueAfter = snapshotAfter.bots.find((b) => Number(b.id) === ids.botRogue);
        assert.strictEqual(snapshotRogueAfter.role, 'archer', 'snapshot cache must be invalidated after POST');

        // 4b. Partial update of levelLock + combatStance preserves classPlan (92), and invalidates Observer caches.
        await callRoute('GET', '/observer/api/clans');
        const statsBeforeStage2 = Observer.snapshotCacheStats();
        assert.strictEqual(statsBeforeStage2.hasValue, true);

        const stage2Res = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ levelLock: 52, combatStance: 'ranged' })
        });
        assert.strictEqual(stage2Res.status, 200);
        const stage2Body = parseJson(stage2Res);
        assert.strictEqual(stage2Body.ok, true);
        assert.strictEqual(stage2Body.changed, true);
        assert.strictEqual(stage2Body.classPlan, 92, 'partial Stage 2 update must not clear classPlan');
        assert.strictEqual(stage2Body.levelLock, 52);
        assert.strictEqual(stage2Body.minLevelLock, 30);
        assert.strictEqual(stage2Body.maxLevelLock, effectiveCap);
        assert.strictEqual(stage2Body.combatStance, 'ranged');
        assert.strictEqual(stage2Body.buffMode, null);
        assert.strictEqual(stage2Body.supportOnly, false);
        assert.strictEqual(stage2Body.spoilFirst, false);

        assert.strictEqual(Observer.snapshotCacheStats().hasValue, false, 'snapshot cache must invalidate on Stage 2 settings change');
        await Observer.snapshotJson();
        assert.strictEqual(Observer.snapshotCacheStats().builds, statsBeforeStage2.builds + 1);

        // Partial update of buffMode, supportOnly, spoilFirst preserves classPlan, levelLock, combatStance.
        const policyRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ buffMode: 'magic', supportOnly: true, spoilFirst: true })
        });
        assert.strictEqual(policyRes.status, 200);
        const policyBody = parseJson(policyRes);
        assert.strictEqual(policyBody.classPlan, 92);
        assert.strictEqual(policyBody.levelLock, 52);
        assert.strictEqual(policyBody.combatStance, 'ranged');
        assert.strictEqual(policyBody.buffMode, 'magic');
        assert.strictEqual(policyBody.supportOnly, true);
        assert.strictEqual(policyBody.spoilFirst, true);

        // Updating classPlan preserves Stage 2 fields.
        const switchPlanRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 93 })
        });
        assert.strictEqual(switchPlanRes.status, 200);
        const switchPlanBody = parseJson(switchPlanRes);
        assert.strictEqual(switchPlanBody.classPlan, 93);
        assert.strictEqual(switchPlanBody.role, 'dagger');
        assert.strictEqual(switchPlanBody.levelLock, 52);
        assert.strictEqual(switchPlanBody.combatStance, 'ranged');
        assert.strictEqual(switchPlanBody.buffMode, 'magic');
        assert.strictEqual(switchPlanBody.supportOnly, true);
        assert.strictEqual(switchPlanBody.spoilFirst, true);

        // Immediate GET clan detail sees all combined fields.
        const combinedGetRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        const combinedRogue = parseJson(combinedGetRes).members.find((m) => m.id === ids.botRogue);
        assert.strictEqual(combinedRogue.classPlan, 93);
        assert.strictEqual(combinedRogue.levelLock, 52);
        assert.strictEqual(combinedRogue.combatStance, 'ranged');
        assert.strictEqual(combinedRogue.buffMode, 'magic');
        assert.strictEqual(combinedRogue.supportOnly, true);
        assert.strictEqual(combinedRogue.spoilFirst, true);

        // Locked-class bot can still update levelLock and combatStance.
        const lockedStage2Res = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botLocked}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ levelLock: 60, combatStance: 'aggressive' })
        });
        assert.strictEqual(lockedStage2Res.status, 200);
        const lockedStage2Body = parseJson(lockedStage2Res);
        assert.strictEqual(lockedStage2Body.levelLock, 60);
        assert.strictEqual(lockedStage2Body.combatStance, 'aggressive');
        assert.strictEqual(lockedStage2Body.classPlanEditable, false);

        // 5. Reset fields back to null / false without overwriting others.
        const resetStage2Res = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({
                levelLock: null,
                combatStance: null,
                buffMode: null,
                supportOnly: false,
                spoilFirst: false
            })
        });
        assert.strictEqual(resetStage2Res.status, 200);
        const resetStage2Body = parseJson(resetStage2Res);
        assert.strictEqual(resetStage2Body.classPlan, 93, 'resetting Stage 2 fields must preserve classPlan');
        assert.strictEqual(resetStage2Body.levelLock, null);
        assert.strictEqual(resetStage2Body.combatStance, null);
        assert.strictEqual(resetStage2Body.buffMode, null);
        assert.strictEqual(resetStage2Body.supportOnly, false);
        assert.strictEqual(resetStage2Body.spoilFirst, false);

        const resetRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: null })
        });
        assert.strictEqual(resetRes.status, 200);
        const resetBody = parseJson(resetRes);
        assert.strictEqual(resetBody.ok, true);
        assert.strictEqual(resetBody.classPlan, null);
        assert.strictEqual(resetBody.role, 'dagger');

        const afterResetRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        const resetRogue = parseJson(afterResetRes).members.find((m) => m.id === ids.botRogue);
        assert.strictEqual(resetRogue.classPlan, null);
        assert.strictEqual(resetRogue.role, 'dagger');
        assert.strictEqual(resetRogue.levelLock, null);
        assert.strictEqual(resetRogue.combatStance, null);
        assert.strictEqual(resetRogue.buffMode, null);
        assert.strictEqual(resetRogue.supportOnly, false);
        assert.strictEqual(resetRogue.spoilFirst, false);

        // 6. Rejections and status mapping.
        const methodRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`);
        assert.strictEqual(methodRes.status, 405);
        assert.strictEqual(methodRes.headers.Allow, 'POST');

        const nonLoopback = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            address: '192.168.1.50',
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(nonLoopback.status, 403);
        assert.strictEqual(parseJson(nonLoopback).code, 'loopback_only');

        const badType = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: { 'content-type': 'text/plain' },
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(badType.status, 415);
        assert.strictEqual(parseJson(badType).code, 'invalid_content_type');

        const emptyPatch = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({})
        });
        assert.strictEqual(emptyPatch.status, 400);
        assert.strictEqual(parseJson(emptyPatch).code, 'invalid_control_patch');

        const unknownKeyPatch = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ levelLock: 40, unknownKey: true })
        });
        assert.strictEqual(unknownKeyPatch.status, 400);
        assert.strictEqual(parseJson(unknownKeyPatch).code, 'invalid_control_patch');

        const badPlanType = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: '92' })
        });
        assert.strictEqual(badPlanType.status, 400);
        assert.strictEqual(parseJson(badPlanType).code, 'invalid_class_plan');

        const unreachablePlan = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 88 })
        });
        assert.strictEqual(unreachablePlan.status, 400);
        assert.strictEqual(parseJson(unreachablePlan).code, 'unreachable_class_plan');

        const levelLockBelowCurrent = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ levelLock: 25 })
        });
        assert.strictEqual(levelLockBelowCurrent.status, 400);
        assert.strictEqual(parseJson(levelLockBelowCurrent).code, 'level_lock_below_current');

        for (const badLock of ['40', 0, 40.5, effectiveCap + 1, true]) {
            const badLockRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
                headers: postHeaders,
                body: JSON.stringify({ levelLock: badLock })
            });
            assert.strictEqual(badLockRes.status, 400);
            assert.strictEqual(parseJson(badLockRes).code, 'invalid_level_lock');
        }

        const badStanceRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ combatStance: 'berserk' })
        });
        assert.strictEqual(badStanceRes.status, 400);
        assert.strictEqual(parseJson(badStanceRes).code, 'invalid_combat_stance');

        const badBuffRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ buffMode: 'hybrid' })
        });
        assert.strictEqual(badBuffRes.status, 400);
        assert.strictEqual(parseJson(badBuffRes).code, 'invalid_buff_mode');

        const badSupportRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ supportOnly: 'yes' })
        });
        assert.strictEqual(badSupportRes.status, 400);
        assert.strictEqual(parseJson(badSupportRes).code, 'invalid_support_only');

        const badSpoilRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ spoilFirst: 1 })
        });
        assert.strictEqual(badSpoilRes.status, 400);
        assert.strictEqual(parseJson(badSpoilRes).code, 'invalid_spoil_first');

        const autonomousClan = await callRoute('POST', `/observer/api/clan/${ids.autoClan}/bots/${ids.autoRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(autonomousClan.status, 403);
        assert.strictEqual(parseJson(autonomousClan).code, 'target_not_player_managed');

        const nonMember = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botSolo}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(nonMember.status, 404);
        assert.strictEqual(parseJson(nonMember).code, 'not_clan_member');

        const humanTarget = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.leader}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(humanTarget.status, 400);
        assert.strictEqual(parseJson(humanTarget).code, 'target_not_bot');

        const lockedTarget = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botLocked}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ classPlan: 92 })
        });
        assert.strictEqual(lockedTarget.status, 409);
        assert.strictEqual(parseJson(lockedTarget).code, 'class_branch_locked');
    } finally {
        PopulationConfig.developerDiagnostics = originalDeveloperDiagnostics;
        World.user = originalUser;
        PlayerActivitySignal.reset();
        await Database.close();
        fs.rmSync(isolated.directory, { recursive: true, force: true });
    }
}

async function runUiChecks() {
    const appSource = fs.readFileSync(path.join(rootDir, 'src', 'WorldObserver', 'public', 'app.js'), 'utf8');
    const UiLanguage = require('../src/WorldObserver/public/uiLanguage');
    const WorldObserverFormat = require('../src/WorldObserver/public/format');

    const editableBot = {
        id: 201,
        name: 'Rogue<script>alert(1)</script>',
        kind: 'bot',
        isBot: true,
        isLeader: false,
        classId: 7,
        className: 'Rogue',
        role: 'dagger',
        level: 30,
        activity: 'hunting',
        region: 'Giran',
        classPlan: null,
        classPlanEditable: true,
        availableBranches: [
            { targetClassId: 92, targetClassName: 'Sagittarius', path: 'Hawkeye → Sagittarius', role: 'archer' },
            { targetClassId: 93, targetClassName: 'Adventurer', path: 'Treasure Hunter → Adventurer', role: 'dagger' }
        ],
        levelLock: null,
        minLevelLock: 30,
        maxLevelLock: 78,
        combatStance: null,
        buffMode: null,
        supportOnly: false,
        spoilFirst: false
    };
    const lockedBot = {
        id: 202,
        name: 'LockedArcher',
        kind: 'bot',
        isBot: true,
        isLeader: false,
        classId: 9,
        className: 'Hawkeye',
        role: 'archer',
        level: 55,
        activity: 'hunting',
        region: 'Aden',
        classPlan: 92,
        classPlanEditable: false,
        availableBranches: [],
        levelLock: 60,
        minLevelLock: 55,
        maxLevelLock: 78,
        combatStance: 'aggressive',
        buffMode: null,
        supportOnly: false,
        spoilFirst: false
    };
    const healerBot = {
        id: 203,
        name: 'ClanCleric',
        kind: 'bot',
        isBot: true,
        isLeader: false,
        classId: 15,
        className: 'Cleric',
        role: 'healer',
        level: 30,
        activity: 'hunting',
        region: 'Giran',
        classPlan: null,
        classPlanEditable: true,
        availableBranches: [],
        levelLock: null,
        minLevelLock: 30,
        maxLevelLock: 78,
        combatStance: 'defensive',
        buffMode: 'magic',
        supportOnly: true,
        spoilFirst: false
    };
    const bufferBot = {
        id: 204,
        name: 'ClanProphet',
        kind: 'bot',
        isBot: true,
        isLeader: false,
        classId: 17,
        className: 'Prophet',
        role: 'buffer',
        level: 45,
        activity: 'hunting',
        region: 'Oren',
        classPlan: null,
        classPlanEditable: false,
        availableBranches: [],
        levelLock: null,
        minLevelLock: 45,
        maxLevelLock: 78,
        combatStance: null,
        buffMode: null,
        supportOnly: false,
        spoilFirst: false
    };
    const spoilerBot = {
        id: 205,
        name: 'ClanScavenger',
        kind: 'bot',
        isBot: true,
        isLeader: false,
        classId: 54,
        className: 'Scavenger',
        role: 'spoiler',
        level: 30,
        activity: 'hunting',
        region: 'Giran',
        classPlan: null,
        classPlanEditable: true,
        availableBranches: [],
        levelLock: null,
        minLevelLock: 30,
        maxLevelLock: 78,
        combatStance: null,
        buffMode: null,
        supportOnly: false,
        spoilFirst: true
    };
    const playerMember = {
        id: 101,
        name: 'PlayerLeader',
        kind: 'player',
        isBot: false,
        isLeader: true,
        className: 'Knight',
        role: 'member',
        level: 60,
        activity: 'online',
        region: 'Giran'
    };

    let renderCount = 0;
    const context = vm.createContext({
        state: {
            selectedClanId: 7,
            clanRequest: 1,
            clanBotControlState: {},
            clanBotControlTimers: {},
            clanDetail: {
                clan: { id: 7, playerManaged: true },
                botControlOptions: {
                    combatStances: ['balanced', 'aggressive', 'defensive', 'ranged'],
                    buffModes: ['auto', 'physical', 'magic', 'minimal']
                },
                members: [playerMember, editableBot, lockedBot, healerBot, bufferBot, spoilerBot],
                bots: [editableBot, lockedBot, healerBot, bufferBot, spoilerBot],
                operation: { members: [{ characterId: 201, role: 'dagger' }] }
            }
        },
        els: { clansModal: { querySelector: () => null } },
        window: { clearTimeout() {}, setTimeout() { return 1; } },
        UiLanguage,
        WorldObserverFormat,
        ROLE_LABELS: { dagger: 'Dagger', archer: 'Archer', healer: 'Healer', buffer: 'Buffer', spoiler: 'Spoiler', member: 'Member' },
        readableToken: (v) => String(v || ''),
        roleLabel: (v) => ({ dagger: 'Dagger', archer: 'Archer', healer: 'Healer', buffer: 'Buffer', spoiler: 'Spoiler', member: 'Member' }[v] || String(v || '')),
        activityLabel: (v) => String(v || ''),
        renderClanDetail() { renderCount += 1; },
        fetch: null
    });

    for (const name of [
        'escapeHtml', 'text', 'number', 'uiLabel',
        'resetClanBotControlState', 'clanBotControlErrorMessage', 'parseClanBotLevelLockInput',
        'clanBotControlMarkup', 'clanMemberRowMarkup', 'applyClanBotControlResult',
        'updateClanBotSettings', 'updateClanBotLevelLock'
    ]) {
        const declaration = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(appSource);
        assert(declaration, `UI function ${name} must exist in app.js`);
        const start = declaration.index;
        const next = /^(?:async )?function /m.exec(appSource.slice(start + declaration[0].length));
        const end = next ? start + declaration[0].length + next.index : appSource.length;
        vm.runInContext(appSource.slice(start, end), context);
    }

    // Editable DD bot renders class path, level cap, stance — without buff/support/spoil clutter.
    const editableMarkup = context.clanMemberRowMarkup(editableBot, { playerManaged: true, includeLeaderCrown: true });
    assert(editableMarkup.includes('class="clan-member-item"'));
    assert(editableMarkup.includes('class="clan-bot-controls"'));
    assert(editableMarkup.includes('class="clan-bot-control-slot clan-bot-control-class-plan"'));
    assert(editableMarkup.includes('data-clan-bot-class-plan="201"'));
    assert(editableMarkup.includes('data-clan-bot-level-lock="201"'));
    assert(editableMarkup.includes('min="30" max="78"'));
    assert(editableMarkup.includes('placeholder="None"'));
    assert(!editableMarkup.includes('data-clan-bot-level-lock-clear="201"'), 'empty level cap must not show clear button');
    assert(editableMarkup.includes('data-clan-bot-combat-stance="201"'));
    assert(!editableMarkup.includes('data-clan-bot-buff-mode="201"'), 'DD row must hide buffMode when default');
    assert(!editableMarkup.includes('data-clan-bot-support-only="201"'), 'DD row must hide supportOnly when default');
    assert(!editableMarkup.includes('data-clan-bot-spoil-first="201"'), 'DD row must hide spoilFirst when default');
    assert(editableMarkup.includes('<option value="" selected>Auto</option>'));
    assert(editableMarkup.includes('<option value="92">Hawkeye → Sagittarius (Archer)</option>'));
    assert(!editableMarkup.includes('<script>'), 'XSS script tag must be escaped');
    assert(editableMarkup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert(editableMarkup.indexOf('</button>') < editableMarkup.indexOf('class="clan-bot-controls"'),
        'bot controls must not be nested inside member button');

    // Locked bot renders read-only class badge (no class-plan select) + active levelLock/clear/stance controls.
    const lockedMarkup = context.clanMemberRowMarkup(lockedBot, { playerManaged: true, includeLeaderCrown: true });
    assert(lockedMarkup.includes('clan-bot-control-badge is-locked'));
    assert(!lockedMarkup.includes('data-clan-bot-class-plan'));
    assert(lockedMarkup.includes('data-clan-bot-level-lock="202"'));
    assert(lockedMarkup.includes('value="60"'));
    assert(lockedMarkup.includes('data-clan-bot-level-lock-clear="202"'));
    assert(lockedMarkup.includes('<option value="aggressive" selected>Aggressive</option>'));

    // Healer and buffer render buffMode + supportOnly, without spoilFirst.
    const healerMarkup = context.clanMemberRowMarkup(healerBot, { playerManaged: true, includeLeaderCrown: true });
    assert(healerMarkup.includes('data-clan-bot-buff-mode="203"'));
    assert(healerMarkup.includes('<option value="magic" selected>Magic</option>'));
    assert(healerMarkup.includes('data-clan-bot-support-only="203"'));
    assert(healerMarkup.includes('checked'));
    assert(!healerMarkup.includes('data-clan-bot-spoil-first="203"'));

    const bufferMarkup = context.clanMemberRowMarkup(bufferBot, { playerManaged: true, includeLeaderCrown: true });
    assert(bufferMarkup.includes('data-clan-bot-buff-mode="204"'));
    assert(bufferMarkup.includes('data-clan-bot-support-only="204"'));
    assert(!bufferMarkup.includes('data-clan-bot-spoil-first="204"'));

    // Spoiler renders spoilFirst, without buffMode/supportOnly.
    const spoilerMarkup = context.clanMemberRowMarkup(spoilerBot, { playerManaged: true, includeLeaderCrown: true });
    assert(spoilerMarkup.includes('data-clan-bot-spoil-first="205"'));
    assert(!spoilerMarkup.includes('data-clan-bot-buff-mode="205"'));
    assert(!spoilerMarkup.includes('data-clan-bot-support-only="205"'));

    // Non-default hidden settings on a DD bot stay visible so the user can revert them.
    const overriddenDdMarkup = context.clanBotControlMarkup({
        ...editableBot,
        buffMode: 'physical',
        supportOnly: true,
        spoilFirst: true
    });
    assert(overriddenDdMarkup.includes('data-clan-bot-buff-mode="201"'));
    assert(overriddenDdMarkup.includes('data-clan-bot-support-only="201"'));
    assert(overriddenDdMarkup.includes('data-clan-bot-spoil-first="201"'));

    // Human player and autonomous clan member do not render bot controls.
    const humanMarkup = context.clanMemberRowMarkup(playerMember, { playerManaged: true, includeLeaderCrown: true });
    assert(!humanMarkup.includes('clan-bot-controls'));
    const autoMarkup = context.clanMemberRowMarkup(editableBot, { playerManaged: false, includeLeaderCrown: true });
    assert(!autoMarkup.includes('clan-bot-controls'));

    // Saving classPlan updates state.clanDetail, disables controls mid-flight, increments clanRequest, and survives polling.
    let midFlightMarkup = '';
    context.fetch = async (url, reqOptions) => {
        assert.strictEqual(url, '/observer/api/clan/7/bots/201/settings');
        assert.strictEqual(reqOptions.method, 'POST');
        assert.strictEqual(reqOptions.headers['Content-Type'], 'application/json');
        assert.deepStrictEqual(JSON.parse(reqOptions.body), { classPlan: 92 });
        assert.strictEqual(context.state.clanBotControlState[201].saving, true);
        midFlightMarkup = context.clanBotControlMarkup(context.state.clanDetail.members[1]);
        return {
            ok: true,
            status: 200,
            async json() {
                return {
                    ok: true,
                    clanId: 7,
                    characterId: 201,
                    classPlan: 92,
                    classPlanEditable: true,
                    role: 'archer',
                    availableBranches: editableBot.availableBranches,
                    levelLock: null,
                    minLevelLock: 30,
                    maxLevelLock: 78,
                    combatStance: null,
                    buffMode: null,
                    supportOnly: false,
                    spoilFirst: false
                };
            }
        };
    };
    const requestBefore = context.state.clanRequest;
    await context.updateClanBotSettings(201, { classPlan: 92 });
    assert(midFlightMarkup.includes('disabled'), 'controls must be disabled while saving');
    assert(midFlightMarkup.includes('Saving…'));
    assert(context.state.clanRequest > requestBefore, 'in-flight poll token must advance');
    assert.strictEqual(context.state.clanDetail.members[1].classPlan, 92);
    assert.strictEqual(context.state.clanDetail.members[1].role, 'archer');
    assert.strictEqual(context.state.clanDetail.bots[0].classPlan, 92);
    assert.strictEqual(context.state.clanDetail.operation.members[0].role, 'archer');
    assert.strictEqual(context.state.clanBotControlState[201].status, 'success');
    assert(renderCount >= 2);

    // Saving Stage 2 partial update preserves classPlan in state.clanDetail.
    context.fetch = async (url, reqOptions) => {
        assert.strictEqual(url, '/observer/api/clan/7/bots/201/settings');
        assert.deepStrictEqual(JSON.parse(reqOptions.body), { levelLock: 52, combatStance: 'ranged' });
        return {
            ok: true,
            status: 200,
            async json() {
                return {
                    ok: true,
                    clanId: 7,
                    characterId: 201,
                    classPlan: 92,
                    classPlanEditable: true,
                    role: 'archer',
                    availableBranches: editableBot.availableBranches,
                    levelLock: 52,
                    minLevelLock: 30,
                    maxLevelLock: 78,
                    combatStance: 'ranged',
                    buffMode: null,
                    supportOnly: false,
                    spoilFirst: false
                };
            }
        };
    };
    await context.updateClanBotSettings(201, { levelLock: 52, combatStance: 'ranged' });
    assert.strictEqual(context.state.clanDetail.members[1].classPlan, 92);
    assert.strictEqual(context.state.clanDetail.members[1].levelLock, 52);
    assert.strictEqual(context.state.clanDetail.members[1].combatStance, 'ranged');

    // Client-side levelLock validation blocks out-of-range values before sending fetch.
    context.fetch = async () => {
        throw new Error('Client validation must prevent invalid levelLock POST');
    };
    await context.updateClanBotLevelLock(201, '20');
    assert.strictEqual(context.state.clanDetail.members[1].levelLock, 52);
    assert.strictEqual(context.state.clanBotControlState[201].status, 'error');
    assert.strictEqual(context.state.clanBotControlState[201].message, 'Level cap cannot be lower than the bot’s current level');

    await context.updateClanBotLevelLock(201, '99');
    assert.strictEqual(context.state.clanBotControlState[201].status, 'error');
    assert.strictEqual(context.state.clanBotControlState[201].message, 'Enter a whole level within the allowed cap, or leave blank to unlock');

    // Error response keeps previous authoritative classPlan and exposes mapped UI message.
    context.fetch = async () => ({
        ok: false,
        status: 409,
        async json() {
            return { ok: false, code: 'class_branch_locked' };
        }
    });
    await context.updateClanBotSettings(201, { classPlan: null });
    assert.strictEqual(context.state.clanDetail.members[1].classPlan, 92, 'failed update must not overwrite saved plan');
    assert.strictEqual(context.state.clanBotControlState[201].status, 'error');
    assert.strictEqual(context.state.clanBotControlState[201].message, 'Class branch is locked after the 2nd class transfer');
}

runApiTests()
    .then(runUiChecks)
    .then(() => {
        console.log('World observer clan bot control checks passed');
    })
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
