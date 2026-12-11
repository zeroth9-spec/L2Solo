const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const fixture = require('./helpers/isolatedSocialDatabase')('player-autopilot-companions');
require('../src/Global');
const Database = invoke('Database');
const Data = invoke('GameServer/DataCache');
const World = invoke('GameServer/World/World');
const Pilot = invoke('GameServer/PlayerAutopilot/Runtime');
const Observer = invoke('WorldObserver/WorldObserverServer');
const Persona = invoke('GameServer/PlayerAutopilot/Companion/AutopilotAltPersonaService');
const Bridge = invoke('GameServer/PlayerAutopilot/Companion/AutopilotCompanionBridge');
const Repository = require('../src/GameServer/PlayerAutopilot/Companion/AutopilotAltProfileRepository');
const Types = require('../src/GameServer/Bot/AI/BotPersonaTypes');
const BotPersona = invoke('GameServer/Bot/AI/BotPersona');
const BotManager = invoke('GameServer/Bot/BotManager');
const BotAI = invoke('GameServer/Bot/BotAI');
const Overlay = invoke('GameServer/Bot/AI/HotBotPolicyOverlay');
const Party = invoke('GameServer/Bot/AI/PartyCompanionService');
const ClanPolicy = invoke('GameServer/Clan/ClanBotControlPolicy');
const ClanControl = invoke('GameServer/Clan/ClanBotControlService');

const PROFILE_KEYS = ['archetype', 'combatStance', 'buffMode', 'supportOnly', 'spoilFirst'];
const NEUTRAL = { combatStance: null, buffMode: 'auto', supportOnly: false, spoilFirst: false };

async function expectReject(promise, statusCode, label) {
    await assert.rejects(promise, (error) => {
        assert.equal(error.statusCode, statusCode, `${label}: ${error.message}`);
        return true;
    });
}

