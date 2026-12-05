'use strict';
// Stage 4 auxiliary squads over the observer: the route contract (methods, the
// JSON content type, status mapping by service code, cache invalidation after a
// write) and the clan UI module (drafts survive a re-render, occupied bots stay
// disabled, a farm-spot directive waits for a ground). The backend service has
// its own test (test_clan_auxiliary_squads.js); this one pins the web layer.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Readable } = require('stream');
const { DatabaseSync } = require('node:sqlite');

const rootDir = path.resolve(__dirname, '..');
const isolated = require('./helpers/isolatedSocialDatabase')('observer-clan-auxiliary-squads', rootDir);
require('./helpers/databaseIsolation');

require('../src/Global');
isolated.assertConfigured(options.default);

const DataCache = invoke('GameServer/DataCache');
DataCache.init();

const Database = invoke('Database');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BackgroundPartyState = invoke('GameServer/Bot/Population/BackgroundPartyState');
const ClanService = invoke('GameServer/Clan/ClanService');
const ClanBotControlService = invoke('GameServer/Clan/ClanBotControlService');
const SpotProfiles = invoke('GameServer/Bot/Population/SpotProfiles');
const Observer = invoke('WorldObserver/WorldObserverServer');
const UiLanguage = require('../src/WorldObserver/public/uiLanguage');
const Format = require('../src/WorldObserver/public/format');
const Auxiliaries = require('../src/WorldObserver/public/clanAuxiliaries');
assert(UiLanguage && Format && Auxiliaries, 'the UI modules load in Node');

const ids = { clan: 99601, leader: 250001, a: 250002, b: 250003, c: 250004, d: 250005, e: 250006, f: 250007,
    autoClan: 99602, autoLeader: 250010, autoBot: 250011 };

// The observer tests boot no live world, so SpotService has no indexed spots to
// derive the catalogue from: these two grounds stand in for the datapack ones.
const testGrounds = [
    { id: 'test_ground_a', name: 'Ruins of Agony', center: null, minLevel: 30, maxLevel: 38, avgLevel: 34,
        area: { name: 'Ruins of Agony' } },
    { id: 'test_ground_b', name: 'Death Pass', center: null, minLevel: 40, maxLevel: 48, avgLevel: 44,
        area: { name: 'Death Pass' } }
];

function removeDatabaseFiles() {
    [isolated.world, `${isolated.world}-wal`, `${isolated.world}-shm`].forEach((file) => fs.rmSync(file, { force: true }));
}

function seedDatabase() {
    removeDatabaseFiles();
    const seed = new DatabaseSync(isolated.world);
    seed.exec(fs.readFileSync(path.join(rootDir, 'database', 'sql', 'sqlite.sql'), 'utf8'));
    const insertAccount = seed.prepare('INSERT INTO accounts(username, password) VALUES (?, ?)');
    for (const account of ['aux_leader', 'bot_pop_aux_a', 'bot_pop_aux_b', 'bot_pop_aux_c', 'bot_pop_aux_d',
        'bot_pop_aux_e', 'bot_pop_aux_f', 'aux_auto_leader', 'bot_pop_aux_auto']) {
        insertAccount.run(account, 'test-only');
    }
    const exp40 = Number(DataCache.experience[39]), exp60 = Number(DataCache.experience[59]);
    const insertCharacter = seed.prepare(`INSERT INTO characters(
        id, username, name, classId, race, level, exp, sp, maxHp, maxMp,
        sex, face, hair, hairColor, locX, locY, locZ, clanId, clanPrivileges
    ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, 1200, 600, 0, 0, 0, 0, 83400, 148600, -3400, ?, ?)`);
    insertCharacter.run(ids.leader, 'aux_leader', 'AuxLeader', 4, 60, exp60, ids.clan, 2047);
    const botNames = { a: ['bot_pop_aux_a', 'AuxA', 7], b: ['bot_pop_aux_b', 'AuxB', 7],
        c: ['bot_pop_aux_c', 'AuxC', 7], d: ['bot_pop_aux_d', 'AuxD', 7],
        e: ['bot_pop_aux_e', 'AuxE', 15], f: ['bot_pop_aux_f', 'AuxF', 54] };
    for (const [key, [account, name, classId]] of Object.entries(botNames)) {
        insertCharacter.run(ids[key], account, name, classId, 40, exp40, ids.clan, 0);
    }
    insertCharacter.run(ids.autoLeader, 'aux_auto_leader', 'AutoLead', 4, 60, exp60, ids.autoClan, 2047);
    insertCharacter.run(ids.autoBot, 'bot_pop_aux_auto', 'AutoBot', 7, 40, exp40, ids.autoClan, 0);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.clan, 'AuxSquadClan', ids.leader);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.autoClan, 'AutoSquadClan', ids.autoLeader);
    seed.prepare(`INSERT INTO clan_simulation_clans(clanId, version, mode, createdAt, updatedAt, stateJson)
        VALUES (?, 1, 'autonomous', 1000, 1000, ?)`).run(ids.autoClan, JSON.stringify({
        clanId: ids.autoClan, mode: 'autonomous', leaderId: ids.autoLeader, memberIds: [ids.autoLeader, ids.autoBot]
    }));
    const insertLife = seed.prepare(`INSERT INTO bot_life_state(
        characterId, accountName, characterName, level, exp, sp, activity, phase,
        hp, maxHp, mp, maxMp, inventorySummary, statsJson, simulationRevision, updatedAt
    ) VALUES (?, ?, ?, ?, ?, 0, 'hunting', 'cold', 1200, 1200, 600, 600, '{}', ?, 1, 1000)`);
    const bot = (id, account, name, classId, role, clanId) => insertLife.run(id, account, name, 40, exp40,
        JSON.stringify({ generatedCold: true, classId, role, clanId }));
    bot(ids.a, 'bot_pop_aux_a', 'AuxA', 7, 'dagger', ids.clan);
    bot(ids.b, 'bot_pop_aux_b', 'AuxB', 7, 'dagger', ids.clan);
    bot(ids.c, 'bot_pop_aux_c', 'AuxC', 7, 'archer', ids.clan);
    bot(ids.d, 'bot_pop_aux_d', 'AuxD', 7, 'spoiler', ids.clan);
    bot(ids.e, 'bot_pop_aux_e', 'AuxE', 15, 'healer', ids.clan);
    bot(ids.f, 'bot_pop_aux_f', 'AuxF', 54, 'buffer', ids.clan);
    bot(ids.autoBot, 'bot_pop_aux_auto', 'AutoBot', 7, 'dagger', ids.autoClan);
    seed.close();
}

