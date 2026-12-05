'use strict';
// Stage 4 auxiliary squads (backend): the registry, the control injection, the
// forming of a squad's party, its release paths, the preset import/export, and
// the cold party step that holds a squad's roster whole.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rootDir = path.resolve(__dirname, '..');
const isolated = require('./helpers/isolatedSocialDatabase')('clan-auxiliary-squads', rootDir);
require('./helpers/databaseIsolation');
const { DatabaseSync } = require('node:sqlite');

require('../src/Global');

isolated.assertConfigured(options.default);
const DataCache = invoke('GameServer/DataCache');
DataCache.init();

const Database = invoke('Database');
const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BackgroundPartyState = invoke('GameServer/Bot/Population/BackgroundPartyState');
const ClanService = invoke('GameServer/Clan/ClanService');
const SquadPolicy = invoke('GameServer/Clan/Auxiliary/ClanSquadPolicy');
const SquadService = invoke('GameServer/Clan/Auxiliary/ClanSquadService');
const Situations = invoke('GameServer/Bot/Situations');
const SpotEconomics = invoke('GameServer/Bot/Economy/SpotEconomics');
const { ColdSimulationKernel } = require('../src/GameServer/Bot/Population/ColdSimulationKernel');

const databasePath = isolated.world;

function removeDatabaseFiles() {
    [databasePath, `${databasePath}-wal`, `${databasePath}-shm`].forEach((file) => fs.rmSync(file, { force: true }));
}

function seedDatabase(ids) {
    removeDatabaseFiles();
    const seed = new DatabaseSync(databasePath);
    seed.exec(fs.readFileSync(path.join(rootDir, 'database', 'sql', 'sqlite.sql'), 'utf8'));
    const insertAccount = seed.prepare('INSERT INTO accounts(username, password) VALUES (?, ?)');
    for (const account of ['squad_leader', 'bot_pop_squad_a', 'bot_pop_squad_b', 'bot_pop_squad_c', 'bot_pop_squad_d']) {
        insertAccount.run(account, 'test-only');
    }
    const exp40 = Number(DataCache.experience[39]);
    const insertCharacter = seed.prepare(`INSERT INTO characters(
        id, username, name, classId, race, level, exp, sp, maxHp, maxMp,
        sex, face, hair, hairColor, locX, locY, locZ, clanId, clanPrivileges
    ) VALUES (?, ?, ?, ?, 0, ?, ?, 0, 1200, 600, 0, 0, 0, 0, 83400, 148600, -3400, ?, ?)`);
    insertCharacter.run(ids.leader, 'squad_leader', 'SquadLeader', 4, 60, Number(DataCache.experience[59]), ids.clan, 2047);
    insertCharacter.run(ids.a, 'bot_pop_squad_a', 'SquadA', 7, 40, exp40, ids.clan, 0);
    insertCharacter.run(ids.b, 'bot_pop_squad_b', 'SquadB', 7, 40, exp40, ids.clan, 0);
    insertCharacter.run(ids.c, 'bot_pop_squad_c', 'SquadC', 7, 40, exp40, ids.clan, 0);
    insertCharacter.run(ids.d, 'bot_pop_squad_d', 'SquadD', 7, 40, exp40, ids.clan, 0);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.clan, 'AuxSquadClan', ids.leader);
    const insertLife = seed.prepare(`INSERT INTO bot_life_state(
        characterId, accountName, characterName, level, exp, sp, activity, phase,
        hp, maxHp, mp, maxMp, inventorySummary, statsJson, simulationRevision, updatedAt
    ) VALUES (?, ?, ?, ?, ?, 0, 'hunting', 'cold', 1200, 1200, 600, 600, '{}', ?, 1, 1000)`);
    const bot = (id, account, name, control) => insertLife.run(id, account, name, 40, exp40, JSON.stringify({
        generatedCold: true, classId: 7, role: 'dagger', clanId: ids.clan, ...(control ? { clanControl: control } : {})
    }));
    // A stands by in a town (what joining a squad ends), the others are free.
    bot(ids.a, 'bot_pop_squad_a', 'SquadA', { directive: 'standby_town', standbyTown: 'Giran' });
    bot(ids.b, 'bot_pop_squad_b', 'SquadB');
    bot(ids.c, 'bot_pop_squad_c', 'SquadC');
    bot(ids.d, 'bot_pop_squad_d', 'SquadD');
    seed.close();
}