async function checkProfiles() {
    // 1. The archetype list is the native BotPersonaTypes vocabulary.
    const archetypes = Persona.archetypes();
    assert.deepEqual(archetypes.map(row => row.id), Types.TYPE_IDS);
    assert.equal(archetypes.length, 11);
    for (const row of archetypes) {
        assert.equal(row.drive, Types.TYPES[row.id].drive);
        assert(BotPersona.PRIMARY_DRIVES.includes(row.drive));
        assert.match(row.label, /^[A-Z]/);
    }
    assert.deepEqual(archetypes.find(row => row.id === 'clan_loyalist').label, 'Clan loyalist');

    // 2. Stances and buff modes are the clan control vocabulary, not a copy of it.
    assert.deepEqual(Persona.stances(), ['auto', ...ClanPolicy.COMBAT_STANCES]);
    assert.deepEqual(Persona.buffModes(), ClanPolicy.BUFF_MODES);
    assert.deepEqual([...Persona.PROFILE_KEYS], PROFILE_KEYS);

    // 3. A character without a profile keeps the neutral defaults.
    assert.deepEqual(await Persona.profileOf(1), { characterId: 1, archetype: '', combatStance: 'auto',
        buffMode: 'auto', supportOnly: false, spoilFirst: false, persona: null });

    // 4. Only native values are accepted: no lossy cautious/full/essential aliases.
    for (const patch of [{ archetype: 'warlord' }, { archetype: 7 }, { combatStance: 'cautious' },
        { combatStance: 'full' }, { combatStance: 'balanced ' }, { buffMode: 'full' },
        { buffMode: 'essential' }, { supportOnly: 'yes' }, { spoilFirst: 1 },
        { combatStance: 'auto', unknown: true }, {}, [], null]) {
        await expectReject(Persona.saveProfile(1, patch), 400, 'invalid profile ' + JSON.stringify(patch));
    }
    // A generated bot, a bot account and a missing character are not alts.
    for (const id of [4, 5, 999]) {
        await expectReject(Persona.saveProfile(id, { archetype: 'brawler' }), 404, 'target ' + id);
    }

    // 5. An explicit archetype is applied as given and stored as the persona.
    const saved = await Persona.saveProfile(1, { archetype: 'brawler', combatStance: 'aggressive',
        buffMode: 'physical', supportOnly: true, spoilFirst: true });
    assert.equal(saved.archetype, 'brawler');
    assert.equal(saved.combatStance, 'aggressive');
    assert.equal(saved.buffMode, 'physical');
    assert.equal(saved.supportOnly, true);
    assert.equal(saved.spoilFirst, true);
    assert.equal(saved.persona.archetype, 'brawler');
    assert.equal(saved.persona.primaryDrive, 'progression');
    assert.equal(saved.persona.label, 'Brawler');
    assert.match(saved.persona.textCard, /^brawler focused on character progression/);
    assert.deepEqual(Object.keys(saved.persona.traits).sort(), [...Types.TRAITS].sort());
    assert.deepEqual(await Persona.profileOf(1), saved, 'the profile round trips through the database');
    assert.equal((await Repository.readAll()).get(1).archetype, 'brawler');

    // 6. The stored persona is the row the bot dialogue and social memory read.
    const loaded = await BotPersona.load(1);
    assert.equal(loaded.archetype, 'brawler');
    assert.deepEqual(loaded.traits, saved.persona.traits);
    assert.equal(loaded.textCard, saved.persona.textCard);

    // 7. A stance-only patch keeps the persona; a new archetype rewrites the
    //    same bot_personas row (a DO NOTHING insert would have kept brawler).
    const stanceOnly = await Persona.saveProfile(1, { combatStance: 'ranged' });
    assert.deepEqual(stanceOnly.persona.traits, saved.persona.traits);
    assert.equal(stanceOnly.persona.archetype, 'brawler');
    const rewritten = await Persona.saveProfile(1, { archetype: 'clan_loyalist' });
    assert.equal(rewritten.persona.archetype, 'clan_loyalist');
    assert.equal(rewritten.persona.primaryDrive, 'social');
    assert.notDeepEqual(rewritten.persona.traits, saved.persona.traits);
    assert.equal(BotPersona.snapshot(1), null, 'the boot cache must not serve the replaced archetype');
    const reloaded = await BotPersona.load(1);
    assert.equal(reloaded.archetype, 'clan_loyalist');
    assert.notEqual(reloaded.textCard, saved.persona.textCard);
    const [counted] = await Database.execute(['SELECT COUNT(*) AS total FROM bot_personas WHERE characterId = 1', []]);
    assert.equal(counted.total, 1);

    // 8. An empty archetype falls back to the class-based automatic choice.
    const automatic = await Persona.saveProfile(1, { archetype: '' });
    assert.equal(automatic.archetype, '');
    assert(Types.candidates(0).includes(automatic.persona.archetype), automatic.persona.archetype);
    assert.equal((await Repository.persona(1)).archetype, automatic.persona.archetype);

    // 9. The profile policy uses the native overlay shape; the overlay reads it
    //    for an alt and keeps the clan defaults for every other bot.
    assert.deepEqual(Persona.combatPolicyOf(Persona.DEFAULTS), NEUTRAL);
    assert.deepEqual(Persona.combatPolicyOf({ combatStance: 'defensive', buffMode: 'minimal',
        supportOnly: true, spoilFirst: false }),
    { combatStance: 'defensive', buffMode: 'minimal', supportOnly: true, spoilFirst: false });
    assert.deepEqual(Overlay.combatPolicy({ playerAutopilot: true,
        autopilotCombatPolicy: { combatStance: 'defensive', buffMode: 'minimal', supportOnly: true,
            spoilFirst: false } }),
    { skillPriorities: {}, party: false, stance: 'defensive', buffMode: 'minimal', supportOnly: true,
        spoilFirst: false });
    const plain = Overlay.combatPolicy({});
    assert.equal(plain.stance, 'balanced');
    assert.deepEqual([plain.buffMode, plain.supportOnly, plain.spoilFirst], ['auto', false, false]);

    // The profile left behind drives the live alt in the next check.
    await Persona.saveProfile(1, { archetype: 'brawler', combatStance: 'aggressive',
        buffMode: 'physical', supportOnly: true, spoilFirst: true });
    assert.equal((await Persona.profileOf(2)).persona, null, 'no profile, no persona before the first start');
}

