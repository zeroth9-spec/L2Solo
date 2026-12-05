'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rootDir = path.resolve(__dirname, '..');
const isolated = require('./helpers/isolatedSocialDatabase')('clan-bot-stage3-directives', rootDir);
require('./helpers/databaseIsolation');
const { DatabaseSync } = require('node:sqlite');

require('../src/Global');

isolated.assertConfigured(options.default);
const DataCache = invoke('GameServer/DataCache');
DataCache.init();

const BotLifeState = invoke('GameServer/Bot/Population/BotLifeState');
const BotManager = invoke('GameServer/Bot/BotManager');
const ColdSimulationOwner = invoke('GameServer/Bot/Population/ColdSimulationOwner');
const ColdSimulationKernel = require('../src/GameServer/Bot/Population/ColdSimulationKernel').ColdSimulationKernel;
const ColdStateWire = invoke('GameServer/Bot/Population/ColdStateWire');
const ColdStateDelta = require('../src/GameServer/Bot/Population/ColdStateDelta');
const BackgroundResolver = invoke('GameServer/Bot/Population/BackgroundResolver');
const SpotProfiles = invoke('GameServer/Bot/Population/SpotProfiles');
const SpotService = invoke('GameServer/Bot/AI/SpotService');
const SpotSearch = invoke('GameServer/Bot/AI/SpotSearch');
const BotRoute = invoke('GameServer/Bot/Population/BotRoute');
const SpotEconomics = invoke('GameServer/Bot/Economy/SpotEconomics');
const EconomyContext = invoke('GameServer/Bot/Economy/EconomyContext');
const BotGear = invoke('GameServer/Bot/AI/BotGear');
const NeedsEvaluator = invoke('GameServer/Bot/Goals/NeedsEvaluator');
const BotDecisionService = invoke('GameServer/Bot/AI/BotDecisionService');
const DecisionEvents = invoke('GameServer/Bot/AI/DecisionEvents');
const HuntingState = invoke('GameServer/Bot/AI/States/HuntingState');
const RestingState = invoke('GameServer/Bot/AI/States/RestingState');
const ShoppingState = invoke('GameServer/Bot/AI/States/ShoppingState');
const BotTownTravel = invoke('GameServer/Bot/AI/BotTownTravel');
const TownRespawn = invoke('GameServer/World/TownRespawn');
const BotAI = invoke('GameServer/Bot/BotAI');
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

function seedDatabase(ids) {
    removeDatabaseFiles();
    const seed = new DatabaseSync(databasePath);
    seed.exec(fs.readFileSync(path.join(rootDir, 'database', 'sql', 'sqlite.sql'), 'utf8'));

    const insertAccount = seed.prepare('INSERT INTO accounts(username, password) VALUES (?, ?)');
    for (const account of [
        'managed_leader',
        'bot_pop_cold',
        'bot_pop_hot',
        'bot_pop_auto_leader',
        'bot_pop_auto_member'
    ]) {
        insertAccount.run(account, 'test-only');
    }

    const exp40 = Number(DataCache.experience[39]);
    const exp60 = Number(DataCache.experience[59]);

    const insertCharacter = seed.prepare(`INSERT INTO characters(
        id, username, name, classId, race, level, exp, sp, maxHp, maxMp,
        sex, face, hair, hairColor, locX, locY, locZ, clanId, clanPrivileges
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1200, 600, 0, 0, 0, 0, 83400, 148600, -3400, ?, ?)`);

    insertCharacter.run(ids.leader, 'managed_leader', 'ManagedLead3', 4, 0, 60, exp60, ids.managedClan, 2047);
    insertCharacter.run(ids.botCold, 'bot_pop_cold', 'Stage3Cold', 7, 0, 40, exp40, ids.managedClan, 0);
    insertCharacter.run(ids.botHot, 'bot_pop_hot', 'Stage3Hot', 7, 0, 40, exp40, ids.managedClan, 0);
    insertCharacter.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead3', 4, 0, 60, exp60, ids.autoClan, 2047);
    insertCharacter.run(ids.autoMember, 'bot_pop_auto_member', 'AutoMember3', 7, 0, 40, exp40, ids.autoClan, 0);

    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.managedClan, 'ManagedStage3', ids.leader);
    seed.prepare('INSERT INTO clans(id, name, level, leaderId) VALUES (?, ?, 3, ?)').run(ids.autoClan, 'AutoStage3', ids.autoLeader);
    seed.prepare(`INSERT INTO clan_simulation_clans(clanId, version, mode, createdAt, updatedAt, stateJson)
        VALUES (?, 1, 'autonomous', 1000, 1000, ?)`)
        .run(ids.autoClan, JSON.stringify({
            clanId: ids.autoClan,
            mode: 'autonomous',
            leaderId: ids.autoLeader,
            memberIds: [ids.autoLeader, ids.autoMember]
        }));

    seed.prepare(`INSERT INTO items(id, selfId, name, amount, enchant, equipped, slot, characterId)
        VALUES (920001, 224, 'Maingauche', 1, 0, 1, 7, ?)`).run(ids.botCold);
    seed.prepare(`INSERT INTO items(id, selfId, name, amount, enchant, equipped, slot, characterId)
        VALUES (920002, 224, 'Maingauche', 1, 0, 1, 7, ?)`).run(ids.botHot);

    const weaponSummaryCold = JSON.stringify({
        '224': { selfId: 224, name: 'Maingauche', amount: 1, stackable: false, equipped: true, slot: 7, instances: [{ id: 920001, amount: 1, equipped: true, slot: 7, enchant: 0 }] }
    });
    const weaponSummaryHot = JSON.stringify({
        '224': { selfId: 224, name: 'Maingauche', amount: 1, stackable: false, equipped: true, slot: 7, instances: [{ id: 920002, amount: 1, equipped: true, slot: 7, enchant: 0 }] }
    });

    const insertLife = seed.prepare(`INSERT INTO bot_life_state(
        characterId, accountName, characterName, level, exp, sp, activity, phase,
        inventorySummary, statsJson, simulationRevision, updatedAt
    ) VALUES (?, ?, ?, ?, ?, 0, 'hunting', 'cold', ?, ?, 1, 1000)`);

    insertLife.run(ids.botCold, 'bot_pop_cold', 'Stage3Cold', 40, exp40, weaponSummaryCold, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        clanControl: { classPlan: 93 },
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.botHot, 'bot_pop_hot', 'Stage3Hot', 40, exp40, weaponSummaryHot, JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.managedClan,
        equipmentPlan: { status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 } }
    }));
    insertLife.run(ids.autoLeader, 'bot_pop_auto_leader', 'AutoLead3', 60, exp60, '{}', JSON.stringify({
        generatedCold: true, classId: 4, role: 'tank', clanId: ids.autoClan
    }));
    insertLife.run(ids.autoMember, 'bot_pop_auto_member', 'AutoMember3', 40, exp40, '{}', JSON.stringify({
        generatedCold: true,
        classId: 7,
        role: 'dagger',
        clanId: ids.autoClan,
        clanControl: { directive: 'standby_town', standbyTown: 'Giran' }
    }));

    seed.close();
}