function policyChecks() {
    const now = 100000;
    // Ids and party recognition
    assert.strictEqual(SquadPolicy.partyIdOf(7, 3), 'aux_7_3');
    assert.strictEqual(SquadPolicy.squadIdOfPartyId('aux_7_3'), 7);
    assert.strictEqual(SquadPolicy.squadIdOfPartyId('war_x'), null);
    assert.strictEqual(SquadPolicy.isSquadParty({ partyId: 'aux_7_0', stats: {} }), true);
    assert.strictEqual(SquadPolicy.isSquadParty({ partyId: 'p1', stats: { auxiliarySquad: { squadId: 2 } } }), true);
    assert.strictEqual(SquadPolicy.isSquadParty({ partyId: 'p1', stats: {} }), false);
    assert.strictEqual(SquadPolicy.squadOf({ partyId: 'aux_7_3', stats: {} }).generation, 3);
    // A squad holds its members: leave reads suppressed, bag trips kept
    const squad = { partyId: 'aux_7_0', spotId: 'spot_a', stats: { auxiliarySquad: { version: 1, squadId: 7,
        clanId: 1, name: 'Alpha', directive: 'farm_spot', generation: 0 } } };
    assert.strictEqual(SquadPolicy.keepsMembers(squad), true);
    assert.strictEqual(SquadPolicy.duty(squad), true);
    assert.strictEqual(SquadPolicy.heldSpotId(squad), 'spot_a');
    assert.strictEqual(SquadPolicy.heldSpotId({ ...squad, stats: { auxiliarySquad: { ...squad.stats.auxiliarySquad,
        directive: 'auto' } } }), null);
    assert.strictEqual(SquadPolicy.keepsMembers({ partyId: 'p1', stats: {} }), false);
    assert.strictEqual(SquadPolicy.routeStats(squad).auxiliarySquad.directive, 'farm_spot');
    assert.strictEqual(SquadPolicy.routeStats({ partyId: 'p1', stats: {} }), null);
    const placed = SquadPolicy.withHeldSpot(squad, [{ characterId: 1, spotId: 'other' },
        { characterId: 2, spotId: 'spot_a' }]);
    assert.deepStrictEqual(placed.map(state => state.spotId), ['spot_a', 'spot_a']);
    assert.deepStrictEqual(SquadPolicy.withHeldSpot({ partyId: 'p1', spotId: 'x', stats: {} }, [{ spotId: 'y' }]),
        [{ spotId: 'y' }]);
    // Create/patch validation
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 0, name: 'x', memberIds: [1, 2] }).code, 'invalid_clan');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: '', memberIds: [1, 2] }).code, 'invalid_name');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: 'x', memberIds: [1] }).code, 'squad_too_small');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: 'x',
        memberIds: Array.from({ length: 10 }, (_, i) => i + 1) }).code, 'squad_too_large');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: 'x', memberIds: [1, 2, 2] }).code, 'invalid_members');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: 'x', memberIds: [1, 2],
        directive: 'standby_town' }).code, 'invalid_directive');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: 'x', memberIds: [1, 2],
        directive: 'farm_spot' }).code, 'assigned_spot_required');
    assert.strictEqual(SquadPolicy.validateCreate({ clanId: 1, name: 'x', memberIds: [1, 2],
        directive: 'farm_spot', spotId: 'raid:12001' }).code, 'invalid_assigned_spot');
    const accepted = SquadPolicy.validateCreate({ clanId: 1, name: 'Alpha', memberIds: [1, 2],
        directive: 'farm_spot', spotId: 'spot_a' });
    assert.strictEqual(accepted.ok, true);
    assert.strictEqual(accepted.squad.directive, 'farm_spot');
    const current = { name: 'Alpha', memberIds: [1, 2, 3], directive: 'auto', spotId: null, status: 'enabled' };
    assert.strictEqual(SquadPolicy.validatePatch({ memberIds: [1] }, current).code, 'squad_too_small');
    assert.strictEqual(SquadPolicy.validatePatch({ directive: 'standby_town' }, current).code, 'invalid_directive');
    assert.strictEqual(SquadPolicy.validatePatch({ directive: 'farm_spot' }, current).code, 'assigned_spot_required');
    assert.strictEqual(SquadPolicy.validatePatch({ status: 'disbanded' }, current).code, 'invalid_status');
    assert.deepStrictEqual(SquadPolicy.validatePatch({ directive: 'earn_adena' }, current).keys, ['directive']);
}