function callRoute(method, url, { body, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const request = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
        Object.assign(request, { url, method, headers, socket: { remoteAddress: '127.0.0.1' } });
        const out = { status: null, headers: null, body: undefined, writes: 0 };
        const timer = setTimeout(() => reject(new Error(`${method} ${url} timed out`)), 10000);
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

function jsonBody(out) {
    return JSON.parse(Buffer.isBuffer(out.body) ? out.body.toString('utf8') : out.body);
}

function callJson(method, url, payload) {
    return callRoute(method, url, {
        body: payload === undefined ? undefined : JSON.stringify(payload),
        headers: payload === undefined ? {} : { 'content-type': 'application/json' }
    });
}

async function apiChecks() {
    const base = `/observer/api/clan/${ids.clan}/squads`;
    const item = (squadId) => `${base}/${squadId}`;

    // An empty registry: the collection carries the directives and the limits the
    // form renders, and a method outside the contract is refused with Allow.
    const empty = await callRoute('GET', base);
    assert.strictEqual(empty.status, 200);
    const emptyBody = jsonBody(empty);
    assert.deepStrictEqual([emptyBody.clanId, emptyBody.squads.length], [ids.clan, 0]);
    assert.deepStrictEqual(emptyBody.directives, ['auto', 'farm_spot', 'earn_adena']);
    assert.deepStrictEqual(emptyBody.limits, { minMembers: 2, maxMembers: 9, maxName: 48 });
    const wrongMethod = await callRoute('DELETE', base);
    assert.deepStrictEqual([wrongMethod.status, wrongMethod.headers.Allow], [405, 'GET, POST']);

    // POST and PATCH need JSON (a cross-origin write stays behind a preflight);
    // DELETE carries no body and is not gated on the content type.
    const noType = await callRoute('POST', base, { body: '{}' });
    assert.deepStrictEqual([noType.status, jsonBody(noType).code], [415, 'invalid_content_type']);
    const noPatchType = await callRoute('PATCH', item(1), { body: '{}' });
    assert.deepStrictEqual([noPatchType.status, jsonBody(noPatchType).code], [415, 'invalid_content_type']);

    // Payload validation reaches the service and comes back as 400 with its code.
    const noName = await callJson('POST', base, { name: '  ', memberIds: [ids.a, ids.b] });
    assert.deepStrictEqual([noName.status, jsonBody(noName).code], [400, 'invalid_name']);
    const tooSmall = await callJson('POST', base, { name: 'Alpha', memberIds: [ids.a] });
    assert.deepStrictEqual([tooSmall.status, jsonBody(tooSmall).code], [400, 'squad_too_small']);
    const noSpot = await callJson('POST', base, { name: 'Alpha', memberIds: [ids.a, ids.b], directive: 'farm_spot' });
    assert.deepStrictEqual([noSpot.status, jsonBody(noSpot).code], [400, 'assigned_spot_required']);

    // The snapshot cache is dropped by a successful write only.
    const snapshotBefore = await callRoute('GET', '/observer/api/snapshot');
    assert.strictEqual(snapshotBefore.status, 200, `snapshot failed: ${snapshotBefore.body}`);
    const snapshotCached = await callRoute('GET', '/observer/api/snapshot');
    assert.strictEqual(snapshotCached.headers.ETag, snapshotBefore.headers.ETag, 'the snapshot is cached between polls');

    const created = await callJson('POST', base, { name: 'Alpha', memberIds: [ids.a, ids.b] });
    assert.strictEqual(created.status, 200, `create failed: ${created.body}`);
    const createdBody = jsonBody(created);
    const alphaId = Number(createdBody.squad.squadId);
    assert(alphaId > 0);
    assert.deepStrictEqual(createdBody.squad.memberIds, [ids.a, ids.b]);
    assert.strictEqual(createdBody.squad.status, 'enabled');
    const snapshotAfter = await callRoute('GET', '/observer/api/snapshot');
    assert.strictEqual(snapshotAfter.status, 200);
    assert.notStrictEqual(snapshotAfter.headers.ETag, snapshotBefore.headers.ETag,
        'a squad write must drop the observer snapshot cache');

    // One bot in one squad, one name in one clan.
    const clash = await callJson('POST', base, { name: 'Beta', memberIds: [ids.a, ids.c] });
    assert.deepStrictEqual([clash.status, jsonBody(clash).code], [400, 'member_already_in_squad']);
    const nameTaken = await callJson('POST', base, { name: 'Alpha', memberIds: [ids.e, ids.f] });
    assert.deepStrictEqual([nameTaken.status, jsonBody(nameTaken).code], [409, 'squad_name_taken']);
    const outsider = await callJson('POST', base, { name: 'Gamma', memberIds: [ids.e, 999999] });
    assert.deepStrictEqual([outsider.status, jsonBody(outsider).code], [400, 'not_clan_member']);
    const second = await callJson('POST', base, { name: 'Beta', memberIds: [ids.c, ids.d] });
    assert.strictEqual(second.status, 200, `second create failed: ${second.body}`);
    const betaId = Number(jsonBody(second).squad.squadId);

    // The list names the ground of a squad from the same catalogue the
    // individual bot controls read (assignedSpotName), so the card can read it
    // before the client has loaded the spots catalogue itself.
    const catalog = ClanBotControlService.listAssignableSpots();
    assert(Array.isArray(catalog) && catalog.length > 0, 'the assignable spot catalogue must be available');
    const groundSpot = catalog[0];
    const grounded = await callJson('PATCH', item(betaId), {
        expectedRevision: Number(jsonBody(second).squad.revision),
        patch: { directive: 'farm_spot', spotId: groundSpot.id }
    });
    assert.strictEqual(grounded.status, 200, `ground patch failed: ${grounded.body}`);
    assert.strictEqual(jsonBody(grounded).squad.spotId, groundSpot.id);
    const groundedList = jsonBody(await callRoute('GET', base));
    const groundedSquad = groundedList.squads.find((squad) => squad.squadId === betaId);
    assert.strictEqual(groundedSquad.spotId, groundSpot.id);
    assert.strictEqual(groundedSquad.spotName, groundSpot.name, 'a squad must name its ground');
    assert.strictEqual(groundedList.squads.find((squad) => squad.squadId === alphaId).spotName, null,
        'a squad without a ground must not invent a spot name');

    // A patch needs the revision it was prepared from; a stale one is a conflict.
    let revision = Number(createdBody.squad.revision);
    const directive = await callJson('PATCH', item(alphaId), { expectedRevision: revision, patch: { directive: 'earn_adena' } });
    assert.strictEqual(directive.status, 200, `patch failed: ${directive.body}`);
    revision = Number(jsonBody(directive).squad.revision);
    assert.strictEqual(jsonBody(directive).squad.directive, 'earn_adena');
    const badPatch = await callJson('PATCH', item(alphaId), { expectedRevision: revision, patch: { directive: 'standby_town' } });
    assert.deepStrictEqual([badPatch.status, jsonBody(badPatch).code], [400, 'invalid_directive']);
    const missingSpot = await callJson('PATCH', item(alphaId), { expectedRevision: revision, patch: { directive: 'farm_spot' } });
    assert.deepStrictEqual([missingSpot.status, jsonBody(missingSpot).code], [400, 'assigned_spot_required']);
    const stale = await callJson('PATCH', item(alphaId), { expectedRevision: revision + 100, patch: { name: 'Alpha Two' } });
    assert.deepStrictEqual([stale.status, jsonBody(stale).code], [409, 'squad_changed']);
    const renamed = await callJson('PATCH', item(alphaId), { expectedRevision: revision, patch: { name: 'Alpha Two' } });
    assert.strictEqual(renamed.status, 200, `rename failed: ${renamed.body}`);
    revision = Number(jsonBody(renamed).squad.revision);
    const roster = await callJson('PATCH', item(alphaId), { expectedRevision: revision, patch: { memberIds: [ids.a, ids.e] } });
    assert.strictEqual(roster.status, 200, `roster patch failed: ${roster.body}`);
    assert.deepStrictEqual(jsonBody(roster).squad.memberIds, [ids.a, ids.e]);
    const notFound = await callJson('PATCH', item(999999), { expectedRevision: 1, patch: { name: 'Ghost' } });
    assert.deepStrictEqual([notFound.status, jsonBody(notFound).code], [404, 'squad_not_found']);

    // Presets: the server resolves whose saved party is meant (the clan leader).
    const exportWithoutMain = await callJson('POST', `${base}/export-preset`, {});
    assert.deepStrictEqual([exportWithoutMain.status, jsonBody(exportWithoutMain).code], [400, 'main_party_preset_required']);
    await Database.savePartyPreset(ids.leader, { version: 1, main: [{ id: ids.leader, name: 'AuxLeader' }], additional: [] });
    const exported = await callJson('POST', `${base}/export-preset`, {});
    assert.strictEqual(exported.status, 200, `export failed: ${exported.body}`);
    assert.deepStrictEqual([jsonBody(exported).squads, jsonBody(exported).total], [2, 5]);
    await Database.savePartyPreset(ids.leader, { version: 1, main: [{ id: ids.leader, name: 'AuxLeader' }],
        additional: [{ leaderId: ids.f, members: [{ id: ids.f, name: 'AuxF' }, { id: ids.b, name: 'AuxB' }] }] });
    const imported = await callJson('POST', `${base}/import-preset`, {});
    assert.strictEqual(imported.status, 200, `import failed: ${imported.body}`);
    assert.strictEqual(jsonBody(imported).created.length, 1);
    const importedId = Number(jsonBody(imported).created[0].squadId);
    assert.deepStrictEqual([...jsonBody(imported).created[0].memberIds].sort(), [ids.b, ids.f].sort());
    const importedAgain = await callJson('POST', `${base}/import-preset`, {});
    assert.deepStrictEqual([importedAgain.status, jsonBody(importedAgain).created.length, jsonBody(importedAgain).skipped.length],
        [200, 0, 1]);
    const forbiddenImport = await callJson('POST', `/observer/api/clan/${ids.autoClan}/squads/import-preset`, {});
    assert.deepStrictEqual([forbiddenImport.status, jsonBody(forbiddenImport).code], [403, 'clan_not_player_managed']);

    // Deleting a squad ends it; the beta one waits for its hot party to end.
    const deleted = await callJson('DELETE', item(importedId));
    assert.deepStrictEqual([deleted.status, jsonBody(deleted).deleted], [200, true]);
    const hot = await BackgroundPartyState.setStatus(`aux_${betaId}_0`, 'hot', 'test');
    assert.strictEqual(hot?.status, 'hot', `the beta party must go hot: ${JSON.stringify(hot)}`);
    const pending = await callJson('DELETE', item(betaId));
    assert.deepStrictEqual([pending.status, jsonBody(pending).pending, jsonBody(pending).squad.status],
        [200, true, 'paused']);
    const listed = await callRoute('GET', base);
    const listedBody = jsonBody(listed);
    assert.deepStrictEqual(listedBody.squads.map((squad) => [squad.squadId, squad.status]),
        [[alphaId, 'enabled'], [betaId, 'paused']]);
    const deleteMissing = await callJson('DELETE', item(999999));
    assert.deepStrictEqual([deleteMissing.status, jsonBody(deleteMissing).code], [404, 'squad_not_found']);

    // An autonomous clan (or one that does not exist) cannot keep squads at all.
    for (const clanId of [ids.autoClan, 999999]) {
        const forbidden = await callRoute('GET', `/observer/api/clan/${clanId}/squads`);
        assert.deepStrictEqual([forbidden.status, jsonBody(forbidden).code], [403, 'clan_not_player_managed']);
    }
    const invalidClan = await callRoute('GET', '/observer/api/clan/0/squads');
    assert.deepStrictEqual([invalidClan.status, jsonBody(invalidClan).code], [400, 'invalid_clan']);
    return { alphaId, betaId };
}

const uiSpots = [
    { id: 'spot_a', name: 'Field of Whispers', minLevel: 36, maxLevel: 44, region: 'Dion' },
    { id: 'spot_b', name: 'Cruma Marshlands', minLevel: 50, maxLevel: 58, region: 'Cruma' }
];

const uiMembers = [
    { id: 1, name: 'AuxA', level: 40, role: 'dagger', partyId: 'aux_1_0' },
    { id: 2, name: 'AuxB', level: 40, role: 'healer', partyId: 'aux_1_0' },
    { id: 3, name: 'AuxC', level: 38, role: 'archer', partyId: 'aux_2_0' },
    { id: 4, name: 'AuxD', level: 38, role: 'spoiler', partyId: 'aux_2_0' },
    { id: 5, name: 'AuxE', level: 36, role: 'buffer', partyId: null }
];

const clone = (value) => JSON.parse(JSON.stringify(value));

// An in-memory server: the list, the mutations and the preset endpoints the
// module can call, plus the request log the assertions read.
function uiFixture() {
    let squads = [
        { squadId: 1, clanId: 501, name: 'Alpha', status: 'enabled', directive: 'auto', spotId: null,
            memberIds: [1, 2], leaderId: 1, partyId: 'aux_1_0', revision: 1, running: true, partyStatus: 'active',
            members: [{ characterId: 1, name: 'AuxA', level: 40, classId: 7 }, { characterId: 2, name: 'AuxB', level: 40, classId: 7 }] },
        { squadId: 2, clanId: 501, name: 'Beta', status: 'enabled', directive: 'auto', spotId: null,
            memberIds: [3, 4], leaderId: 3, partyId: 'aux_2_0', revision: 3, running: true, partyStatus: 'active',
            members: [{ characterId: 3, name: 'AuxC', level: 38, classId: 7 }, { characterId: 4, name: 'AuxD', level: 38, classId: 7 }] }
    ];
    let deletePending = false;
    const requests = [];
    const response = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });
    const squadOf = (url) => squads.find((squad) => squad.squadId === Number(url.split('/').pop()));

    const fetchImpl = async (url, init = {}) => {
        const method = init.method || 'GET';
        const body = init.body ? JSON.parse(init.body) : null;
        requests.push({ url, method, headers: init.headers || {}, body });
        if (url === '/observer/api/clans/assignable-spots') return response({ spots: uiSpots });
        if (/\/squads$/.test(url) && method === 'GET') {
            return response({ clanId: 501, squads: clone(squads), directives: ['auto', 'farm_spot', 'earn_adena'],
                limits: { minMembers: 2, maxMembers: 9, maxName: 48 } });
        }
        if (url.endsWith('/import-preset')) return response({ ok: true, created: [{ squadId: 9 }], skipped: [] });
        if (url.endsWith('/export-preset')) return response({ ok: true, squads: 2, total: 4 });
        if (/\/squads$/.test(url) && method === 'POST') {
            const squad = { squadId: 7, clanId: 501, name: body.name, status: 'enabled', directive: body.directive,
                spotId: body.spotId, memberIds: body.memberIds, leaderId: body.memberIds[0], partyId: null,
                revision: 1, running: false, partyStatus: null,
                members: body.memberIds.map((characterId) => ({ characterId, name: `Bot${characterId}`, level: 40, classId: 7 })) };
            squads.push(squad);
            return response({ ok: true, squad: clone(squad), formation: { ok: true } });
        }
        if (/\/squads\/\d+$/.test(url) && method === 'PATCH') {
            const squad = squadOf(url);
            assert(squad, `unknown squad in ${url}`);
            Object.assign(squad, body.patch);
            squad.revision = Number(squad.revision) + 1;
            if (body.patch.memberIds) {
                squad.members = body.patch.memberIds.map((characterId) => ({ characterId, name: `Bot${characterId}`, level: 40, classId: 7 }));
            }
            return response({ ok: true, changed: true, squad: clone(squad) });
        }
        if (/\/squads\/\d+$/.test(url) && method === 'DELETE') {
            const squad = squadOf(url);
            assert(squad, `unknown squad in ${url}`);
            if (deletePending) {
                squad.status = 'paused';
                return response({ ok: true, pending: true, reason: 'party_hot', squad: clone(squad) });
            }
            squads = squads.filter((entry) => entry.squadId !== squad.squadId);
            return response({ ok: true, deleted: true, squad: { squadId: squad.squadId } });
        }
        throw new Error(`unexpected request ${method} ${url}`);
    };
    return { fetchImpl, requests, squads: () => squads, setDeletePending: (value) => { deletePending = value; } };
}

