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
        autoLeader: 7200007,
        autoRogue: 7200008,
        botSolo: 7200009
    };

    seedDatabase(ids);
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();

    const originalUser = World.user;
    try {
        const synced = await Database.syncPlayerManagedClan(ids.managedClan);
        assert.strictEqual(synced.ok, true);

        // 1. GET player_managed clan detail returns classPlan, classPlanEditable, availableBranches for bots only.
        const managedRes = await callRoute('GET', `/observer/api/clan/${ids.managedClan}`);
        assert.strictEqual(managedRes.status, 200);
        const managedDetail = parseJson(managedRes);

        const humanMember = managedDetail.members.find((m) => m.id === ids.leader);
        assert.strictEqual(humanMember.isBot, false);
        assert.strictEqual(Object.hasOwn(humanMember, 'classPlan'), false);
        assert.strictEqual(Object.hasOwn(humanMember, 'classPlanEditable'), false);
        assert.strictEqual(Object.hasOwn(humanMember, 'availableBranches'), false);

        const mysticMember = managedDetail.members.find((m) => m.id === ids.botDarkMystic);
        assert.strictEqual(mysticMember.classPlan, null);
        assert.strictEqual(mysticMember.classPlanEditable, true);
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
        assert.deepStrictEqual(
            rogueMember.availableBranches.map((b) => [b.targetClassId, b.role]),
            [[92, 'archer'], [93, 'dagger']]
        );

        const lockedMember = managedDetail.members.find((m) => m.id === ids.botLocked);
        assert.strictEqual(lockedMember.classPlanEditable, false);
        assert.deepStrictEqual(lockedMember.availableBranches, []);

        // 2. GET autonomous clan detail does NOT include bot control fields.
        const autoRes = await callRoute('GET', `/observer/api/clan/${ids.autoClan}`);
        assert.strictEqual(autoRes.status, 200);
        const autoDetail = parseJson(autoRes);
        const autoBot = autoDetail.members.find((m) => m.id === ids.autoRogue);
        assert.strictEqual(Object.hasOwn(autoBot, 'classPlan'), false);
        assert.strictEqual(Object.hasOwn(autoBot, 'classPlanEditable'), false);
        assert.strictEqual(Object.hasOwn(autoBot, 'availableBranches'), false);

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

        // 5. Reset back to Auto (null).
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
        ]
    };
    const lockedBot = {
        id: 202,
        name: 'LockedArcher',
        kind: 'bot',
        isBot: true,
        isLeader: false,
        className: 'Hawkeye',
        role: 'archer',
        level: 55,
        activity: 'hunting',
        region: 'Aden',
        classPlan: 92,
        classPlanEditable: false,
        availableBranches: []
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
                members: [playerMember, editableBot, lockedBot],
                bots: [editableBot, lockedBot],
                operation: { members: [{ characterId: 201, role: 'dagger' }] }
            }
        },
        els: { clansModal: { querySelector: () => null } },
        window: { clearTimeout() {}, setTimeout() { return 1; } },
        UiLanguage,
        WorldObserverFormat,
        ROLE_LABELS: { dagger: 'Dagger', archer: 'Archer', member: 'Member' },
        readableToken: (v) => String(v || ''),
        roleLabel: (v) => ({ dagger: 'Dagger', archer: 'Archer', member: 'Member' }[v] || String(v || '')),
        activityLabel: (v) => String(v || ''),
        renderClanDetail() { renderCount += 1; },
        fetch: null
    });

    for (const name of [
        'escapeHtml', 'text', 'number', 'uiLabel',
        'resetClanBotControlState', 'clanBotControlErrorMessage', 'clanBotControlMarkup',
        'clanMemberRowMarkup', 'applyClanBotControlResult', 'updateClanBotSettings'
    ]) {
        const declaration = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(appSource);
        assert(declaration, `UI function ${name} must exist in app.js`);
        const start = declaration.index;
        const next = /^(?:async )?function /m.exec(appSource.slice(start + declaration[0].length));
        const end = next ? start + declaration[0].length + next.index : appSource.length;
        vm.runInContext(appSource.slice(start, end), context);
    }

    // Editable bot renders outside <button>, with XSS escaped and future-ready container.
    const editableMarkup = context.clanMemberRowMarkup(editableBot, { playerManaged: true, includeLeaderCrown: true });
    assert(editableMarkup.includes('class="clan-member-item"'));
    assert(editableMarkup.includes('class="clan-bot-controls"'));
    assert(editableMarkup.includes('class="clan-bot-control-slot clan-bot-control-class-plan"'));
    assert(editableMarkup.includes('data-clan-bot-class-plan="201"'));
    assert(editableMarkup.includes('<option value="" selected>Auto</option>'));
    assert(editableMarkup.includes('<option value="92">Hawkeye → Sagittarius (Archer)</option>'));
    assert(!editableMarkup.includes('<script>'), 'XSS script tag must be escaped');
    assert(editableMarkup.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert(editableMarkup.indexOf('</button>') < editableMarkup.indexOf('class="clan-bot-controls"'),
        'bot controls must not be nested inside member button');

    // Locked bot renders read-only badge without <select>.
    const lockedMarkup = context.clanMemberRowMarkup(lockedBot, { playerManaged: true, includeLeaderCrown: true });
    assert(lockedMarkup.includes('clan-bot-control-badge is-locked'));
    assert(!lockedMarkup.includes('<select'));

    // Human player and autonomous clan member do not render bot controls.
    const humanMarkup = context.clanMemberRowMarkup(playerMember, { playerManaged: true, includeLeaderCrown: true });
    assert(!humanMarkup.includes('clan-bot-controls'));
    const autoMarkup = context.clanMemberRowMarkup(editableBot, { playerManaged: false, includeLeaderCrown: true });
    assert(!autoMarkup.includes('clan-bot-controls'));

    // Saving flow updates state.clanDetail, disables select mid-flight, increments clanRequest, and survives polling.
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
                    availableBranches: editableBot.availableBranches
                };
            }
        };
    };
    const requestBefore = context.state.clanRequest;
    await context.updateClanBotSettings(201, '92');
    assert(midFlightMarkup.includes('disabled'), 'select must be disabled while saving');
    assert(midFlightMarkup.includes('Saving…'));
    assert(context.state.clanRequest > requestBefore, 'in-flight poll token must advance');
    assert.strictEqual(context.state.clanDetail.members[1].classPlan, 92);
    assert.strictEqual(context.state.clanDetail.members[1].role, 'archer');
    assert.strictEqual(context.state.clanDetail.bots[0].classPlan, 92);
    assert.strictEqual(context.state.clanDetail.operation.members[0].role, 'archer');
    assert.strictEqual(context.state.clanBotControlState[201].status, 'success');
    assert(renderCount >= 2);

    // Error response keeps previous authoritative classPlan and exposes mapped UI message.
    context.fetch = async () => ({
        ok: false,
        status: 409,
        async json() {
            return { ok: false, code: 'class_branch_locked' };
        }
    });
    await context.updateClanBotSettings(201, '');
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