function eligibilityChecks(now) {
    const botState = (stats = {}, extra = {}) => ({ characterId: 5, accountName: 'bot_pop_squad_b', phase: 'cold',
        activity: 'hunting', vitals: { hp: 900 }, stats, ...extra });
    assert.strictEqual(SquadPolicy.eligibility(botState(), { now }), null);
    assert.strictEqual(SquadPolicy.eligibility({ ...botState(), accountName: 'player' }, { now }), 'not_bot');
    assert.strictEqual(SquadPolicy.eligibility(botState({ siegeSupplyPreparation: { id: 's1', expiresAt: now + 60000 } }),
        { now }), 'siege_supply');
    assert.strictEqual(SquadPolicy.eligibility(botState({ playerPartyTakeover: true }), { now }), 'player_party');
    assert.strictEqual(SquadPolicy.eligibility(botState({ constPartySession: { active: true } }), { now }), 'player_party');
    assert.strictEqual(SquadPolicy.eligibility(botState({ clanPartyObjective: { clanGoalKey: 'g' } }), { now }), 'clan_task');
    assert.strictEqual(SquadPolicy.eligibility(botState({ tradeMeeting: { id: 1 } }), { now }), 'busy');
    assert.strictEqual(SquadPolicy.eligibility(botState({ partyMarketReturn: { partyId: 'p' } }), { now }), 'market_trip');
    assert.strictEqual(SquadPolicy.eligibility(botState({ travel: { until: now + 1000 } }), { now }), 'traveling');
    assert.strictEqual(SquadPolicy.eligibility({ ...botState(), activity: 'dead', vitals: { hp: 0 } }, { now }), 'dead');
    assert.strictEqual(SquadPolicy.eligibility(botState(), { now, session: { playerAutopilot: true } }),
        'player_autopilot');
    assert.strictEqual(SquadPolicy.eligibility(botState(), { now, session: { botSiegeParty: [5] } }), 'siege');
    assert.strictEqual(SquadPolicy.eligibility(botState(), { now, session: { followPlayerSession: {} } }),
        'player_party');
    // A squad's own party passes it; another squad's does not; an ordinary party is releasable
    assert.strictEqual(SquadPolicy.eligibility(botState({}, { party: { partyId: 'aux_7_0' } }), { now, squadId: 7 }), null);
    assert.strictEqual(SquadPolicy.eligibility(botState({}, { party: { partyId: 'aux_9_0' } }), { now, squadId: 7 }),
        'member_already_in_squad');
    assert.strictEqual(SquadPolicy.eligibility(botState({}, { party: { partyId: 'free_1' } }), { now, squadId: 7,
        partyOf: () => ({ status: 'active', stats: {} }) }), null);
    assert.strictEqual(SquadPolicy.eligibility(botState({}, { party: { partyId: 'clan_1' } }), { now, squadId: 7,
        partyOf: () => ({ status: 'active', stats: { objective: { clanGoalKey: 'g1', priority: 'required' } } }) }),
    'clan_task');
    // The view a reader gets
    const view = SquadPolicy.view({ id: 3, clanId: 1, name: 'Alpha', status: 'enabled', directive: 'earn_adena',
        spotId: null, memberIds: [4, 5], injected: { version: 1, members: { 4: {} } }, revision: 2 });
    assert.strictEqual(view.squadId, 3);
    assert.deepStrictEqual(view.injectedMemberIds, [4]);
    // An earn_adena squad weighs money first in the state BotRoute hands the search
    assert.strictEqual(SpotEconomics.moneyWeight({ level: 40, stats: { auxiliarySquad: { directive: 'earn_adena' } } }), 1);
}