async function checkProfileRoute(origin) {
    async function post(op, body) {
        const response = await fetch(origin + '/observer/api/autopilot/' + op, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        return { status: response.status, data: await response.json() };
    }
    const saved = await post('profile', { characterId: 3, profile: { combatStance: 'defensive',
        buffMode: 'minimal', supportOnly: true } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const row = saved.data.characters.find(entry => entry.id === 3);
    assert.deepEqual([row.profile.combatStance, row.profile.buffMode, row.profile.supportOnly],
        ['defensive', 'minimal', true]);
    assert.equal(saved.data.archetypes.length, 11);

    // A flat patch without the wrapper object works too.
    const flat = await post('profile', { characterId: 3, archetype: 'party_regular' });
    assert.equal(flat.status, 200);
    assert.equal(flat.data.characters.find(entry => entry.id === 3).profile.persona.archetype, 'party_regular');

    for (const body of [{ characterId: 3, profile: { combatStance: 'cautious' } },
        { characterId: 3, profile: { buffMode: 'full' } },
        { characterId: 3, profile: {} },
        { characterId: 3, profile: { supportOnly: 'yes' } }]) {
        assert.equal((await post('profile', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post('profile', { characterId: 5, profile: { archetype: 'brawler' } })).status, 404);
    assert.equal((await post('stop', { characterId: 999 })).status, 404);
}

async function checkRunningAlts() {
    // A companion does not farm, so it keeps the party loot rules.
    await expectReject(Pilot.start('Pilot', 1, { kind: 'companion', lootPolicy: 'unload' }), 400, 'companion loot');

    // Two alts of one account run at the same time.
    await Pilot.start('Pilot', 1, { kind: 'companion' });
    await Pilot.start('Pilot', 2, { kind: 'companion' });
    assert.equal(World.user.sessions.length, 2, 'two alts of one account share the world');
    const first = World.user.sessions.find(session => session.actor.fetchId() === 1);
    const second = World.user.sessions.find(session => session.actor.fetchId() === 2);
    assert.deepEqual([first.accountId, second.accountId], ['Pilot', 'Pilot']);
    assert.deepEqual([first.playerAutopilot, second.playerAutopilot], [true, true]);

    const active = await Pilot.overview();
    assert.equal(active.archetypes.length, 11);
    assert.deepEqual(active.characters.filter(row => row.active).map(row => row.id), [1, 2]);
    const row1 = active.characters.find(row => row.id === 1);
    const row2 = active.characters.find(row => row.id === 2);
    assert.equal(row1.otherActive, true);
    assert.equal(row2.otherActive, true);
    assert.equal(active.characters.find(row => row.id === 3).otherActive, false);
    assert.deepEqual([row1.goal.kind, row1.goal.lootPolicy], ['companion', 'keep']);
    assert.equal(row1.profile.archetype, 'brawler');
    assert.equal(row1.profile.persona.archetype, 'brawler');
    assert.equal(row2.profile, null);

    // The stored profile reaches the live session; a character without one gets
    // a class-based persona on its first start.
    assert.deepEqual(first.autopilotCombatPolicy,
        { combatStance: 'aggressive', buffMode: 'physical', supportOnly: true, spoilFirst: true });
    assert.equal(first.persona.archetype, 'brawler');
    assert.deepEqual(second.autopilotCombatPolicy, NEUTRAL);
    assert(Types.candidates(0).includes(second.persona.archetype), second.persona.archetype);
    assert.deepEqual([Overlay.combatPolicy(first).stance, Overlay.combatPolicy(first).buffMode],
        ['aggressive', 'physical']);

    // A saved profile reaches the running alt with no restart.
    await Persona.saveProfile(1, { combatStance: 'defensive', buffMode: 'minimal', supportOnly: false });
    assert.deepEqual(first.autopilotCombatPolicy,
        { combatStance: 'defensive', buffMode: 'minimal', supportOnly: false, spoilFirst: true });
    await Persona.saveProfile(1, { archetype: 'lone_wolf' });
    assert.equal(first.persona.archetype, 'lone_wolf');
    assert.equal((await Persona.profileOf(1)).persona.archetype, 'lone_wolf');

    // A waiting companion keeps its place: no hunt, no BotAI tick, no spending.
    await delay(1200);
    const waiting = (await Pilot.overview()).characters.find(row => row.id === 1);
    assert.equal(waiting.activity, 'Ready for party invite');
    assert.equal(waiting.active, true);
    assert.equal(first.aiActive, undefined);
    assert.equal(Bridge.runOf(1).target, null);

    // Isolation: an alt is not a generated bot and not a clan control target.
    const life = await Database.execute(['SELECT characterId FROM bot_life_state WHERE characterId IN (1, 2)', []]);
    assert.deepEqual(life, []);
    const control = await ClanControl.updateControl({ clanId: 1, characterId: 1,
        patch: { combatStance: 'aggressive' } });
    assert.deepEqual(control, { ok: false, code: 'target_not_bot' });
    assert.deepEqual(ClanPolicy.effectiveCombatPolicy(first), NEUTRAL);
}

async function checkDeadCompanion() {
    const first = World.user.sessions.find(session => session.actor.fetchId() === 1);
    const second = World.user.sessions.find(session => session.actor.fetchId() === 2);
    const leader = { actor: second.actor, name: 'Leader', dataSendToMe() {} };
    const run = Bridge.runOf(1);
    // The run timer must see a dead alt: isDead()/fetchHp() are the only probes.
    const nativeDead = first.actor.isDead;
    const nativeHp = first.actor.fetchHp;
    first.actor.isDead = () => true;
    first.actor.fetchHp = () => 0;
    const nativeTick = BotAI.tick;
    BotAI.tick = () => {};
    try {
        // A dead companion which waits outside a group is handed to the solo
        // death path, so the pilot restarts it in town and the goal keeps
        // waiting for an invite there instead of idling dead forever.
        assert.deepEqual(Bridge.tick(run), { handled: false });
        assert.equal(run.activity, 'Ready for party invite', 'the bridge must not park a dead alt');

        // A dead member of the player's party belongs to the party revival
        // service: the 12 second town restart would cancel the resurrection
        // and would also reset session.plan.
        first.partyCompanion = true;
        first.followPlayerSession = leader;
        assert.deepEqual(Bridge.tick(run), { handled: true });
        assert.equal(run.groupMode, 'party');
        assert.equal(run.activity, 'Following Farmer2');
    } finally {
        first.actor.isDead = nativeDead;
        first.actor.fetchHp = nativeHp;
        BotAI.tick = nativeTick;
        first.partyCompanion = false;
        first.followPlayerSession = null;
    }
    // Back alive and ungrouped, the alt resumes the companion stance.
    assert.deepEqual(Bridge.tick(run), { handled: true });
    assert.equal(run.groupMode, '');
    assert.equal(run.activity, 'Ready for party invite');
    assert.equal(first.aiActive, false, 'leaving the group stops the bot AI');
}

async function checkGroupedAlts() {
    const first = World.user.sessions.find(session => session.actor.fetchId() === 1);
    const second = World.user.sessions.find(session => session.actor.fetchId() === 2);
    const leader = { actor: second.actor, name: 'Leader', dataSendToMe() {} };

    // The party service, the bot lookups and the siege roster now see the alt.
    first.partyCompanion = true;
    first.followPlayerSession = leader;
    assert.deepEqual(Party.membersForLeader(leader).map(session => session.actor.fetchId()), [1]);
    assert.equal(BotManager.findSessionByName('Farmer1'), first);
    assert.equal(BotManager.findSessionById(1), first);
    assert.equal(BotManager.findSessionByName('farmer2'), second);
    assert.equal(BotManager.findSessionById(404), undefined, 'an unknown id is not found, like the native manager');

    const run = Bridge.runOf(1);
    run.trip = { marker: true };
    run.target = { marker: true };
    run.marketVisit = { marker: true };
    const nativeTick = BotAI.tick;
    let ticks = 0;
    BotAI.tick = () => { ticks += 1; };
    try {
        // A grouped alt is driven by the native BotAI tick and drops its solo state.
        await delay(1400);
        assert(ticks >= 1, 'a grouped alt must be driven by BotAI');
        assert.equal(first.aiActive, true);
        assert.equal(run.trip, null);
        assert.equal(run.target, null);
        assert.equal(run.marketVisit, null);
        assert.equal((await Pilot.overview()).characters.find(row => row.id === 1).activity,
            'Following Farmer2');

        // A clan command party is the second grouped mode.
        first.partyCompanion = false;
        first.followPlayerSession = null;
        first.clanCommandParty = { active: true, number: 1, members: new Set([first]), owner: leader,
            commander: { actor: leader.actor, commandParties: new Map() }, commanderActor: leader.actor };
        await delay(1400);
        assert.equal(first.aiActive, true);
        assert.equal((await Pilot.overview()).characters.find(row => row.id === 1).activity,
            'Following clan orders');

        // Leaving every group stops BotAI and resumes the companion stance.
        delete first.clanCommandParty;
        await delay(1400);
        assert.equal(first.aiActive, false, 'an ungrouped alt runs no BotAI');
        assert.equal((await Pilot.overview()).characters.find(row => row.id === 1).activity,
            'Ready for party invite');
    } finally {
        BotAI.tick = nativeTick;
    }

    // Stopping the run releases the party and the clan command party.
    first.partyCompanion = true;
    first.followPlayerSession = leader;
    first.clanCommandParty = { active: true, number: 1, members: new Set([first]), owner: leader,
        commander: { actor: leader.actor, commandParties: new Map([[1, {}]]) }, commanderActor: leader.actor };
    await Pilot.stop('Pilot', 1);
    assert.equal(World.user.sessions.length, 1, 'only the other alt stayed in the world');
    assert.equal(Bridge.sessionById(1), null);
    assert.equal(BotManager.findSessionById(1), undefined);
    assert.deepEqual(Party.membersForLeader(leader), []);
    assert.equal(first.partyCompanion, false);
    assert.equal(first.followPlayerSession, null);
    assert.equal(first.clanCommandParty, undefined);
    assert.equal(first.aiActive, false);
    const released = (await Pilot.overview()).characters.find(row => row.id === 1);
    assert.deepEqual([released.active, released.activity], [false, 'Stopped']);
    assert.equal((await Pilot.overview()).characters.find(row => row.id === 2).active, true);
}

async function checkSignInClosesAll() {
    // A real player sign-in closes every alt of the account at once.
    await Pilot.start('Pilot', 1, { kind: 'companion' });
    assert.equal(World.user.sessions.length, 2);
    const login = { socket: new EventEmitter(), key1: 31, key2: 42 };
    const closing = Pilot.onAuthenticated('Pilot', login);
    assert(closing instanceof Promise, 'a sign-in must wait for every alt to leave');
    await closing;
    assert.equal(World.user.sessions.length, 0, 'a sign-in closes both alts');
    const signedIn = await Pilot.overview();
    assert.deepEqual(signedIn.characters.filter(row => row.active).map(row => row.id), []);
    assert.deepEqual([signedIn.characters.find(row => row.id === 1).activity,
        signedIn.characters.find(row => row.id === 2).activity], ['Player signed in', 'Player signed in']);

    // The account is held while the login socket lives; release it, then check
    // that a game login which races the auth step still closes both alts.
    login.socket.emit('close');
    await Pilot.start('Pilot', 1, { kind: 'companion' });
    await Pilot.start('Pilot', 2, { kind: 'companion' });
    const gate = { socket: new EventEmitter(), key1: 7, key2: 8 };
    const authClosing = Pilot.onAuthenticated('Pilot', gate);
    const accounts = [];
    const result = await Pilot.enterGame({ username: 'PiLoT', key1: 7, key2: 8 }, (account) => {
        accounts.push(account);
        return 'entered';
    });
    await authClosing;
    assert.equal(result, 'entered');
    assert.deepEqual(accounts, ['Pilot']);
    assert.equal(World.user.sessions.length, 0);
    assert.deepEqual((await Pilot.overview()).characters.filter(row => row.active).map(row => row.id), []);

    // A game login with no password verification at all is refused.
    await Pilot.start('Pilot', 2, { kind: 'companion' });
    await assert.rejects(async () => Pilot.enterGame({ username: 'Pilot', key1: 1, key2: 2 }, () => 'no'),
        { statusCode: 403 });
    assert.equal(World.user.sessions.length, 1);
    await Pilot.stop('Pilot', 2);
    assert.equal(World.user.sessions.length, 0);
    assert.equal((await Pilot.overview()).characters.find(row => row.id === 2).activity, 'Stopped');
}

async function main() {
    fixture.assertConfigured(options.default);
    Data.init({ validate: false });
    Database.init();
    World.user = { sessions: [], revision: 0 };
    World.npc = { spawns: [], grid: {}, nextId: 1000000 };
    World.items = { spawns: [], nextId: 5000000 };
    await Database.createAccount('Pilot', 'fixture');
    await Database.createAccount('Other', 'fixture');
    await Database.createAccount('BOT_hidden', 'fixture');
    for (const [id, account] of [[1, 'Pilot'], [2, 'Pilot'], [3, 'Other'], [4, 'BOT_hidden'], [5, 'Other']]) {
        await Database.execute([`INSERT INTO characters(id, username, name, classId, race, maxHp, hp, maxMp, mp,
            sex, face, hair, hairColor, locX, locY, locZ) VALUES(?,?,?,0,0,100,100,50,50,0,0,0,0,10000,10000,-2000)`,
            [id, account, 'Farmer' + id]]);
    }
    // A generated bot (life state) and a player-managed clan give the isolation
    // checks a real target which must stay out of the alt profile.
    await Database.execute(["INSERT INTO bot_life_state(characterId, accountName) VALUES (5, 'Other')", []]);
    await Database.execute(["INSERT INTO clans(id, name, level, leaderId) VALUES (1, 'CompanionVanguard', 3, 1)", []]);
    await Database.execute([`INSERT INTO clan_simulation_clans(clanId, version, mode, createdAt, updatedAt, stateJson)
        VALUES (1, 1, 'player_managed', 1000, 1000, '{}')`, []]);
    await Database.execute(['UPDATE characters SET clanId = 1 WHERE id = 1', []]);
    const server = http.createServer(Observer.route);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    try {
        await checkProfiles();
        await checkProfileRoute(origin);
        await checkRunningAlts();
        await checkDeadCompanion();
        await checkGroupedAlts();
        await checkSignInClosesAll();
        console.log('Autopilot alt companions, multi-alt accounts, party and clan modes passed');
    } finally {
        await Pilot.shutdown();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await Database.close();
    }
}

main().then(() => {
    fs.rmSync(fixture.directory, { recursive: true, force: true });
    process.exit(0);
}, err => { console.error(err); process.exit(1); });
