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
const SpotService = invoke('GameServer/Bot/AI/SpotService');
const SpotProfiles = invoke('GameServer/Bot/Population/SpotProfiles');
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
    const originalWorldNpc = World.npc;
    const originalSpotServiceSpots = SpotService.spots;
    const originalDeveloperDiagnostics = PopulationConfig.developerDiagnostics;
    try {
        PopulationConfig.developerDiagnostics = true;
        const MinionManager = invoke('GameServer/World/RaidBossMinionManager');
        const fieldMobs = DataCache.npcs.filter((row) => row.template?.kind === 'Monster'
            && !row.template?.raidBoss
            && row.template?.title !== 'Quest Monster'
            && !MinionManager.groupsByBoss.has(Number(row.selfId))
            && row.template.level >= 28 && row.template.level <= 36).slice(0, 3);
        assert(fieldMobs.length >= 2, 'DataCache must contain at least 2 ordinary level 28-36 mob templates');
        const makeSpawnDef = (npcRow, baseX, baseY, baseZ) => ({
            npc: npcRow,
            spawn: {
                selfId: npcRow.selfId,
                respawn: 60,
                total: 4,
                coords: [
                    { locX: baseX, locY: baseY, locZ: baseZ, head: 0 },
                    { locX: baseX + 150, locY: baseY, locZ: baseZ, head: 0 },
                    { locX: baseX, locY: baseY + 150, locZ: baseZ, head: 0 },
                    { locX: baseX + 150, locY: baseY + 150, locZ: baseZ, head: 0 }
                ]
            },
            bounds: []
        });
        World.npc = {
            spawns: [],
            grid: {},
            definitions: [
                makeSpawnDef(fieldMobs[0], 110000, 148600, -3400),
                makeSpawnDef(fieldMobs[1], 45000, 142885, -2700),
                ...(fieldMobs[2] ? [makeSpawnDef(fieldMobs[2], 110000, 53171, -1496)] : [])
            ]
        };
        SpotService.reset();
        SpotProfiles.reset();

        const effectiveCap = ProgressionCap.effectiveLevelCap();
        const synced = await Database.syncPlayerManagedClan(ids.managedClan);
        assert.strictEqual(synced.ok, true);

        // 0. Assignable spots endpoint: GET returns non-raid spots with ETag/304, POST -> 405.
        const spotsMethodRes = await callRoute('POST', '/observer/api/clans/assignable-spots');
        assert.strictEqual(spotsMethodRes.status, 405);
        assert.strictEqual(spotsMethodRes.headers.Allow, 'GET');

        const spotsRes = await callRoute('GET', '/observer/api/clans/assignable-spots');
        assert.strictEqual(spotsRes.status, 200);
        assert.strictEqual(spotsRes.headers['Cache-Control'], 'no-cache');
        assert(spotsRes.headers.ETag, 'assignable-spots must expose an ETag');
        const spotsPayload = parseJson(spotsRes);
        assert(Array.isArray(spotsPayload.spots) && spotsPayload.spots.length >= 2, 'assignable-spots must return hunting spots');
        assert.strictEqual(spotsPayload.spots.some((s) => SpotProfiles.findById(s.id)?.raidBoss === true), false,
            'assignable-spots must exclude raid boss spots');
        for (let i = 1; i < spotsPayload.spots.length; i += 1) {
            const prev = spotsPayload.spots[i - 1];
            const curr = spotsPayload.spots[i];
            assert(
                prev.avgLevel < curr.avgLevel
                || (prev.avgLevel === curr.avgLevel && prev.name.localeCompare(curr.name) <= 0),
                'assignable-spots must be sorted by avgLevel, name'
            );
        }
        assert.deepStrictEqual(Object.keys(spotsPayload.spots[0]).sort(), ['areaName', 'avgLevel', 'id', 'maxLevel', 'minLevel', 'name', 'region']);
        const spotsCachedRes = await callRoute('GET', '/observer/api/clans/assignable-spots', {
            headers: { 'if-none-match': spotsRes.headers.ETag }
        });
        assert.strictEqual(spotsCachedRes.status, 304);
        assert.strictEqual(spotsCachedRes.body, undefined);

        const primaryFieldSpot = spotsPayload.spots[0];
        const raidSpot = SpotProfiles.ensure().find((s) => s.raidBoss === true);
        assert.ok(raidSpot, 'SpotProfiles must contain at least one raid boss spot for rejection checks');

        // 1. GET player_managed clan detail returns Stage 1, Stage 2 & Stage 3 control fields for bots only.
        const managedRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        assert.strictEqual(managedRes.status, 200);
        const managedDetail = parseJson(managedRes);
        assert.deepStrictEqual(managedDetail.botControlOptions.combatStances, ['balanced', 'aggressive', 'defensive', 'ranged']);
        assert.deepStrictEqual(managedDetail.botControlOptions.buffModes, ['auto', 'physical', 'magic', 'minimal']);
        assert.deepStrictEqual(managedDetail.botControlOptions.directives, ['auto', 'farm_spot', 'earn_adena', 'standby_town']);
        assert(Array.isArray(managedDetail.botControlOptions.standbyTowns));
        assert(managedDetail.botControlOptions.standbyTowns.includes('Giran'));
        assert(managedDetail.botControlOptions.standbyTowns.includes('Aden'));
        assert(managedDetail.botControlOptions.standbyTowns.includes('Floran Village'));

        const humanMember = managedDetail.members.find((m) => m.id === ids.leader);
        assert.strictEqual(humanMember.isBot, false);
        for (const field of [
            'classPlan', 'classPlanEditable', 'availableBranches',
            'levelLock', 'minLevelLock', 'maxLevelLock',
            'combatStance', 'buffMode', 'supportOnly', 'spoilFirst',
            'directive', 'assignedSpotId', 'assignedSpotName', 'standbyTown'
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
        assert.strictEqual(mysticMember.directive, 'auto');
        assert.strictEqual(mysticMember.assignedSpotId, null);
        assert.strictEqual(mysticMember.assignedSpotName, null);
        assert.strictEqual(mysticMember.standbyTown, null);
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
            'combatStance', 'buffMode', 'supportOnly', 'spoilFirst',
            'directive', 'assignedSpotId', 'assignedSpotName', 'standbyTown'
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

        // 4c. Stage 3 directives: farm_spot + assignedSpotId, earn_adena, standby_town + standbyTown, return to auto.
        await Observer.snapshotJson();
        const statsBeforeStage3 = Observer.snapshotCacheStats();
        assert.strictEqual(statsBeforeStage3.hasValue, true);

        const farmSpotRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'farm_spot', assignedSpotId: primaryFieldSpot.id })
        });
        assert.strictEqual(farmSpotRes.status, 200);
        const farmSpotBody = parseJson(farmSpotRes);
        assert.strictEqual(farmSpotBody.ok, true);
        assert.strictEqual(farmSpotBody.directive, 'farm_spot');
        assert.strictEqual(farmSpotBody.assignedSpotId, primaryFieldSpot.id);
        assert.strictEqual(farmSpotBody.assignedSpotName, primaryFieldSpot.name);
        assert.strictEqual(farmSpotBody.standbyTown, null);
        assert.strictEqual(farmSpotBody.classPlan, 93, 'Stage 3 update must preserve classPlan');
        assert.strictEqual(farmSpotBody.levelLock, 52, 'Stage 3 update must preserve levelLock');
        assert.strictEqual(farmSpotBody.combatStance, 'ranged', 'Stage 3 update must preserve combatStance');
        assert.strictEqual(farmSpotBody.buffMode, 'magic', 'Stage 3 update must preserve buffMode');
        assert.strictEqual(farmSpotBody.supportOnly, true, 'Stage 3 update must preserve supportOnly');
        assert.strictEqual(farmSpotBody.spoilFirst, true, 'Stage 3 update must preserve spoilFirst');
        assert.strictEqual(Observer.snapshotCacheStats().hasValue, false, 'snapshot cache must invalidate on Stage 3 directive change');

        const farmSpotGetRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        const farmSpotRogue = parseJson(farmSpotGetRes).members.find((m) => m.id === ids.botRogue);
        assert.strictEqual(farmSpotRogue.directive, 'farm_spot');
        assert.strictEqual(farmSpotRogue.assignedSpotId, primaryFieldSpot.id);
        assert.strictEqual(farmSpotRogue.assignedSpotName, primaryFieldSpot.name);

        const earnAdenaRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'earn_adena' })
        });
        assert.strictEqual(earnAdenaRes.status, 200);
        const earnAdenaBody = parseJson(earnAdenaRes);
        assert.strictEqual(earnAdenaBody.directive, 'earn_adena');
        assert.strictEqual(earnAdenaBody.assignedSpotId, primaryFieldSpot.id, 'switching directive must preserve saved assignedSpotId');
        assert.strictEqual(earnAdenaBody.classPlan, 93);
        assert.strictEqual(earnAdenaBody.levelLock, 52);

        const standbyTownRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'standby_town', standbyTown: 'Giran' })
        });
        assert.strictEqual(standbyTownRes.status, 200);
        const standbyTownBody = parseJson(standbyTownRes);
        assert.strictEqual(standbyTownBody.directive, 'standby_town');
        assert.strictEqual(standbyTownBody.standbyTown, 'Giran');
        assert.strictEqual(standbyTownBody.classPlan, 93);
        assert.strictEqual(standbyTownBody.combatStance, 'ranged');

        const standbyAutoTownRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'standby_town', standbyTown: null })
        });
        assert.strictEqual(standbyAutoTownRes.status, 200);
        assert.strictEqual(parseJson(standbyAutoTownRes).standbyTown, null);

        const autoDirectiveRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'auto', assignedSpotId: null })
        });
        assert.strictEqual(autoDirectiveRes.status, 200);
        const autoDirectiveBody = parseJson(autoDirectiveRes);
        assert.strictEqual(autoDirectiveBody.directive, 'auto');
        assert.strictEqual(autoDirectiveBody.assignedSpotId, null);
        assert.strictEqual(autoDirectiveBody.assignedSpotName, null);
        assert.strictEqual(autoDirectiveBody.standbyTown, null);
        assert.strictEqual(autoDirectiveBody.classPlan, 93);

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

        const badDirectiveRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'camp_raid' })
        });
        assert.strictEqual(badDirectiveRes.status, 400);
        assert.strictEqual(parseJson(badDirectiveRes).code, 'invalid_directive');

        const missingSpotRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'farm_spot' })
        });
        assert.strictEqual(missingSpotRes.status, 400);
        assert.strictEqual(parseJson(missingSpotRes).code, 'assigned_spot_required');

        const nullSpotRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'farm_spot', assignedSpotId: null })
        });
        assert.strictEqual(nullSpotRes.status, 400);
        assert.strictEqual(parseJson(nullSpotRes).code, 'assigned_spot_required');

        const unknownSpotRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'farm_spot', assignedSpotId: 'spot:nonexistent:999' })
        });
        assert.strictEqual(unknownSpotRes.status, 400);
        assert.strictEqual(parseJson(unknownSpotRes).code, 'invalid_assigned_spot');

        const raidSpotRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'farm_spot', assignedSpotId: raidSpot.id })
        });
        assert.strictEqual(raidSpotRes.status, 400);
        assert.strictEqual(parseJson(raidSpotRes).code, 'raid_spot_not_allowed');

        const badTownRes = await callRoute('POST', `/observer/api/clan/${ids.managedClan}/bots/${ids.botRogue}/settings`, {
            headers: postHeaders,
            body: JSON.stringify({ directive: 'standby_town', standbyTown: 'Atlantis' })
        });
        assert.strictEqual(badTownRes.status, 400);
        assert.strictEqual(parseJson(badTownRes).code, 'invalid_standby_town');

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
        World.npc = originalWorldNpc;
        SpotService.spots = originalSpotServiceSpots;
        SpotProfiles.reset();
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
        spoilFirst: false,
        directive: 'auto',
        assignedSpotId: null,
        assignedSpotName: null,
        standbyTown: null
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
        spoilFirst: false,
        directive: 'auto',
        assignedSpotId: null,
        assignedSpotName: null,
        standbyTown: null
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
            clanOpen: true,
            clanRequest: 1,
            clanBotControlState: {},
            clanBotControlTimers: {},
            clanBotControlDrafts: {},
            assignableSpots: null,
            assignableSpotsLoading: false,
            assignableSpotsError: null,
            clanDetail: {
                clan: { id: 7, playerManaged: true },
                botControlOptions: {
                    combatStances: ['balanced', 'aggressive', 'defensive', 'ranged'],
                    buffModes: ['auto', 'physical', 'magic', 'minimal'],
                    directives: ['auto', 'farm_spot', 'earn_adena', 'standby_town'],
                    standbyTowns: ['Aden', 'Dion', 'Floran Village', 'Giran', 'Oren']
                },
                members: [playerMember, editableBot, lockedBot, healerBot, bufferBot, spoilerBot],
                bots: [editableBot, lockedBot, healerBot, bufferBot, spoilerBot],
                operation: { members: [{ characterId: 201, role: 'dagger' }] }
            }
        },
        els: { clansModal: { querySelector: () => null } },
        window: { clearTimeout() {}, setTimeout() { return 1; } },
        // app.js mounts the auxiliary squad module; this sandbox pins bot controls only.
        clanAuxiliaries: { isEditing: () => false },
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
        'loadAssignableSpots', 'formatAssignableSpotOption', 'clanBotSpotOptionsMarkup',
        'clanBotControlMarkup', 'clanMemberRowMarkup', 'applyClanBotControlResult',
        'updateClanBotSettings', 'updateClanBotLevelLock',
        'updateClanBotDirective', 'updateClanBotAssignedSpot', 'updateClanBotStandbyTown'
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

    // Stage 3 UI: default 'auto' renders directive selector without spot or standby town slots.
    const defaultDirectiveMarkup = context.clanBotControlMarkup(context.state.clanDetail.members[1]);
    assert(defaultDirectiveMarkup.includes('data-clan-bot-directive="201"'));
    assert(defaultDirectiveMarkup.includes('<option value="auto" selected>Auto</option>'));
    assert(!defaultDirectiveMarkup.includes('data-clan-bot-assigned-spot="201"'));
    assert(!defaultDirectiveMarkup.includes('data-clan-bot-standby-town="201"'));

    // Stage 3 UI: loadAssignableSpots loads once per session and caches in state.assignableSpots.
    let spotFetches = 0;
    const mockSpots = [
        { id: 'spot:near:1', name: 'Execution Grounds', minLevel: 26, maxLevel: 32, avgLevel: 29, areaName: 'Execution Grounds', region: 'Dion' },
        { id: 'spot:near:2', name: 'Plains of the<script>Lizardmen</script>', minLevel: 35, maxLevel: 38, avgLevel: 37, areaName: 'Plains', region: 'Oren' },
        { id: 'spot:far:3', name: 'Hot Springs', minLevel: 72, maxLevel: 76, avgLevel: 74, areaName: 'Hot Springs', region: 'Goddard' }
    ];
    context.fetch = async (url) => {
        spotFetches += 1;
        assert.strictEqual(url, '/observer/api/clans/assignable-spots');
        return {
            ok: true,
            status: 200,
            async json() {
                return { spots: mockSpots };
            }
        };
    };
    await context.loadAssignableSpots();
    await context.loadAssignableSpots();
    assert.strictEqual(spotFetches, 1, 'assignable spots must only be fetched once per session');
    assert.strictEqual(context.state.assignableSpots.length, 3);

    // Selecting farm_spot when bot has no assignedSpotId enters local draft state without sending POST.
    context.fetch = async () => {
        throw new Error('Selecting farm_spot without assignedSpotId must not send POST');
    };
    await context.updateClanBotDirective(201, 'farm_spot');
    assert.strictEqual(context.state.clanBotControlDrafts[201].directive, 'farm_spot');

    const draftMarkup = context.clanBotControlMarkup(context.state.clanDetail.members[1]);
    assert(draftMarkup.includes('<option value="farm_spot" selected>Farm spot</option>'));
    assert(draftMarkup.includes('data-clan-bot-assigned-spot="201"'));
    assert(draftMarkup.includes('data-clan-bot-spot-filter="201"'));
    assert(draftMarkup.includes('<option value="" selected>Choose spot…</option>'));
    assert(draftMarkup.includes('<optgroup label="Near level">'));
    assert(draftMarkup.includes('<optgroup label="All hunting spots">'));
    assert(draftMarkup.includes('Lv 26–32 · Execution Grounds (Dion)'));
    assert(!draftMarkup.includes('<script>Lizardmen</script>'), 'spot names must be escaped against XSS');
    assert(draftMarkup.includes('&lt;script&gt;Lizardmen&lt;/script&gt;'));

    // Simulated background poll update keeps draft state active when member still reports directive: 'auto'.
    context.state.clanDetail.members[1] = { ...context.state.clanDetail.members[1], activity: 'resting' };
    const afterPollDraftMarkup = context.clanBotControlMarkup(context.state.clanDetail.members[1]);
    assert(afterPollDraftMarkup.includes('data-clan-bot-assigned-spot="201"'), 'draft must survive background poll');

    // Cancelling farm_spot draft back to 'auto' clears draft without POST.
    await context.updateClanBotDirective(201, 'auto');
    assert.strictEqual(context.state.clanBotControlDrafts[201], undefined);
    assert(!context.clanBotControlMarkup(context.state.clanDetail.members[1]).includes('data-clan-bot-assigned-spot="201"'));

    // Re-enter farm_spot draft, filter spots while preserving unknown/selected, then pick spot -> single POST { directive: 'farm_spot', assignedSpotId }.
    await context.updateClanBotDirective(201, 'farm_spot');
    const filteredOptions = context.clanBotSpotOptionsMarkup(context.state.clanDetail.members[1], {
        filter: 'goddard',
        assignedSpotId: null
    });
    assert(!filteredOptions.includes('Execution Grounds'));
    assert(filteredOptions.includes('Lv 72–76 · Hot Springs (Goddard)'));

    context.fetch = async (url, reqOptions) => {
        assert.strictEqual(url, '/observer/api/clan/7/bots/201/settings');
        assert.deepStrictEqual(JSON.parse(reqOptions.body), { directive: 'farm_spot', assignedSpotId: 'spot:near:1' });
        return {
            ok: true,
            status: 200,
            async json() {
                return {
                    ok: true,
                    clanId: 7,
                    characterId: 201,
                    directive: 'farm_spot',
                    assignedSpotId: 'spot:near:1',
                    assignedSpotName: 'Execution Grounds',
                    standbyTown: null
                };
            }
        };
    };
    await context.updateClanBotAssignedSpot(201, 'spot:near:1');
    assert.strictEqual(context.state.clanBotControlDrafts[201], undefined, 'draft must clear once spot is saved');
    assert.strictEqual(context.state.clanDetail.members[1].directive, 'farm_spot');
    assert.strictEqual(context.state.clanDetail.members[1].assignedSpotId, 'spot:near:1');
    assert.strictEqual(context.state.clanDetail.members[1].assignedSpotName, 'Execution Grounds');

    // When assignableSpots catalog has not loaded yet, assignedSpotName still renders immediately.
    const savedSpotsCatalog = context.state.assignableSpots;
    context.state.assignableSpots = null;
    const preCatalogFarmMarkup = context.clanBotControlMarkup(context.state.clanDetail.members[1]);
    assert(preCatalogFarmMarkup.includes('<option value="spot:near:1" selected>Execution Grounds</option>'));
    context.state.assignableSpots = savedSpotsCatalog;

    // Switching to standby_town hides spot selector, shows town selector, and saves standbyTown.
    context.fetch = async (url, reqOptions) => {
        assert.strictEqual(url, '/observer/api/clan/7/bots/201/settings');
        assert.deepStrictEqual(JSON.parse(reqOptions.body), { directive: 'standby_town' });
        return {
            ok: true,
            status: 200,
            async json() {
                return {
                    ok: true,
                    clanId: 7,
                    characterId: 201,
                    directive: 'standby_town',
                    assignedSpotId: 'spot:near:1',
                    assignedSpotName: 'Execution Grounds',
                    standbyTown: null
                };
            }
        };
    };
    await context.updateClanBotDirective(201, 'standby_town');
    const standbyMarkup = context.clanBotControlMarkup(context.state.clanDetail.members[1]);
    assert(!standbyMarkup.includes('data-clan-bot-assigned-spot="201"'));
    assert(standbyMarkup.includes('data-clan-bot-standby-town="201"'));
    assert(standbyMarkup.includes('<option value="" selected>Auto (Clan Hall / Nearest)</option>'));
    assert(standbyMarkup.includes('<option value="Giran">Giran</option>'));

    context.fetch = async (url, reqOptions) => {
        assert.strictEqual(url, '/observer/api/clan/7/bots/201/settings');
        assert.deepStrictEqual(JSON.parse(reqOptions.body), { directive: 'standby_town', standbyTown: 'Giran' });
        return {
            ok: true,
            status: 200,
            async json() {
                return {
                    ok: true,
                    clanId: 7,
                    characterId: 201,
                    directive: 'standby_town',
                    assignedSpotId: 'spot:near:1',
                    assignedSpotName: 'Execution Grounds',
                    standbyTown: 'Giran'
                };
            }
        };
    };
    await context.updateClanBotStandbyTown(201, 'Giran');
    assert.strictEqual(context.state.clanDetail.members[1].standbyTown, 'Giran');
    assert(context.clanBotControlMarkup(context.state.clanDetail.members[1]).includes('<option value="Giran" selected>Giran</option>'));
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