// The cold party step holds a squad's roster: the same member that leaves an
// ordinary party (a funded bridge, an outleveled share, a sooner solo answer)
// stays in the squad.
function kernelChecks() {
    const kernel = new ColdSimulationKernel({ now: () => 1000, partyMinSize: 2, resolveSolo: () => null,
        equipmentBridgeReason: () => 'weapon_bridge', soloSooner: () => true });
    const member = (id, level) => ({ characterId: id, level, phase: 'cold', activity: 'grouped',
        vitals: { hp: 1000, maxHp: 1000, mp: 500, maxMp: 500 },
        party: { partyId: 'aux_5_0' },
        stats: { woken: Situations.BITS.party_stay, backgroundPartyId: 'aux_5_0', partyOutleveled: 0 } });
    const squadParty = { partyId: 'aux_5_0', leaderId: 1, memberIds: [1, 2], status: 'active', stats: {
        auxiliarySquad: { version: 1, squadId: 5, clanId: 1, name: 'Alpha', directive: 'auto', generation: 0 } } };
    const kept = kernel.partyStay({ party: squadParty, members: [member(1, 60), member(2, 30)] }, 1000);
    assert.strictEqual(kept.leaving.size, 0, 'a squad member must not leave on a bridge, a share or a sooner solo answer');
    assert.strictEqual(kept.trips.length, 0);
    const ordinary = { ...squadParty, partyId: 'free_9', stats: {} };
    const left = kernel.partyStay({ party: ordinary,
        members: [member(1, 60), { ...member(2, 30), party: { partyId: 'free_9' },
            stats: { woken: Situations.BITS.party_stay, backgroundPartyId: 'free_9', partyOutleveled: 0 } }] }, 1000);
    assert.strictEqual(left.leaving.size > 0, true, 'an ordinary party member still leaves on its own facts');
}

async function lifeStats(characterId) {
    const [row] = await Database.execute(['SELECT statsJson, partyId FROM bot_life_state WHERE characterId = ?',
        [characterId]]);
    const stats = JSON.parse(row.statsJson || '{}');
    return { control: stats.clanControl || {}, partyId: row.partyId || null };
}