function makeMockBotActor({ id, clanId, level = 40, loc, karma = 0 }) {
    let seated = false;
    let casts = false;
    let animated = false;
    let towards = false;
    const moves = [];
    const position = { ...loc };
    const actor = {
        fetchId: () => id,
        fetchName: () => `Bot${id}`,
        fetchClassId: () => 7,
        fetchClanId: () => clanId,
        fetchLevel: () => level,
        fetchHp: () => 1200,
        fetchMaxHp: () => 1200,
        fetchMp: () => 600,
        fetchMaxMp: () => 600,
        fetchKarma: () => karma,
        fetchMaxLoad: () => 50000,
        fetchLocX: () => position.locX,
        fetchLocY: () => position.locY,
        fetchLocZ: () => position.locZ,
        setLocXYZ: (next) => {
            position.locX = Number(next.locX);
            position.locY = Number(next.locY);
            position.locZ = Number(next.locZ ?? position.locZ);
        },
        isDead: () => false,
        select: () => {},
        unselect: () => {},
        moveTo: (cmd) => {
            moves.push(cmd);
            towards = true;
        },
        backpack: {
            inventoryRevision: 1,
            fetchItems: () => [],
            fetchTotalLoad: () => 0,
            fetchItemFromSelfId: (selfId) => (Number(selfId) === 57 ? { fetchAmount: () => 50000 } : null)
        },
        skillset: { fetchSkills: () => [], fetchSkill: () => null },
        automation: { abortAll: () => { towards = false; } },
        state: {
            fetchDead: () => false,
            fetchHits: () => false,
            fetchCasts: () => casts,
            setCasts: (val) => { casts = Boolean(val); },
            fetchTowards: () => towards,
            setTowards: (val) => { towards = Boolean(val); },
            fetchSeated: () => seated,
            setSeated: (val) => { seated = Boolean(val); },
            // The posture owner (Actor/Generics/Posture) locks the body for 2.5 s
            // after a sit or stand and reads the animation flag on every sit.
            fetchAnimated: () => animated,
            setAnimated: (val) => { animated = Boolean(val); }
        },
        __moves: moves,
        __position: position
    };
    return actor;
}