function fakeHost() {
    const listeners = {};
    return {
        hidden: true,
        innerHTML: '',
        listeners,
        addEventListener(type, handler) { listeners[type] = handler; },
        querySelector() { return null; }
    };
}

function fire(host, type, pairs) {
    host.listeners[type]({ preventDefault() {}, target: { closest: (selector) => pairs[selector] || null } });
}

async function flush() {
    for (let attempt = 0; attempt < 4; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

async function uiChecks() {
    const fixture = uiFixture();
    const controller = Auxiliaries.create({ fetch: fixture.fetchImpl });
    const context = {
        clanId: 501,
        clan: { id: 501, playerManaged: true, averageLevel: 40 },
        playerManaged: true,
        members: uiMembers,
        loadSpots: async () => uiSpots
    };

    // A clan that is not player-managed shows nothing at all.
    const hiddenHost = fakeHost();
    await controller.mount(hiddenHost, { clanId: 501, clan: { id: 501, playerManaged: false },
        playerManaged: false, members: [] });
    assert.deepStrictEqual([hiddenHost.hidden, hiddenHost.innerHTML], [true, '']);

    const host = fakeHost();
    await controller.mount(host, context);
    assert.strictEqual(host.hidden, false);
    assert.match(host.innerHTML, /Auxiliary squads/);
    assert.match(host.innerHTML, /Alpha/);
    assert.match(host.innerHTML, /Beta/);
    assert.match(host.innerHTML, /data-badge="active"/);
    assert.match(host.innerHTML, /In party/);
    assert.match(host.innerHTML, /Dagger/);
    assert.match(host.innerHTML, /Lv 40/);
    assert.strictEqual(controller.isEditing(), false);

    // Edit Alpha: the beta bots are listed but disabled with their squad's name.
    fire(host, 'click', { '[data-clan-aux-edit]': { dataset: { clanAuxEdit: '1' } } });
    assert.strictEqual(controller.isEditing(), true);
    assert.match(host.innerHTML, /data-clan-aux-form-member="1" checked>/);
    assert.match(host.innerHTML, /data-clan-aux-form-member="3" disabled>/);
    assert.match(host.innerHTML, /In Beta/);
    fire(host, 'click', { '[data-clan-aux-cancel]': { dataset: {} } });
    assert.strictEqual(controller.isEditing(), false);

    // New: the typed name and the chosen bot live in the module state, so a
    // re-render while the form is open neither refetches nor loses them.
    fire(host, 'click', { '[data-clan-aux-new]': { dataset: {} } });
    fire(host, 'input', { '[data-clan-aux-form-name]': { value: 'Night Watch' } });
    fire(host, 'change', { '[data-clan-aux-form-member]': { dataset: { clanAuxFormMember: '5' }, checked: true } });
    assert.strictEqual(controller.state.form.name, 'Night Watch');
    assert.deepStrictEqual(controller.state.form.memberIds, [5]);
    const listReads = () => fixture.requests.filter((request) => request.method === 'GET' && request.url.endsWith('/squads')).length;
    const readsBefore = listReads();
    await controller.mount(host, context);
    assert.strictEqual(listReads(), readsBefore, 'a re-render while editing must not refetch the list');
    assert.strictEqual(controller.state.form.name, 'Night Watch');
    assert.deepStrictEqual(controller.state.form.memberIds, [5]);

    // Farm spot without a ground: the picker opens, nothing is saved.
    const patchCount = () => fixture.requests.filter((request) => request.method === 'PATCH').length;
    const patchesBefore = patchCount();
    fire(host, 'change', { '[data-clan-aux-form-directive]': { value: 'farm_spot' } });
    await flush();
    assert.strictEqual(controller.state.spots.length, 2);
    assert.strictEqual(fixture.requests.filter((request) => request.url === '/observer/api/clans/assignable-spots').length, 0,
        'the spot catalogue comes from app.js');
    fire(host, 'change', { '[data-clan-aux-form-member]': { dataset: { clanAuxFormMember: '3' }, checked: true } });
    fire(host, 'submit', { '[data-clan-aux-form]': {} });
    await flush();
    assert.strictEqual(fixture.requests.filter((request) => request.method === 'POST').length, 0,
        'a farm spot needs a ground before the write');
    assert.match(controller.state.form.message, /hunting spot/);
    fire(host, 'change', { '[data-clan-aux-form-spot]': { value: 'spot_a' } });
    assert.strictEqual(controller.state.form.spotId, 'spot_a');
    fire(host, 'click', { '[data-clan-aux-cancel]': { dataset: {} } });

    // A card directive of farm spot waits for a ground too; choosing one patches.
    fire(host, 'change', { '[data-clan-aux-card-directive]': { dataset: { clanAuxCardDirective: '1' }, value: 'farm_spot' } });
    await flush();
    assert.strictEqual(controller.state.spotDrafts[1].directive, 'farm_spot');
    assert.strictEqual(patchCount(), patchesBefore);
    assert.match(host.innerHTML, /Choose a spot to activate Farm spot/);
    fire(host, 'change', { '[data-clan-aux-card-spot]': { dataset: { clanAuxCardSpot: '1' }, value: 'spot_a' } });
    await flush();
    const spotPatch = fixture.requests.filter((request) => request.method === 'PATCH').at(-1);
    assert.deepStrictEqual(spotPatch.body, { expectedRevision: 1, patch: { directive: 'farm_spot', spotId: 'spot_a' } });
    assert.strictEqual(controller.state.spotDrafts[1], undefined);

    // A hot party pauses its squad instead of deleting it: the card keeps the
    // pending badge until the squad ends.
    fixture.setDeletePending(true);
    fire(host, 'click', { '[data-clan-aux-delete]': { dataset: { clanAuxDelete: '2' } } });
    await flush();
    assert.strictEqual(controller.state.pendingDeletes[2], true);
    assert.match(host.innerHTML, /Deleting after combat/);
    fixture.setDeletePending(false);
    fire(host, 'click', { '[data-clan-aux-delete]': { dataset: { clanAuxDelete: '2' } } });
    await flush();
    assert.strictEqual(controller.state.pendingDeletes[2], undefined);
    assert(!fixture.squads().some((squad) => squad.squadId === 2));

    // The preset buttons write through the endpoints the server resolves itself.
    fire(host, 'click', { '[data-clan-aux-import]': { dataset: {} } });
    await flush();
    assert(fixture.requests.some((request) => request.method === 'POST' && request.url.endsWith('/import-preset')));
    assert.match(host.innerHTML, /Imported 1 squad/);
    fire(host, 'click', { '[data-clan-aux-export]': { dataset: {} } });
    await flush();
    assert(fixture.requests.some((request) => request.method === 'POST' && request.url.endsWith('/export-preset')));
    assert.match(host.innerHTML, /Exported 2 squads \(4 bots\)/);

    // A create form posts the draft in the shape the service expects.
    fire(host, 'click', { '[data-clan-aux-new]': { dataset: {} } });
    fire(host, 'input', { '[data-clan-aux-form-name]': { value: 'Night Watch' } });
    fire(host, 'change', { '[data-clan-aux-form-member]': { dataset: { clanAuxFormMember: '3' }, checked: true } });
    fire(host, 'change', { '[data-clan-aux-form-member]': { dataset: { clanAuxFormMember: '5' }, checked: true } });
    fire(host, 'submit', { '[data-clan-aux-form]': {} });
    await flush();
    const createRequest = fixture.requests.filter((request) => request.method === 'POST' && request.url.endsWith('/squads')).at(-1);
    assert.deepStrictEqual(createRequest.body,
        { name: 'Night Watch', memberIds: [3, 5], directive: 'auto', spotId: null, status: 'enabled' });
    assert.strictEqual(controller.state.form, null);
    assert.strictEqual(controller.isEditing(), false);
    assert.match(host.innerHTML, /Night Watch created/);

    // Static helpers: an autonomous clan renders nothing, the draft validates,
    // and the spot picker groups the catalogue by level.
    assert.strictEqual(Auxiliaries.renderSection(controller.state, { playerManaged: false }, 'aux-1'), '');
    assert(Auxiliaries.renderSection(controller.state, { playerManaged: true }, 'aux-1').includes('Auxiliary squads'));
    assert.strictEqual(Auxiliaries.validateForm({ name: '', memberIds: [] }, controller.state).ok, false);
    assert.strictEqual(Auxiliaries.validateForm({ name: 'Ok', memberIds: [1, 2], directive: 'auto' }, controller.state).ok, true);
    const options = Auxiliaries.spotOptions({ spots: uiSpots, spotsLoading: false }, { selectedId: 'spot_a', averageLevel: 40 });
    assert.match(options, /Near level 40/);
    assert.match(options, /Field of Whispers/);
    assert.match(options, /<option value="spot_a" selected>/);
}

// --- Stage 4 fix: the Ground select reads names, never raw spot ids ----------

const appSource = fs.readFileSync(path.join(rootDir, 'src', 'WorldObserver', 'public', 'app.js'), 'utf8');

// The exact function app.js hands to the module as `loadSpots`, sliced out of
// the page source the same way the bot-control test reads it.
function appFunctionSource(name) {
    const declaration = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(appSource);
    assert(declaration, `app.js must declare ${name}`);
    const start = declaration.index;
    const next = /^(?:async )?function /m.exec(appSource.slice(start + declaration[0].length));
    const end = next ? start + declaration[0].length + next.index : appSource.length;
    return appSource.slice(start, end);
}

// The catalogue state of app.js, without the rest of the page: the helper needs
// `state`, the modal element, the auxiliary module and fetch only.
function appSpotsContext(fetchImpl) {
    const context = vm.createContext({
        state: { assignableSpots: null, assignableSpotsLoading: false, assignableSpotsError: null,
            assignableSpotsPromise: null },
        els: { clansModal: null },
        clanAuxiliaries: { isEditing: () => false },
        renderClanDetail() {},
        fetch: fetchImpl,
        console
    });
    vm.runInContext(appFunctionSource('loadAssignableSpots'), context);
    return context;
}

// A squad that already farms a ground the client catalogue does not list (its
// name comes from the route, its id is the raw one the bug rendered).
function farmSquad() {
    return { squadId: 5, clanId: 501, name: 'Delta', status: 'enabled', directive: 'farm_spot',
        spotId: '-13_20', spotName: 'Swamp of Screams', memberIds: [5], leaderId: 5, partyId: null,
        revision: 1, running: false, partyStatus: null,
        members: [{ characterId: 5, name: 'AuxE', level: 36, classId: 7 }] };
}

function farmContext(loadSpots) {
    return {
        clanId: 501,
        clan: { id: 501, playerManaged: true, averageLevel: 40 },
        playerManaged: true,
        members: uiMembers,
        loadSpots
    };
}

const spotsReads = (fixture) => fixture.requests
    .filter((request) => request.url === '/observer/api/clans/assignable-spots').length;

async function spotCatalogUiChecks() {
    // The option label is the one the individual bot controls print.
    assert.strictEqual(Auxiliaries.spotOptionLabel(uiSpots[0]), 'Lv 36–44 · Field of Whispers (Dion)');
    assert.strictEqual(Auxiliaries.spotName({ spots: null }, '-13_20', 'Swamp of Screams'), 'Swamp of Screams');
    assert.strictEqual(Auxiliaries.spotName({ spots: uiSpots }, 'spot_a'), 'Field of Whispers');

    // A catalogue still in flight: the card keeps the name the route sent and
    // never paints the raw id of the spot.
    const fixture = uiFixture();
    fixture.squads().push(farmSquad());
    let releaseSpots = null;
    const pendingSpots = new Promise((resolve) => { releaseSpots = resolve; });
    const controller = Auxiliaries.create({ fetch: fixture.fetchImpl });
    const host = fakeHost();
    await controller.mount(host, farmContext(() => pendingSpots));
    assert.match(host.innerHTML, /<option value="-13_20" selected>Swamp of Screams<\/option>/);
    assert(!host.innerHTML.includes('>-13_20<'), 'the raw spot id must never be the visible option label');
    assert.match(host.innerHTML, /Loading hunting spots…/);

    // The catalogue resolves: the mounted card re-renders at once with the
    // formatted labels and the whole catalogue grouped near the squad's level.
    releaseSpots(uiSpots);
    await flush();
    assert.strictEqual(controller.state.spots.length, 2, 'the mounted card must re-read the catalogue');
    assert.strictEqual(spotsReads(fixture), 0, 'a catalogue from app.js must not be fetched twice');
    assert.match(host.innerHTML, /<option value="-13_20" selected>Swamp of Screams<\/option>/);
    assert.match(host.innerHTML, /<option value="spot_a">Lv 36–44 · Field of Whispers \(Dion\)<\/option>/);
    assert.match(host.innerHTML, /<option value="spot_b">Lv 50–58 · Cruma Marshlands<\/option>/);
    assert.match(host.innerHTML, /<optgroup label="Near level 36">/);
    assert.match(host.innerHTML, /<optgroup label="All hunting spots">/);
    assert(!host.innerHTML.includes('<option value="-13_20" selected>-13_20</option>'));

    // The real app.js helper always resolves to the spots array, and a second
    // caller joins the read in flight instead of receiving null.
    let spotReads = 0;
    const appContext = appSpotsContext(async (url) => {
        spotReads += 1;
        assert.strictEqual(url, '/observer/api/clans/assignable-spots');
        await new Promise((resolve) => setImmediate(resolve));
        return { ok: true, status: 200, json: async () => ({ spots: uiSpots }) };
    });
    const [firstRead, secondRead] = await Promise.all([
        appContext.loadAssignableSpots(), appContext.loadAssignableSpots()]);
    assert.strictEqual(spotReads, 1, 'a caller must join the catalogue read in flight');
    assert.deepStrictEqual(firstRead, uiSpots);
    assert.strictEqual(secondRead, firstRead);

    const contractFixture = uiFixture();
    contractFixture.squads().push(farmSquad());
    const contractController = Auxiliaries.create({ fetch: contractFixture.fetchImpl });
    const contractHost = fakeHost();
    await contractController.mount(contractHost, farmContext(appContext.loadAssignableSpots));
    await flush();
    assert.match(contractHost.innerHTML, /<option value="spot_a">Lv 36–44 · Field of Whispers \(Dion\)<\/option>/);
    assert.match(contractHost.innerHTML, /<optgroup label="Near level 36">/);
    assert.match(contractHost.innerHTML, /<optgroup label="All hunting spots">/);
    assert(!contractHost.innerHTML.includes('>-13_20<'));
    assert.strictEqual(spotsReads(contractFixture), 0,
        'the spots from app.js must not be re-fetched by the module');

    // A loadSpots that answers null (the in-flight contract of an older app.js)
    // or an empty catalogue falls back to the endpoint itself.
    for (const loadSpots of [async () => null, async () => []]) {
        const fallbackFixture = uiFixture();
        fallbackFixture.squads().push(farmSquad());
        const fallbackController = Auxiliaries.create({ fetch: fallbackFixture.fetchImpl });
        const fallbackHost = fakeHost();
        await fallbackController.mount(fallbackHost, farmContext(loadSpots));
        await flush();
        assert.strictEqual(spotsReads(fallbackFixture), 1,
            'an unusable catalogue must be re-read from the endpoint');
        assert.strictEqual(fallbackController.state.spots.length, 2);
        assert.match(fallbackHost.innerHTML, /<option value="spot_a">Lv 36–44 · Field of Whispers \(Dion\)<\/option>/);
        assert(!fallbackHost.innerHTML.includes('>-13_20<'));
    }

    // The re-render that follows the catalogue keeps the caret in the filter of
    // the card the player is typing in.
    const focusFixture = uiFixture();
    focusFixture.squads().push(farmSquad());
    const focusController = Auxiliaries.create({ fetch: focusFixture.fetchImpl });
    const filterInput = { getAttribute: (name) => (name === 'data-clan-aux-card-filter' ? '5' : null),
        selectionStart: 3, selectionEnd: 3, focus() { this.focused = true; },
        setSelectionRange(start, end) { this.selection = [start, end]; } };
    let restoredInput = null;
    const focusHost = {
        ...fakeHost(),
        contains: (node) => node === filterInput,
        querySelector: (selector) => {
            if (!/data-clan-aux-card-filter/.test(selector)) return null;
            if (!restoredInput) {
                restoredInput = { focused: false, selection: null,
                    focus() { this.focused = true; },
                    setSelectionRange(start, end) { this.selection = [start, end]; } };
            }
            return restoredInput;
        }
    };
    const previousDocument = globalThis.document;
    globalThis.document = { activeElement: filterInput };
    try {
        await focusController.mount(focusHost, farmContext(async () => uiSpots));
        await flush();
        focusController.render();
    } finally {
        globalThis.document = previousDocument;
    }
    assert.strictEqual(restoredInput?.focused, true, 'the catalogue render must restore the focused filter');
    assert.deepStrictEqual(restoredInput.selection, [3, 3]);
}

async function main() {
    seedDatabase();
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();
    const synced = await Database.syncPlayerManagedClan(ids.clan);
    assert.strictEqual(synced.ok, true, `sync failed: ${JSON.stringify(synced)}`);
    assert.strictEqual(synced.mode, 'player_managed');
    // A ground is only assignable when the catalogue lists it, and the catalogue
    // is built from the live world this test does not boot.
    const originalProfiles = SpotProfiles.cache;
    SpotProfiles.cache = testGrounds;
    try {
        await apiChecks();
        await uiChecks();
        await spotCatalogUiChecks();
        console.log('Observer clan auxiliary squads checks passed');
    } finally {
        SpotProfiles.cache = originalProfiles;
        await Database.close();
        fs.rmSync(isolated.directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