async function registryChecks(ids) {
    // 1. A squad created: its row, its members' control (the standby hold ends),
    //    and its party formed with the squad's own id.
    const created = await SquadService.createSquad({ clanId: ids.clan, name: 'Alpha', memberIds: [ids.a, ids.b] });
    assert.strictEqual(created.ok, true, `create failed: ${JSON.stringify(created)}`);
    const squadId = created.squad.squadId;
    assert(squadId > 0);
    assert.deepStrictEqual(created.squad.memberIds, [ids.a, ids.b]);
    assert.strictEqual(created.squad.status, 'enabled');
    assert.strictEqual(created.squad.directive, 'auto');
    const [row] = await Database.execute(['SELECT * FROM clan_auxiliary_squads WHERE id = ?', [squadId]]);
    assert.strictEqual(Number(row.clanId), ids.clan);
    assert.strictEqual(row.name, 'Alpha');
    const controlA = (await lifeStats(ids.a)).control;
    assert.strictEqual(controlA.directive, 'auto',
        `the injected directive is the squad's: ${JSON.stringify(created.injection)}`);
    assert.strictEqual(controlA.standbyTown, null, 'a standby hold ends when the bot joins a squad');
    assert.strictEqual(created.formation.ok, true, `formation failed: ${JSON.stringify(created.formation)}`);
    const partyId = created.formation.partyId;
    assert.strictEqual(partyId, `aux_${squadId}_0`);
    const party = BackgroundPartyState.find(partyId);
    assert(party, 'the formed party is the population\'s own row');
    assert.strictEqual(party.status, 'active');
    assert.strictEqual(Number(party.stats.auxiliarySquad.squadId), squadId);
    assert.deepStrictEqual([...party.memberIds].sort(), [ids.a, ids.b].sort());
    assert.deepStrictEqual(SquadPolicy.squadOf(party).directive, 'auto');
    const listed = await SquadService.listSquads({ clanId: ids.clan });
    assert.strictEqual(listed.ok, true);
    assert.strictEqual(listed.squads.length, 1);
    assert.strictEqual(listed.squads[0].running, true);
    const fetched = await SquadService.getSquad({ clanId: ids.clan, squadId });
    assert.strictEqual(fetched.party.partyId, partyId);
    // 2. One bot, one squad
    const clash = await SquadService.createSquad({ clanId: ids.clan, name: 'Beta', memberIds: [ids.a, ids.c] });
    assert.strictEqual(clash.ok, false);
    assert.strictEqual(clash.code, 'member_already_in_squad');
    assert.deepStrictEqual(clash.memberIds, [ids.a]);
    // 3. A directive change reaches the members and the party row
    const updated = await SquadService.updateSquad({ clanId: ids.clan, squadId, patch: { directive: 'earn_adena' } });
    assert.strictEqual(updated.ok, true, `update failed: ${JSON.stringify(updated)}`);
    assert.strictEqual(updated.squad.directive, 'earn_adena');
    assert.strictEqual((await lifeStats(ids.b)).control.directive, 'earn_adena');
    assert.strictEqual(BackgroundPartyState.find(partyId).stats.auxiliarySquad.directive, 'earn_adena');
    // farm_spot needs a ground; a directive that is not a squad's is refused
    const noSpot = await SquadService.updateSquad({ clanId: ids.clan, squadId, patch: { directive: 'farm_spot' } });
    assert.strictEqual(noSpot.code, 'assigned_spot_required');
    const standby = await SquadService.updateSquad({ clanId: ids.clan, squadId, patch: { directive: 'standby_town' } });
    assert.strictEqual(standby.code, 'invalid_directive');
    // A member of the clan's other squad cannot be added either
    const foreign = await SquadService.createSquad({ clanId: ids.clan, name: 'Gamma', memberIds: [ids.a, 999999] });
    assert.strictEqual(foreign.code, 'not_clan_member');
    assert.deepStrictEqual(foreign.memberIds, [999999]);
}

async function presetChecks(ids) {
    // No saved main party, no export
    const missing = await SquadService.exportToPartyPreset({ clanId: ids.clan, leaderCharacterId: ids.leader });
    assert.strictEqual(missing.code, 'main_party_preset_required');
    await Database.savePartyPreset(ids.leader, { version: 1, main: [{ id: ids.leader, name: 'SquadLeader' }],
        additional: [] });
    const exported = await SquadService.exportToPartyPreset({ clanId: ids.clan, leaderCharacterId: ids.leader });
    assert.strictEqual(exported.ok, true, `export failed: ${JSON.stringify(exported)}`);
    assert.deepStrictEqual(exported.roster.main, [{ id: ids.leader, name: 'SquadLeader' }]);
    assert.strictEqual(exported.roster.additional.length, 1);
    assert.deepStrictEqual(exported.roster.additional[0].members.map(member => member.id).sort(),
        [ids.a, ids.b].sort());
    assert([ids.a, ids.b].includes(exported.roster.additional[0].leaderId));
    // Import: a saved group becomes a squad of the free bots it names, and the
    // group another squad already holds is skipped
    await Database.savePartyPreset(ids.leader, { version: 1, main: [{ id: ids.leader, name: 'SquadLeader' }],
        additional: [
            { leaderId: ids.c, members: [{ id: ids.c, name: 'SquadC' }, { id: ids.d, name: 'SquadD' }] },
            { leaderId: ids.a, members: [{ id: ids.a, name: 'SquadA' }, { id: ids.b, name: 'SquadB' }] }
        ] });
    const imported = await SquadService.importFromPartyPreset({ clanId: ids.clan, leaderCharacterId: ids.leader });
    assert.strictEqual(imported.ok, true, `import failed: ${JSON.stringify(imported)}`);
    assert.strictEqual(imported.created.length, 1);
    assert.deepStrictEqual(imported.created[0].memberIds, [ids.c, ids.d]);
    assert.strictEqual(imported.skipped.length, 1);
    assert.strictEqual(imported.skipped[0].reason, 'members_taken');
    const again = await SquadService.importFromPartyPreset({ clanId: ids.clan, leaderCharacterId: ids.leader });
    assert.strictEqual(again.created.length, 0);
    return imported.created[0].squadId;
}