async function main() {
    const ids = {
        managedClan: 99301,
        autoClan: 99302,
        leader: 220001,
        botCold: 220002,
        botHot: 220003,
        autoLeader: 220004,
        autoMember: 220005
    };
    seedDatabase(ids);
    Database.init();
    await BotLifeState.init();
    await ClanService.reload();
    const synced = await Database.syncPlayerManagedClan(ids.managedClan);
    assert.strictEqual(synced.ok, true);
    assert.strictEqual(synced.mode, 'player_managed');

    const originalBotAiSay = BotAI.say;
    const originalWorldUsers = World.user;
    const originalWorldNpc = World.npc;
    const originalSpotServiceSpots = SpotService.spots;
    BotAI.say = () => {};

    try {
        // Seed World.npc.definitions with ordinary level-40 field spots so SpotService.ensureIndexed() populates real non-raid spots
        const MinionManager = invoke('GameServer/World/RaidBossMinionManager');
        const fieldMobs = DataCache.npcs.filter((row) => row.template?.kind === 'Monster'
            && !row.template?.raidBoss
            && row.template?.title !== 'Quest Monster'
            && !MinionManager.groupsByBoss.has(Number(row.selfId))
            && row.template.level >= 38 && row.template.level <= 42).slice(0, 3);
        assert(fieldMobs.length >= 2, 'DataCache must contain at least 2 ordinary level 38-42 mob templates');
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

        // 1. Catalog helpers & control options
        assert.deepStrictEqual(ClanBotControlService.DIRECTIVES, ['auto', 'farm_spot', 'earn_adena', 'standby_town']);
        assert(ClanBotControlService.CONTROL_PATCH_KEYS.includes('directive'));
        assert(ClanBotControlService.CONTROL_PATCH_KEYS.includes('assignedSpotId'));
        assert(ClanBotControlService.CONTROL_PATCH_KEYS.includes('standbyTown'));

        const spots = SpotProfiles.ensure();
        const assignableSpots = ClanBotControlService.listAssignableSpots();
        assert(assignableSpots.length > 0, 'listAssignableSpots must return non-empty catalog');
        assert.strictEqual(assignableSpots.some((s) => SpotProfiles.findById(s.id)?.raidBoss === true), false,
            'listAssignableSpots must exclude raid boss spots');
        for (let i = 1; i < assignableSpots.length; i++) {
            const prev = assignableSpots[i - 1];
            const curr = assignableSpots[i];
            assert(
                prev.avgLevel < curr.avgLevel
                || (prev.avgLevel === curr.avgLevel && prev.name.localeCompare(curr.name) <= 0),
                'listAssignableSpots must be sorted by avgLevel, name'
            );
        }
        assert.deepStrictEqual(Object.keys(assignableSpots[0]).sort(), ['areaName', 'avgLevel', 'id', 'maxLevel', 'minLevel', 'name', 'region']);

        const standbyTowns = ClanBotControlService.listStandbyTowns();
        assert(standbyTowns.includes('Giran') && standbyTowns.includes('Floran Village') && standbyTowns.includes('Aden'));

        const options = ClanBotControlService.getControlOptions(7, 40, { directive: 'earn_adena', standbyTown: 'giran' });
        assert.deepStrictEqual(options.directives, ['auto', 'farm_spot', 'earn_adena', 'standby_town']);
        assert.deepStrictEqual(options.standbyTowns, standbyTowns);
        assert.strictEqual(options.directive, 'earn_adena');
        assert.strictEqual(options.standbyTown, 'Giran');

        const raidSpot = spots.find((s) => s.raidBoss === true);
        assert.ok(raidSpot, 'Catalog must contain at least one raid boss spot for validation test');
        const level40Spots = spots.filter((s) => s.raidBoss !== true && s.minLevel <= 42 && s.maxLevel >= 36);
        assert(level40Spots.length >= 2, 'Need at least 2 non-raid spots near level 40');
        const primarySpot = level40Spots[0];
        const secondarySpot = level40Spots[level40Spots.length - 1];
        assert.notStrictEqual(primarySpot.id, secondarySpot.id);

        // 2. Validation & consistency rules
        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botCold, patch: { directive: 'bogus' }
        }), { ok: false, code: 'invalid_directive' });

        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botCold, patch: { assignedSpotId: 'no_such_spot_9999' }
        }), { ok: false, code: 'invalid_assigned_spot' });

        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botCold, patch: { assignedSpotId: raidSpot.id }
        }), { ok: false, code: 'raid_spot_not_allowed' });

        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botCold, patch: { directive: 'farm_spot' }
        }), { ok: false, code: 'assigned_spot_required' });

        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botCold, patch: { directive: 'farm_spot', assignedSpotId: null }
        }), { ok: false, code: 'assigned_spot_required' });

        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.managedClan, characterId: ids.botCold, patch: { standbyTown: 'Atlantis' }
        }), { ok: false, code: 'invalid_standby_town' });

        assert.deepStrictEqual(await ClanBotControlService.updateControl({
            clanId: ids.autoClan, characterId: ids.autoMember, patch: { directive: 'earn_adena' }
        }), { ok: false, code: 'target_not_player_managed' });

        // Seed Stage 1-2 controls + personal equipmentPlan + inventory check
        const baseSetup = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botCold,
            patch: { classPlan: 93, levelLock: 52, combatStance: 'aggressive', buffMode: 'physical', supportOnly: false, spoilFirst: false }
        });
        assert.strictEqual(baseSetup.ok, true, `baseSetup failed: ${JSON.stringify(baseSetup)}`);
        const beforeInv = JSON.stringify(BotLifeState.cachedState(ids.botCold).inventory);

        // Set farm_spot + assignedSpotId -> preserves Stage 1-2 fields, equipmentPlan, inventory
        const farmSet = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botCold,
            patch: { directive: 'farm_spot', assignedSpotId: secondarySpot.id, standbyTown: 'dion' }
        });
        assert.strictEqual(farmSet.ok, true);
        assert.strictEqual(farmSet.directive, 'farm_spot');
        assert.strictEqual(farmSet.assignedSpotId, secondarySpot.id);
        assert.strictEqual(farmSet.standbyTown, 'Dion');
        assert.strictEqual(farmSet.equipmentPlanCleared, false);
        assert.strictEqual(farmSet.classPlan, 93);
        assert.strictEqual(farmSet.levelLock, 52);
        assert.strictEqual(farmSet.combatStance, 'aggressive');
        assert.strictEqual(farmSet.buffMode, 'physical');
        assert.strictEqual(JSON.stringify(BotLifeState.cachedState(ids.botCold).inventory), beforeInv,
            'updating directive/assignedSpotId/standbyTown must NOT touch inventory');
        assert.deepStrictEqual(BotLifeState.cachedState(ids.botCold).stats.equipmentPlan, {
            status: 'active', strategy: 'npc', target: { selfId: 225, slot: 7 }
        }, 'updating directive/assignedSpotId/standbyTown must NOT clear equipmentPlan');

        // Auto-reset rule: clearing assignedSpotId without explicit directive while farm_spot is active -> resets directive to 'auto'
        const clearedSpot = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botCold,
            patch: { assignedSpotId: null }
        });
        assert.strictEqual(clearedSpot.ok, true);
        assert.strictEqual(clearedSpot.assignedSpotId, null);
        assert.strictEqual(clearedSpot.directive, 'auto');
        assert(clearedSpot.changedKeys.includes('assignedSpotId'));
        assert(clearedSpot.changedKeys.includes('directive'));

        // Explicit null directive normalizes to 'auto'
        const nullDir = await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botCold,
            patch: { directive: null }
        });
        assert.strictEqual(nullDir.ok, true);
        assert.strictEqual(nullDir.directive, 'auto');

        // 3. farm_spot (cold & hot) + non-managed ignore + missing-spot fallback
        await ClanBotControlService.updateControl({
            clanId: ids.managedClan,
            characterId: ids.botCold,
            patch: { directive: 'farm_spot', assignedSpotId: secondarySpot.id }
        });
        const coldFarmState = {
            ...BotLifeState.cachedState(ids.botCold),
            spotId: primarySpot.id,
            loc: { ...primarySpot.center }
        };
        const foundFarmSpot = SpotProfiles.findForState(coldFarmState, { profiles: spots, timestamp: 100000 });
        assert.strictEqual(foundFarmSpot.id, secondarySpot.id, 'cold SpotProfiles.findForState must select assignedSpotId');

        const routeChoice = BotRoute.huntSpot(coldFarmState, { activity: 'hunting' }, { spots, timestamp: 100000 });
        assert.strictEqual(routeChoice.spotId, secondarySpot.id, 'BotRoute.huntSpot must select assignedSpotId');
        const routeTrip = BotRoute.trip(null, coldFarmState, { activity: 'hunting' }, {
            spots, currentSpot: primarySpot, timestamp: 100000
        });
        assert.strictEqual(routeTrip.spotId, secondarySpot.id);
        assert.strictEqual(routeTrip.reason, 'clan_assigned_spot');

        // Returning from town (spotId: null) still routes to assignedSpotId
        const townReturnFarm = BotRoute.trip(null, { ...coldFarmState, spotId: null, loc: { locX: 83396, locY: 147904, locZ: -3400 } },
            { activity: 'hunting' }, { spots, currentSpot: null, timestamp: 100000 });
        assert.strictEqual(townReturnFarm.spotId, secondarySpot.id);

        // Missing assignedSpotId in catalog safely falls back without throwing
        const missingCatalogState = {
            ...coldFarmState,
            stats: { ...coldFarmState.stats, clanControl: { directive: 'farm_spot', assignedSpotId: 'deleted_spot_xyz' } }
        };
        const fallbackSpot = SpotProfiles.findForState(missingCatalogState, { profiles: spots, timestamp: 100000 });
        assert.ok(fallbackSpot && fallbackSpot.id !== 'deleted_spot_xyz');

        // Autonomous clan bot ignores farm_spot
        const autoFarmState = {
            ...BotLifeState.cachedState(ids.autoMember),
            playerManagedClan: false,
            stats: {
                ...BotLifeState.cachedState(ids.autoMember).stats,
                clanControl: { directive: 'farm_spot', assignedSpotId: 'deleted_or_forced' }
            }
        };
        assert.strictEqual(ClanBotControlPolicy.effectiveAssignedSpot(autoFarmState, spots), null);

        // Hot farm_spot: BotDecisionService + HuntingState relocation
        const hotActor = makeMockBotActor({
            id: ids.botHot,
            clanId: ids.managedClan,
            level: 40,
            loc: { locX: 83396, locY: 147904, locZ: -3400 } // in Giran town, away from secondarySpot
        });
        const hotSession = {
            accountId: 'bot_pop_hot',
            botSession: true,
            aiActive: false,
            plan: 'hunting',
            playerManagedClan: true,
            clanControl: {},
            coldLifeState: BotLifeState.cachedState(ids.botHot),
            dataSendToOthers: () => {},
            dataSendToMeAndOthers: () => {},
            actor: hotActor
        };
        hotActor.session = hotSession;
        BotManager.sessions.push(hotSession);
        try {
            const hotFarmRes = await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botHot,
                patch: { directive: 'farm_spot', assignedSpotId: secondarySpot.id }
            });
            assert.strictEqual(hotFarmRes.ok, true);
            assert.strictEqual(hotFarmRes.hotSynced, true);

            const suggestMove = BotDecisionService.suggest({
                available: true,
                mode: 'hunting',
                blockers: [],
                loc: { locX: hotActor.fetchLocX(), locY: hotActor.fetchLocY(), locZ: hotActor.fetchLocZ() }
            }, hotSession);
            assert.strictEqual(suggestMove.action, 'move_to_spot');
            assert.strictEqual(suggestMove.reason, 'clan_assigned_spot');
            assert.strictEqual(suggestMove.spot.id, secondarySpot.id);

            // HuntingState.tick starts relocation to assignedSpotId
            World.user = { sessions: [], revision: 1 };
            World.npc = { grid: {}, spawns: [], byId: new Map() };
            HuntingState.tick(hotSession, hotActor, {}, BotAI);
            assert.ok(hotSession.spotRelocation, 'HuntingState must initiate spotRelocation toward assignedSpotId');
            assert.strictEqual(hotSession.spotRelocation.spotId, secondarySpot.id);
            hotSession.spotRelocation = undefined;

            // Once arrived at secondarySpot, suggests local search
            hotActor.setLocXYZ(secondarySpot.center);
            const suggestHere = BotDecisionService.suggest({
                available: true,
                mode: 'hunting',
                blockers: [],
                loc: { ...secondarySpot.center }
            }, hotSession);
            assert.strictEqual(suggestHere.action, 'search_locally');
            assert.strictEqual(suggestHere.reason, 'clan_assigned_spot');

            // 4. earn_adena directive: SpotEconomics moneyWeight=1, SpotSearch picks higher net-adena spot, WishProviders emits earn_adena
            await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botCold,
                patch: { directive: 'earn_adena', levelLock: 40 }
            });
            const earnState = BotLifeState.cachedState(ids.botCold);
            assert.strictEqual(SpotEconomics.moneyWeight(earnState), 1, 'earn_adena must shift moneyWeight to 1');

            const highExpSpot = { ...primarySpot, id: 'synthetic_high_exp', name: 'HighExpSpot', minLevel: 38, maxLevel: 42, avgLevel: 40, density: 10, raidBoss: false, tags: [] };
            const highAdenaSpot = { ...secondarySpot, id: 'synthetic_high_adena', name: 'HighAdenaSpot', minLevel: 38, maxLevel: 42, avgLevel: 40, density: 8, raidBoss: false, tags: [] };
            const mockList = {
                values: () => [
                    { spotId: highExpSpot.id, value: 1000 },
                    { spotId: highAdenaSpot.id, value: 900 }
                ]
            };
            const mockEco = (spot) => spot.id === highAdenaSpot.id
                ? { income: 50000, exp: 1000, valueHours: 5.0 }
                : { income: 5000, exp: 100000, valueHours: 0.5 };
            const earnPicked = SpotSearch.leveling({
                ...earnState,
                spotId: highExpSpot.id,
                loc: { ...highExpSpot.center }
            }, {
                profiles: [highExpSpot, highAdenaSpot],
                currentSpot: highExpSpot,
                list: mockList,
                spotEconomics: mockEco,
                timestamp: 100000
            });
            assert.strictEqual(earnPicked.id, highAdenaSpot.id,
                'earn_adena must leave EXP spot and pick higher net-adena spot');

            // EconomyContext + WishProviders + NeedsEvaluator with levelLock at current level still emits earn_adena (and preserves SurvivalFloor unload)
            const gearedBag = BotLifeState.inventorySummaryFromItems(BotGear.planFor({ classId: 8, level: 40 }).items);
            const gearedEarnState = {
                ...earnState,
                classId: 8,
                phase: 'cold',
                adena: 50000,
                inventory: { ...structuredClone(gearedBag), 57: { selfId: 57, amount: 50000 } },
                vitals: { hp: 1200, maxHp: 1200, mp: 600, maxMp: 600 },
                loc: { ...secondarySpot.center },
                spotId: secondarySpot.id,
                stats: { ...earnState.stats, classId: 8, exp: Number(DataCache.experience[39]) + 1 }
            };
            const earnContext = EconomyContext.forState(gearedEarnState, { spots, timestamp: 100000 });
            const wishKeys = new Set(earnContext.projection?.roots || []);
            assert(wishKeys.has('earn_adena:directive'),
                `WishProviders must emit earn_adena:directive root when earn_adena is active (got: ${[...wishKeys].join(',')})`);
            assert(!wishKeys.has(`level:${gearedEarnState.level + 1}`),
                'earn_adena must suppress level-up wish root');
            assert.strictEqual(earnContext.network?.activity?.activity, 'hunting');
            assert.strictEqual(earnContext.network?.activity?.funding, true);
            const earnGoals = NeedsEvaluator.evaluate(gearedEarnState, { now: 100000, economy: earnContext });
            assert.strictEqual(earnGoals.length, 1);
            assert.strictEqual(earnGoals[0].type, 'earn_adena');

            const fullBagUnload = NeedsEvaluator.evaluate({
                ...earnState,
                phase: 'cold',
                vitals: { hp: 1200, maxHp: 1200, mp: 600, maxMp: 600 },
                inventory: Object.fromEntries(Array.from({ length: 85 }, (_, i) => [String(7000 + i), { selfId: 7000 + i, amount: 1, stackable: false }]))
            }, { now: 100000 });
            assert.strictEqual(fullBagUnload[0].type, 'sell_inventory',
                'SurvivalFloor unload must still override earn_adena when bag is full');

            // 5. standby_town: town priority (explicit -> clanHall -> nearest -> karma Floran)
            await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botCold,
                patch: { directive: 'standby_town', standbyTown: 'Oren' }
            });
            const standbyOrenState = BotLifeState.cachedState(ids.botCold);
            assert.strictEqual(ClanBotControlPolicy.resolveStandbyTown(standbyOrenState).name, 'Oren');
            assert.strictEqual(ClanBotControlPolicy.resolveStandbyTown(standbyOrenState, { clanHallTown: 'Gludio' }).name, 'Oren',
                'explicit standbyTown must take precedence over clan hall town');

            await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botCold,
                patch: { standbyTown: null }
            });
            const standbyDefaultState = BotLifeState.cachedState(ids.botCold);
            assert.strictEqual(ClanBotControlPolicy.resolveStandbyTown(standbyDefaultState, { clanHallTown: 'Gludio' }).name, 'Gludio',
                'null standbyTown must fall back to clan hall town');
            assert.strictEqual(ClanBotControlPolicy.resolveStandbyTown({
                ...standbyDefaultState,
                loc: { locX: 83396, locY: 147904, locZ: -3400 }
            }).name, 'Giran', 'null standbyTown without clan hall must fall back to nearest safe town');
            assert.strictEqual(ClanBotControlPolicy.resolveStandbyTown({
                ...standbyDefaultState,
                stats: { ...standbyDefaultState.stats, karma: 500 }
            }, { clanHallTown: 'Gludio' }).name, 'Floran Village',
            'karma must override standby town to Floran Village (Priority 1)');

            // Cold standby_town flow: field -> traveling -> resting in town -> quiet resolve -> wake on 'auto'
            await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botCold,
                patch: { directive: 'standby_town', standbyTown: 'Giran' }
            });
            const fieldStandbyState = {
                ...BotLifeState.cachedState(ids.botCold),
                phase: 'cold',
                activity: 'hunting',
                vitals: { hp: 1200, maxHp: 1200, mp: 600, maxMp: 600 },
                spotId: primarySpot.id,
                loc: { ...primarySpot.center },
                adena: 50000
            };
            // NeedsEvaluator reports standby_town, while dead/no_mp/unload still override it
            assert.strictEqual(NeedsEvaluator.evaluate(fieldStandbyState, { now: 100000 })[0].type, 'standby_town');
            assert.strictEqual(NeedsEvaluator.evaluate({ ...fieldStandbyState, activity: 'dead', vitals: { hp: 0, maxHp: 1000, mp: 100, maxMp: 500 } }, { now: 100000 })[0].type, 'recover');

            // BotRoute.trip returns null during standby_town
            assert.strictEqual(BotRoute.trip(null, fieldStandbyState, { activity: 'hunting' }, { spots, currentSpot: primarySpot, timestamp: 100000 }), null);

            const startTravelRes = BackgroundResolver.resolveSolo({
                state: fieldStandbyState,
                spot: primarySpot,
                timestamp: 100000
            });
            assert.strictEqual(startTravelRes.patch.activity, 'traveling');
            assert.strictEqual(startTravelRes.patch.spotId, null);
            assert.strictEqual(startTravelRes.debug.reason, 'clan_standby_town');

            const travelingState = {
                ...fieldStandbyState,
                ...startTravelRes.patch,
                stats: startTravelRes.patch.stats
            };
            const arrivalAt = Number(travelingState.stats.travel.arrivalAt);
            const arrivedRes = BackgroundResolver.resolveSolo({
                state: travelingState,
                spot: null,
                timestamp: arrivalAt + 100
            });
            assert.strictEqual(arrivedRes.patch.activity, 'resting');
            assert.strictEqual(arrivedRes.patch.spotId, null);
            assert.strictEqual(arrivedRes.patch.currentRegion, 'Giran');
            assert.strictEqual(arrivedRes.nextResolveAt, arrivalAt + 100 + ClanBotControlPolicy.STANDBY_RESOLVE_MS);

            // Resting in town stays resting quietly without starting hunting or FaultHold
            const inTownResting = {
                ...travelingState,
                ...arrivedRes.patch,
                vitals: { hp: 1200, maxHp: 1200, mp: 600, maxMp: 600 }
            };
            const holdRes = BackgroundResolver.resolveSolo({
                state: inTownResting,
                spot: null,
                timestamp: arrivalAt + 200000
            });
            assert.strictEqual(holdRes.patch.activity, 'resting');
            assert.strictEqual(holdRes.patch.spotId, null);
            assert.strictEqual(holdRes.debug.reason, 'clan_standby_town');
            assert.strictEqual(holdRes.nextResolveAt, arrivalAt + 200000 + ClanBotControlPolicy.STANDBY_RESOLVE_MS);

            // Cold kernel step & wake when directive switches back to 'auto'
            const standbyKernel = new ColdSimulationKernel({
                resolveSolo: (opts) => BackgroundResolver.resolveSolo(opts),
                now: () => 500000
            });
            standbyKernel.upsert({ state: { ...inTownResting, timing: { nextResolveAt: 500000 }, simulation: { revision: 5 } } });
            assert.strictEqual(standbyKernel.faultedCount?.() || 0, 0);

            // Switching directive to 'auto' wakes resting standby bot immediately
            const autoWakeCold = BackgroundResolver.resolveSolo({
                state: {
                    ...inTownResting,
                    stats: { ...inTownResting.stats, clanControl: { directive: 'auto', standbyTown: 'Giran' } }
                },
                spot: null,
                timestamp: arrivalAt + 250000
            });
            assert.strictEqual(autoWakeCold.patch.activity, 'hunting');
            assert.strictEqual(autoWakeCold.nextResolveAt, arrivalAt + 250000);

            // Priority 2 overrides in cold: clanPartyObjective and clan-owned equipmentPlan override standby_town and farm_spot
            const clanObjectiveState = {
                ...inTownResting,
                stats: {
                    ...inTownResting.stats,
                    clanControl: { directive: 'standby_town', standbyTown: 'Giran' },
                    clanPartyObjective: { status: 'open', clanGoalKey: 'goal_1', priority: 'required' }
                }
            };
            assert.strictEqual(ClanBotControlPolicy.isStandbyTownDirective(clanObjectiveState), false,
                'open clanPartyObjective must override personal standby_town directive');
            const clanPlanState = {
                ...coldFarmState,
                stats: {
                    ...coldFarmState.stats,
                    clanControl: { directive: 'farm_spot', assignedSpotId: secondarySpot.id },
                    equipmentPlan: { status: 'active', clanGoal: { clanId: ids.managedClan, goalKey: 'clan_equip_1' } }
                }
            };
            assert.strictEqual(ClanBotControlPolicy.effectiveAssignedSpot(clanPlanState, spots), null,
                'active clan equipmentPlan must override personal farm_spot directive');

            // Castle siege outranks a personal directive in both shapes the siege code uses:
            // the hot session flags (BotSiege/PlayerSiege) and the cold supply order.
            const siegeHotSession = {
                ...hotSession,
                botSiegeParty: [ids.botHot],
                botSiegeCastleId: 1
            };
            assert.strictEqual(ClanBotControlPolicy.isStandbyTownDirective(siegeHotSession, hotActor), false,
                'an enlisted siege party must override personal standby_town directive');
            const siegeSpotSession = {
                ...hotSession,
                playerSiegeCastle: 1
            };
            assert.strictEqual(ClanBotControlPolicy.effectiveAssignedSpot(siegeSpotSession, spots, hotActor), null,
                'a registered player-led siege must override personal farm_spot directive');
            const supplyOrderSession = { ...hotSession, siegeSupply: { id: 'siege_supply_1', expiresAt: Date.now() + 60000 } };
            assert.strictEqual(ClanBotControlPolicy.effectiveAssignedSpot(supplyOrderSession, spots, hotActor), null,
                'a live siege supply order must override personal farm_spot directive');
            const siegeSupplyState = {
                ...coldFarmState,
                stats: {
                    ...coldFarmState.stats,
                    clanControl: { directive: 'earn_adena' },
                    siegeSupplyPreparation: { id: 'siege_supply_2', expiresAt: Date.now() + 60000 }
                }
            };
            assert.strictEqual(ClanBotControlPolicy.effectiveAssignedSpot(siegeSupplyState, spots), null,
                'a cold siege supply preparation must override personal directives');
            assert.strictEqual(ClanBotControlPolicy.isStandbyTownDirective({
                ...siegeSupplyState,
                stats: { ...siegeSupplyState.stats, clanControl: { directive: 'standby_town', standbyTown: 'Giran' } }
            }), false, 'a cold siege supply preparation must override personal standby_town directive');

            // Hot standby_town flow: field -> BotTownTravel -> town resting -> RestingState holds -> 'auto' wakes
            hotActor.setLocXYZ(primarySpot.center);
            hotSession.plan = 'hunting';
            hotSession.currentSpot = primarySpot;
            await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botHot,
                patch: { directive: 'standby_town', standbyTown: 'Giran' }
            });
            HuntingState.tick(hotSession, hotActor, {}, BotAI);
            assert.strictEqual(hotSession.plan, 'shopping', 'HuntingState must initiate BotTownTravel toward standbyTown');
            assert.strictEqual(hotSession.standbyTravel?.town, 'Giran');

            // While walking to town in ShoppingState, stay moving toward targetTown
            ShoppingState.tick(hotSession, hotActor, {}, BotAI);
            assert.strictEqual(hotSession.plan, 'shopping');

            // Once arrived in Giran, ShoppingState transitions to resting and clears standbyTravel/currentSpot
            hotActor.setLocXYZ({ locX: TownRespawn.towns.giran_town.locX, locY: TownRespawn.towns.giran_town.locY, locZ: TownRespawn.towns.giran_town.locZ });
            hotActor.state.setTowards(false);
            ShoppingState.tick(hotSession, hotActor, {}, BotAI);
            assert.strictEqual(hotSession.plan, 'resting');
            assert.strictEqual(hotSession.currentSpot, null);
            assert.strictEqual(hotSession.standbyTravel, undefined);

            // RestingState keeps bot resting quietly in town even at 100% HP/MP
            RestingState.tick(hotSession, hotActor, {}, BotAI);
            assert.strictEqual(hotSession.plan, 'resting', 'RestingState must hold standby_town bot in town');

            // Priority 2 override in hot: partyCompanion === true + followPlayerSession overrides standby_town
            hotSession.partyCompanion = true;
            hotSession.followPlayerSession = { actor: { fetchIsOnline: () => true, fetchLocX: () => 83400, fetchLocY: () => 148600, fetchLocZ: () => -3400, state: { fetchSeated: () => false } } };
            assert.strictEqual(ClanBotControlPolicy.isStandbyTownDirective(hotSession, hotActor), false,
                'live player partyCompanion must override standby_town');
            RestingState.tick(hotSession, hotActor, {}, BotAI);
            assert.strictEqual(hotSession.plan, 'following', 'companion must resume following player despite standby_town');
            hotSession.partyCompanion = false;
            hotSession.followPlayerSession = null;

            // Switching directive back to 'auto' via updateControl wakes resting hot bot immediately
            hotSession.plan = 'resting';
            hotActor.state.setSeated(true);
            const wakeAutoHot = await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botHot,
                patch: { directive: 'auto' }
            });
            assert.strictEqual(wakeAutoHot.ok, true);
            assert.strictEqual(wakeAutoHot.hotSynced, true);
            assert.strictEqual(hotSession.plan, 'hunting', 'switching back to auto must wake resting standby hot bot into hunting');
            assert.strictEqual(hotActor.state.fetchSeated(), false);

            // 6. Wire / Delta / DB commit survival + kick cleanup
            await ClanBotControlService.updateControl({
                clanId: ids.managedClan,
                characterId: ids.botCold,
                patch: { directive: 'farm_spot', assignedSpotId: secondarySpot.id, standbyTown: 'Aden' }
            });
            const savedCold = BotLifeState.cachedState(ids.botCold);
            const unpacked = ColdStateWire.unpackState(ColdStateWire.packState(savedCold));
            assert.deepStrictEqual(unpacked.stats.clanControl, savedCold.stats.clanControl);
            const applied = ColdStateDelta.apply({ stats: {} }, ColdStateDelta.create({ stats: {} }, savedCold));
            assert.deepStrictEqual(applied.stats.clanControl, savedCold.stats.clanControl);

            const [commitRes] = await ColdSimulationOwner.commitBatch([{
                revision: savedCold.simulation.revision,
                nextState: {
                    ...savedCold,
                    stats: { ...savedCold.stats, clanControl: { directive: 'auto', assignedSpotId: null, standbyTown: null } }
                },
                proposal: { bagChanged: false }
            }], { timestamp: Date.now() });
            assert.strictEqual(commitRes.ok, true);
            const [dbAfterCommit] = await Database.execute([
                'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botCold]
            ]);
            assert.deepStrictEqual(JSON.parse(dbAfterCommit.statsJson).clanControl, savedCold.stats.clanControl,
                'DB preserveClanControlSql must preserve directive/assignedSpotId/standbyTown on worker commit');

            // Kick clears stats.clanControl completely
            await Database.removeCharacterFromClan(ids.botCold, 0);
            const [dbAfterKick] = await Database.execute([
                'SELECT statsJson FROM bot_life_state WHERE characterId = ?', [ids.botCold]
            ]);
            assert.strictEqual(Object.hasOwn(JSON.parse(dbAfterKick.statsJson), 'clanControl'), false);
            assert.strictEqual(Object.hasOwn(BotLifeState.cachedState(ids.botCold).stats, 'clanControl'), false);
        } finally {
            BotAI.stop?.(hotSession);
            BotManager.sessions = BotManager.sessions.filter((entry) => entry !== hotSession);
        }

        console.log('Clan bot stage 3 directives checks passed');
    } finally {
        BotAI.say = originalBotAiSay;
        World.user = originalWorldUsers;
        World.npc = originalWorldNpc;
        SpotService.spots = originalSpotServiceSpots;
        SpotProfiles.reset();
        await Database.close();
        fs.rmSync(isolated.directory, { recursive: true, force: true });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