async function releaseChecks(ids, alphaId, importedId) {
    // Deleting a squad ends its party and gives each member its own control back
    const deleted = await SquadService.deleteSquad({ clanId: ids.clan, squadId: importedId });
    assert.strictEqual(deleted.ok, true, `delete failed: ${JSON.stringify(deleted)}`);
    assert.strictEqual(deleted.deleted, true);
    const [gone] = await Database.execute(['SELECT id FROM clan_auxiliary_squads WHERE id = ?', [importedId]]);
    assert.strictEqual(gone, undefined);
    const controlC = (await lifeStats(ids.c)).control;
    assert.strictEqual(controlC.directive, 'auto');
    assert.strictEqual(controlC.assignedSpotId, null);
    assert.strictEqual(controlC.standbyTown, null);
    // A kicked member leaves its squad; a squad under its minimum is paused and
    // its party ends
    await Database.removeCharacterFromClan(ids.a, 0);
    const removed = await SquadService.onMemberRemoved(ids.clan, ids.a);
    assert.strictEqual(removed.ok, true, `member removal failed: ${JSON.stringify(removed)}`);
    assert.strictEqual(removed.squads.length, 1);
    assert.strictEqual(removed.squads[0].squadId, alphaId);
    const [alphaRow] = await Database.execute(['SELECT * FROM clan_auxiliary_squads WHERE id = ?', [alphaId]]);
    assert.deepStrictEqual(JSON.parse(alphaRow.memberIdsJson), [ids.b]);
    assert.strictEqual(alphaRow.status, 'paused');
    const alphaParty = BackgroundPartyState.find(`aux_${alphaId}_0`);
    assert(!alphaParty || alphaParty.status !== 'active', 'a paused squad keeps no active party');
    // A disbanded clan takes its squads with it
    const disbanded = await SquadService.onClanDisbanded(ids.clan);
    assert.strictEqual(disbanded.ok, true);
    const [left] = await Database.execute(['SELECT COUNT(*) AS n FROM clan_auxiliary_squads WHERE clanId = ?',
        [ids.clan]]);
    assert.strictEqual(Number(left.n), 0);
}

async function main() {
    const ids = { clan: 99501, leader: 240001, a: 240002, b: 240003, c: 240004, d: 240005 };
    seedDatabase(ids);
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();
    const synced = await Database.syncPlayerManagedClan(ids.clan);
    assert.strictEqual(synced.ok, true, `sync failed: ${JSON.stringify(synced)}`);
    assert.strictEqual(synced.mode, 'player_managed');
    try {
        policyChecks();
        eligibilityChecks(100000);
        kernelChecks();
        await registryChecks(ids);
        const [alpha] = await Database.execute(['SELECT id FROM clan_auxiliary_squads WHERE name = ?', ['Alpha']]);
        const importedId = await presetChecks(ids);
        await releaseChecks(ids, Number(alpha.id), importedId);
        console.log('Clan auxiliary squads checks passed');
    } finally {
        await Database.close();
        fs.rmSync(isolated.directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
