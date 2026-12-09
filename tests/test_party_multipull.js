// The party multi-pull ("train"): vanilla no-op guarantees, the `.pull` chat
// surface, the puller role matrix, gather/tag, the safety valves, the delivery
// taunt, crowd-control suppression, the pack-aware target rotation and the hot
// background party gates.
const nativeFixture = require('./helpers/isolatedSocialDatabase')('f1-native-test_party_multipull');
try {
    const assert = require('assert');

    require('../src/Global');
    nativeFixture.assertConfigured(options.default);

    const World = invoke('GameServer/World/World');
    const BotManager = invoke('GameServer/Bot/BotManager');
    const PartyPulling = invoke('GameServer/Bot/AI/PartyPulling');
    const PartyAwareness = invoke('GameServer/Bot/AI/PartyAwareness');
    const PartyCompanionService = invoke('GameServer/Bot/AI/PartyCompanionService');
    const PartyClassTactics = invoke('GameServer/Bot/AI/PartyClassTactics');
    const BotSkillIntent = invoke('GameServer/Bot/AI/BotSkillIntent');
    const BotHuntingVisibility = invoke('GameServer/Bot/AI/BotHuntingVisibility');
    const EffectStore = invoke('GameServer/Effects/EffectStore');
    const Policy = invoke('GameServer/Bot/AI/MultiPull/MultiPullPolicy');
    const MultiPull = invoke('GameServer/Bot/AI/MultiPull/PartyMultiPull');
    const Command = invoke('GameServer/Bot/AI/MultiPull/PartyMultiPullCommand');

    const section = global.options.default.PartyMultiPull;
    const savedSection = { ...section };

    function skill(id, { distance = 600, radius = 0, sourceTarget = 'single' } = {}) {
        return {
            fetchSelfId: () => id,
            fetchName: () => `skill_${id}`,
            fetchPassive: () => false,
            fetchSkillType: () => 'effect',
            fetchTargetKind: () => 'enemy',
            fetchConsumedMp: () => 10,
            fetchConsumedHp: () => 0,
            fetchDistance: () => distance,
            fetchSemantic: () => ({ sourceTarget, radius })
        };
    }

    function actor(id, classId, opts = {}) {
        const state = {
            seated: false,
            hits: false,
            casts: false,
            towards: false,
            fetchSeated() { return this.seated; },
            fetchDead: () => false,
            fetchCombats: () => false,
            fetchHits() { return this.hits; },
            fetchCasts() { return this.casts; },
            fetchTowards() { return this.towards; },
            setHits(value) { this.hits = value; },
            setCasts(value) { this.casts = value; }
        };
        const skills = new Map();
        const moves = [];
        const created = {
            fetchId: () => id,
            fetchName: () => opts.name || `actor_${id}`,
            fetchClassId: () => classId,
            fetchLevel: () => 60,
            fetchLocX: () => opts.x || 0,
            fetchLocY: () => opts.y || 0,
            fetchLocZ: () => 0,
            fetchHp: () => (opts.hp === undefined ? 1000 : opts.hp),
            fetchMaxHp: () => opts.maxHp || 1000,
            fetchMp: () => (opts.mp === undefined ? 500 : opts.mp),
            fetchMaxMp: () => opts.maxMp || 500,
            fetchDestId: () => opts.destId,
            fetchIsOnline: () => true,
            isDead: () => opts.dead === true,
            state,
            moves,
            skillset: {
                skills: [],
                fetchSkill: (selfId) => skills.get(Number(selfId)) || null,
                fetchSkills: () => [...skills.values()]
            },
            select() {},
            unselect() {},
            moveTo(move) { moves.push(move); },
            automation: { abortAll() {} },
            attack: { abortCast() {}, clearTimers() {} },
            learn(...added) {
                added.forEach((entry) => skills.set(Number(entry.fetchSelfId()), entry));
                return created;
            }
        };
        return created;
    }


    function mob(id, x, y, opts = {}) {
        const self = {
            fetchId: () => id,
            fetchSelfId: () => opts.selfId || 20001,
            fetchName: () => `mob_${id}`,
            fetchKind: () => opts.kind || 'Monster',
            fetchAttackable: () => opts.attackable !== false,
            isDead: () => self.dead === true,
            fetchClanName: () => opts.clan || '',
            fetchClanHelpRadius: () => opts.helpRadius || 0,
            fetchHostile: () => false,
            fetchLocX: () => x,
            fetchLocY: () => y,
            fetchLocZ: () => 0,
            fetchDestId: () => self.destId,
            minionBossObjectId: opts.minionBossObjectId || 0,
            dead: opts.dead === true,
            destId: opts.destId,
            aggro(byId) { self.destId = byId; },
            kill() { self.dead = true; }
        };
        return self;
    }

    function session(actorRef, extra = {}) {
        return { actor: actorRef, ...extra };
    }

    function publishParty(sessions) {
        World.user = { sessions, revision: 0 };
        sessions.forEach((member) => {
            member.accountId ||= `multipull_${member.actor.fetchId()}`;
            member.fetchAccountId = () => member.accountId;
            member.actor.session = member;
            World.insertUser(member);
        });
    }

    const savedSessions = BotManager.sessions;
    const savedNpcsInRadius = World.fetchNpcsInRadius;
    const savedSelect = BotHuntingVisibility.select;
    const savedUsable = BotSkillIntent.usable;
    const savedImpairments = EffectStore.impairments;
    const savedProjected = PartyAwareness.findThreatTargetingPartyProjected;

    World.npc = { spawns: [] };
    World.fetchNpcsInRadius = (x, y, radius) => World.npc.spawns.filter((npc) => (
        Math.hypot(npc.fetchLocX() - x, npc.fetchLocY() - y) <= radius
    ));
    // The visibility batch reads geodata; the module only orders candidates.
    BotHuntingVisibility.select = (owner, key, actorRef, candidates) => ({
        candidate: candidates[0] || null,
        pending: false
    });
    // BotSkillIntent.usable needs a real effect store; the tag rules, not the
    // mana bookkeeping, are what this file checks.
    BotSkillIntent.usable = () => true;

    const leaderActor = actor(1, 0, { name: 'Leader' });
    const leaderSession = session(leaderActor);
    const tankActor = actor(2, 4, { name: 'Tank' });
    const tankSession = session(tankActor, { partyCompanion: true, followPlayerSession: leaderSession });
    const healerActor = actor(3, 15, { name: 'Healer' });
    const healerSession = session(healerActor, { partyCompanion: true, followPlayerSession: leaderSession });
    publishParty([leaderSession, tankSession, healerSession]);
    BotManager.sessions = [tankSession, healerSession];

    const settings = { pullMode: 'bot', pullerId: tankActor.fetchId(), pullCount: 3 };
    const generics = {
        casts: [],
        skillExec(callSession, bot, request) { generics.casts.push(request); }
    };
    const botAI = { executeCombat() { generics.casts.push({ id: 0, mode: 'combat' }); } };

    function resetPull() {
        leaderSession.partyPullState = {};
        leaderSession.partyPullRejectedTargets = {};
        generics.casts.length = 0;
        tankActor.moves.length = 0;
        tankActor.state.hits = false;
        tankActor.state.casts = false;
        tankActor.state.towards = false;
    }

    function mobsNear(count, { distance = 120, clan = '', helpRadius = 0, startId = 500 } = {}) {
        const created = [];
        for (let index = 0; index < count; index += 1) {
            created.push(mob(startId + index, distance + (index * 20), 0, { clan, helpRadius }));
        }
        return created;
    }

    // ---- 1. a single-mob pull and a disabled module keep vanilla ---------
    resetPull();
    assert.strictEqual(Policy.canPlayerMultiPull({ pullMode: 'bot', pullCount: 1 }), false,
        'one mob per pull is the vanilla pull');
    assert.strictEqual(Policy.canPlayerMultiPull({ pullMode: 'auto', pullCount: 3 }), false,
        'the auto tank fallback is a vanilla single pull');
    assert.strictEqual(Policy.canPlayerMultiPull({ pullMode: 'leader', pullCount: 3 }), false,
        'a player-driven pull is a vanilla single pull');
    assert.strictEqual(Policy.clampPullCount(9), Policy.config().maxPullCount, 'a count above the ceiling is clamped');
    assert.strictEqual(Policy.clampPullCount('abc'), 1, 'a junk count falls back to one mob');
    assert.strictEqual(Policy.clampPullCount(0), 1, 'zero mobs falls back to one mob');

    assert.strictEqual(MultiPull.tickPuller(tankSession, tankActor, leaderSession,
        { ...settings, pullCount: 1 }, generics, botAI), null,
    'a single-mob pull must leave the vanilla coordinator untouched');
    assert.deepStrictEqual(leaderSession.partyPullState, {}, 'a single-mob pull must not create train state');
    assert.deepStrictEqual(MultiPull.ignoreIds({ targetId: 77 }), [77], 'the vanilla ignore list is one id');
    assert.deepStrictEqual(MultiPull.ignoreIds({}), [], 'no state, no ignored ids');
    const vanillaView = { enabled: true, puller: null, target: null, paused: null, engageable: false, phase: 'return' };
    assert.strictEqual(MultiPull.decorateCurrent(vanillaView, leaderSession, { ...settings, pullCount: 1 }), vanillaView,
        'the vanilla pull view is returned by reference');
    assert.strictEqual(MultiPull.decorateNote('ready', tankSession, { ...settings, pullCount: 1 }), 'ready',
        'a single-mob pull keeps the panel note');
    assert.strictEqual(MultiPull.deliveryTaunt(tankSession, tankActor, leaderSession), null,
        'no train, no delivery taunt');

    section.enabled = false;
    assert.strictEqual(Policy.isEnabled(), false, 'the kill switch is read on every call');
    assert.strictEqual(MultiPull.tickPuller(tankSession, tankActor, leaderSession, settings, generics, botAI), null,
        'a disabled module must not pull a train');
    const controlThreats = [mob(900, 10, 10)];
    assert.strictEqual(MultiPull.filterControlTargets(tankActor, controlThreats), controlThreats,
        'a disabled module returns the control list untouched');
    section.enabled = savedSection.enabled;

    // ---- 2. who may pull a train -----------------------------------------
    const classSettings = { ...settings, pullCount: 3 };
    const classes = { tank: 4, paladin: 5, warlord: 3, raider: 45, destroyer: 46, dreadnought: 89, titan: 113, dagger: 7, archer: 9, mage: 10, healer: 15 };
    const actorOf = (classId) => actor(1000 + classId, classId);
    section.allowPolearmPullers = true;
    for (const key of ['tank', 'paladin', 'warlord', 'raider', 'destroyer', 'dreadnought', 'titan']) {
        assert.strictEqual(Policy.isEligiblePuller(actorOf(classes[key]), { pullCount: 3 }), true,
            `${key} may pull a train while polearms are allowed`);
    }
    for (const key of ['dagger', 'archer', 'mage', 'healer']) {
        assert.strictEqual(Policy.isEligiblePuller(actorOf(classes[key]), { pullCount: 3 }), false,
            `${key} may not pull a train`);
    }
    section.allowPolearmPullers = false;
    for (const key of ['warlord', 'raider', 'destroyer', 'dreadnought', 'titan']) {
        assert.strictEqual(Policy.isEligiblePuller(actorOf(classes[key]), { pullCount: 3 }), false,
            `${key} is excluded by allowPolearmPullers = false`);
    }
    assert.strictEqual(Policy.isEligiblePuller(actorOf(classes.tank), { pullCount: 3 }), true,
        'a tank always pulls');
    assert.strictEqual(Policy.isEligiblePuller(actorOf(classes.dagger), { pullCount: 1 }), true,
        'a single-mob pull keeps the vanilla puller roles');
    assert.strictEqual(Policy.isEligiblePuller(actorOf(classes.archer), { pullCount: 1 }), false,
        'an archer is not a vanilla puller either');
    section.allowPolearmPullers = savedSection.allowPolearmPullers;

    assert.strictEqual(Policy.autoPullerRank(actorOf(classes.tank), classSettings), 0, 'a tank leads the rank');
    assert.strictEqual(Policy.autoPullerRank(actorOf(classes.warlord), classSettings), Policy.POLEARM_RANK,
        'a polearm ranks between a tank and a dagger');
    assert.strictEqual(Policy.autoPullerRank(actorOf(classes.dagger), classSettings), Number.MAX_SAFE_INTEGER,
        'a dagger is filtered out of a train');
    assert.strictEqual(Policy.autoPullerRank(actorOf(classes.tank), { ...settings, pullCount: 1 }), undefined,
        'a single-mob pull keeps the vanilla rank');


    // ---- 3. the `.pull` chat command -------------------------------------
    const replies = [];
    leaderSession.dataSendToMe = (packet) => replies.push(packet);
    const lastReply = () => String(replies[replies.length - 1] || '');

    assert.strictEqual(Command.handleCommand(leaderSession, '.bot'), false, 'another chat command is not ours');

    resetPull();
    PartyCompanionService.updateSettings(leaderSession, { pullMode: 'auto', pullerId: null, pullCount: 1 });
    assert.strictEqual(Command.handleCommand(leaderSession, '.pull 4'), true, '.pull <n> is handled');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullCount, 4, '.pull 4 sets four mobs');
    Command.handleCommand(leaderSession, '.pull 9');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullCount, Policy.config().maxPullCount,
        '.pull 9 is clamped to the configured ceiling');
    Command.handleCommand(leaderSession, '.pull 1');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullCount, 1, '.pull 1 restores the vanilla pull');
    const before = { ...PartyCompanionService.getSettings(leaderSession) };
    Command.handleCommand(leaderSession, '.pull 0');
    assert.deepStrictEqual({ ...PartyCompanionService.getSettings(leaderSession) }, before, '.pull 0 changes nothing');
    Command.handleCommand(leaderSession, '.pull nonsense');
    assert.deepStrictEqual({ ...PartyCompanionService.getSettings(leaderSession) }, before, '.pull nonsense changes nothing');

    Command.handleCommand(leaderSession, '.pull Tank 3');
    const assigned = PartyCompanionService.getSettings(leaderSession);
    assert.strictEqual(assigned.pullMode, 'bot', '.pull <name> assigns a bot puller');
    assert.strictEqual(assigned.pullCount, 3, '.pull <name> <n> sets the count');
    assert.strictEqual(Number(assigned.pullerId), tankActor.fetchId(), 'the named companion is the puller');
    assert.strictEqual(tankSession.partyPuller, true, 'the puller flag follows the order');

    Command.handleCommand(leaderSession, '.pull Tank 3');
    resetPull();
    const daggerActor = actor(4, 7, { name: 'Dagger' });
    const daggerSession = session(daggerActor, { partyCompanion: true, followPlayerSession: leaderSession });
    publishParty([leaderSession, tankSession, healerSession, daggerSession]);
    BotManager.sessions = [tankSession, healerSession, daggerSession];
    const pullerBefore = PartyCompanionService.getSettings(leaderSession).pullerId;
    Command.handleCommand(leaderSession, '.pull Dagger 3');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullerId, pullerBefore,
        'a dagger cannot be ordered to pull a train');
    Command.handleCommand(leaderSession, '.pull Dagger 1');
    assert.strictEqual(Number(PartyCompanionService.getSettings(leaderSession).pullerId), daggerActor.fetchId(),
        'a dagger may still pull one mob');
    publishParty([leaderSession, tankSession, healerSession]);
    BotManager.sessions = [tankSession, healerSession];

    Command.handleCommand(leaderSession, '.pull off');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullMode, 'off', '.pull off stops the puller');
    Command.handleCommand(leaderSession, '.pull leader');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullMode, 'leader', '.pull leader hands it to the player');
    Command.handleCommand(leaderSession, '.pull auto');
    assert.strictEqual(PartyCompanionService.getSettings(leaderSession).pullMode, 'auto', '.pull auto restores the fallback');
    Command.handleCommand(leaderSession, '.pull status');
    assert.ok(replies.length > 0, 'every command answers the player');

    const emptyLeader = session(actor(99, 0, { name: 'Solo' }));
    emptyLeader.dataSendToMe = () => {};
    publishParty([emptyLeader]);
    BotManager.sessions = [];
    assert.strictEqual(Command.handleCommand(emptyLeader, '.pull 3'), true, 'a party without companions is answered');
    assert.strictEqual(PartyCompanionService.getSettings(emptyLeader).pullCount, 1, 'an empty party keeps one mob per pull');
    publishParty([leaderSession, tankSession, healerSession]);
    BotManager.sessions = [tankSession, healerSession];


    // ---- 4. gathering: Aggression tags, delivery, engage ----------------
    World.npc.spawns = mobsNear(3, { distance: 120 });
    const gatherMobs = [...World.npc.spawns];
    tankActor.learn(skill(28, { distance: 600 }));
    section.allowProvoke = false;
    resetPull();
    PartyCompanionService.updateSettings(leaderSession, { pullMode: 'bot', pullerId: tankActor.fetchId(), pullCount: 3 });

    function gatherUntilEngage(maxSteps = 24) {
        const actions = [];
        for (let step = 0; step < maxSteps; step += 1) {
            if (leaderSession.partyPullState.multi?.phase === 'engage') break;
            const castsBefore = generics.casts.length;
            const result = MultiPull.tickPuller(tankSession, tankActor, leaderSession, settings, generics, botAI);
            actions.push(result?.action || leaderSession.partyPullState.multi?.phase || 'none');
            if (generics.casts.length > castsBefore) {
                const request = generics.casts[generics.casts.length - 1];
                gatherMobs.find((npc) => npc.fetchId() === request.id)?.aggro(tankActor.fetchId());
            }
        }
        return actions;
    }

    const gatherActions = gatherUntilEngage();
    assert.ok(gatherActions.includes('multi_pull_aggression'), `a tank tags with Aggression (${gatherActions.join(',')})`);
    const firstCast = generics.casts.find((request) => request.selfId === 28);
    assert.ok(firstCast, 'Aggression is the tag skill');
    assert.strictEqual(firstCast.ctrl, true, 'a tag is a controlled cast');
    assert.ok(gatherMobs.some((npc) => npc.fetchId() === firstCast.id), 'Aggression is cast on a mob of the pack');

    const train = leaderSession.partyPullState;
    assert.strictEqual(train.multi.targetIds.length, 3, 'the train gathers the requested number of mobs');
    assert.strictEqual(train.phase, 'engage', 'a full pack is delivered and handed to the vanilla engage');
    assert.strictEqual(train.multi.phase, 'engage', 'the train sub-phase follows the delivery');
    assert.ok(MultiPull.ignoreIds(train, tankActor.fetchId()).length >= 3, 'every mob of the pack is ignored as a threat');
    assert.ok(MultiPull.packMobs(leaderSession, tankActor.fetchId()).length >= 3, 'the pack is visible to the module');

    const engaged = PartyPulling.current(leaderSession, settings);
    assert.strictEqual(engaged.enabled, true, 'the vanilla coordinator reports the train');
    assert.strictEqual(engaged.gatherSubPhase, 'engage', 'the vanilla pull view carries the train sub-phase');
    assert.strictEqual(engaged.gatheredIds.length, 3, 'the vanilla pull view lists the whole pack');
    assert.strictEqual(engaged.pullCount, 3, 'the vanilla pull view carries the train size');
    assert.strictEqual(engaged.phase, 'engage', 'the vanilla phase names are untouched');

    // ---- 5. cluster scoring: never pull wider than the train ------------
    resetPull();
    const socialPack = mobsNear(4, { distance: 800, clan: 'pack', helpRadius: 400, startId: 700 });
    World.npc.spawns = socialPack;
    const smallTrain = MultiPull.tickPuller(tankSession, tankActor, leaderSession,
        { ...settings, pullCount: 2 }, generics, botAI);
    assert.strictEqual(smallTrain, null, 'a social group wider than the train is not a candidate');
    assert.strictEqual(leaderSession.partyPullState.multi, undefined, 'no train is opened on an overpull');
    const wideTrain = MultiPull.tickPuller(tankSession, tankActor, leaderSession,
        { ...settings, pullCount: 4 }, generics, botAI);
    assert.strictEqual(wideTrain.action, 'multi_pull_approach', 'a group that fits the train is walked up to');
    assert.strictEqual(leaderSession.partyPullState.multi.pullCount, 4, 'the train keeps the requested size');
    assert.strictEqual(Number(leaderSession.partyPullState.multi.pendingId), 700,
        'the whole social group is worth a train');

    // ---- 6. Provoke: only when its whole aura fits ----------------------
    const warlordActor = actor(60, 3, { name: 'Warlord' });
    const warlordSession = session(warlordActor, { partyCompanion: true, followPlayerSession: leaderSession });
    warlordActor.learn(skill(286, { distance: -1, radius: 900, sourceTarget: 'aura' }), skill(28, { distance: 600 }));
    section.allowProvoke = true;
    resetPull();
    World.npc.spawns = mobsNear(3, { distance: 300, startId: 800 });
    generics.casts.length = 0;
    const provoke = MultiPull.tickPuller(warlordSession, warlordActor, leaderSession, settings, generics, botAI);
    assert.strictEqual(provoke.action, 'multi_pull_provoke', 'a Warlord opens with Provoke when the aura fits');
    assert.deepStrictEqual(generics.casts[0], { id: warlordActor.fetchId(), selfId: 286, ctrl: true },
        'an aura taunt is cast on the caster');

    resetPull();
    World.npc.spawns = mobsNear(4, { distance: 300, startId: 820 });
    generics.casts.length = 0;
    const overfull = MultiPull.tickPuller(warlordSession, warlordActor, leaderSession, settings, generics, botAI);
    assert.strictEqual(overfull.action, 'multi_pull_aggression', 'an aura wider than the train falls back to one taunt');
    assert.strictEqual(generics.casts[0].selfId, 28, 'the fallback is a single-target Aggression');

    resetPull();
    const raidMinion = mob(850, 320, 0, { minionBossObjectId: 4242 });
    World.npc.spawns = [...mobsNear(2, { distance: 300, startId: 860 }), raidMinion];
    generics.casts.length = 0;
    const nearRaid = MultiPull.tickPuller(warlordSession, warlordActor, leaderSession, settings, generics, botAI);
    assert.strictEqual(nearRaid.action, 'multi_pull_aggression', 'a raid entity inside the aura forbids Provoke');

    resetPull();
    section.allowProvoke = false;
    World.npc.spawns = mobsNear(3, { distance: 300, startId: 880 });
    generics.casts.length = 0;
    const noProvoke = MultiPull.tickPuller(warlordSession, warlordActor, leaderSession, settings, generics, botAI);
    assert.strictEqual(noProvoke.action, 'multi_pull_aggression', 'allowProvoke = false keeps the single taunt');
    section.allowProvoke = savedSection.allowProvoke;


    // ---- 7. the safety valves deliver instead of overpulling -------------
    function farMobs(startId) {
        return [mob(startId, 2100, 0), mob(startId + 1, 2120, 0), mob(startId + 2, 2140, 0)];
    }

    function valveReason(pullerSession, pullerActor) {
        resetPull();
        World.npc.spawns = farMobs(900);
        pullerActor.learn(skill(28, { distance: 600 }));
        const result = MultiPull.tickPuller(pullerSession, pullerActor, leaderSession, settings, generics, botAI);
        return {
            reason: leaderSession.partyPullState.multi?.deliverReason || null,
            action: result?.action || null
        };
    }

    const farPuller = actor(70, 4, { name: 'FarTank', x: 2000 });
    const farSession = session(farPuller, { partyCompanion: true, followPlayerSession: leaderSession });
    const weakPuller = actor(71, 4, { name: 'WeakTank', x: 2000, hp: 100, maxHp: 1000 });
    const weakSession = session(weakPuller, { partyCompanion: true, followPlayerSession: leaderSession });

    resetPull();
    World.npc.spawns = farMobs(900);
    farPuller.learn(skill(28, { distance: 600 }));
    MultiPull.tickPuller(farSession, farPuller, leaderSession, settings, generics, botAI);
    leaderSession.partyPullState.multi.gatherStartedAt = Date.now() - 60000;
    const timedOut = MultiPull.tickPuller(farSession, farPuller, leaderSession, settings, generics, botAI);
    assert.strictEqual(leaderSession.partyPullState.multi.deliverReason, 'gather_timeout',
        'a train that takes too long is delivered as it is');
    assert.strictEqual(timedOut.action, 'multi_pull_return', 'the puller walks the pack home');

    const lowHp = valveReason(weakSession, weakPuller);
    assert.strictEqual(lowHp.reason, 'puller_low_hp', 'a wounded puller turns back');
    assert.strictEqual(lowHp.action, 'multi_pull_return', 'the wounded puller returns to the camp');

    const lowMpHealer = actor(72, 15, { name: 'DryHealer', mp: 10 });
    const lowMpHealerSession = session(lowMpHealer, { partyCompanion: true, followPlayerSession: leaderSession });
    publishParty([leaderSession, lowMpHealerSession, tankSession, healerSession, farSession]);
    const lowMp = valveReason(farSession, farPuller);
    assert.strictEqual(lowMp.reason, 'healer_low_mp', 'a healer out of mana stops the train');
    publishParty([leaderSession, tankSession, healerSession]);

    EffectStore.impairments = () => ({ disabled: false, rooted: true });
    const rooted = valveReason(farSession, farPuller);
    assert.strictEqual(rooted.reason, 'puller_impaired', 'a rooted puller delivers what it has');
    EffectStore.impairments = savedImpairments;

    const outsider = mob(980, 900, 0);
    PartyAwareness.findThreatTargetingPartyProjected = () => ({ actor: outsider, targetId: leaderActor.fetchId() });
    const added = valveReason(farSession, farPuller);
    assert.strictEqual(added.reason, 'add_in_camp', 'a mob already fighting the camp ends the gather');
    PartyAwareness.findThreatTargetingPartyProjected = savedProjected;

    // ---- 8. the tank takes the delivered pack ----------------------------
    resetPull();
    const delivered = [mob(1001, 100, 0), mob(1002, 120, 0), mob(1003, 140, 0)];
    World.npc.spawns = delivered;
    delivered.forEach((npc) => npc.aggro(tankActor.fetchId()));
    leaderSession.partyPullState = {
        targetId: 1001,
        pullerId: tankActor.fetchId(),
        source: 'bot',
        phase: 'engage',
        multi: { active: true, phase: 'engage', targetIds: [1001, 1002, 1003], pullCount: 3, deliveredTauntDone: false }
    };
    tankActor.learn(skill(18, { radius: 200, sourceTarget: 'aura' }));
    const massTaunt = MultiPull.deliveryTaunt(tankSession, tankActor, leaderSession);
    assert.ok(massTaunt, 'a delivered pack is taunted off the puller');
    assert.strictEqual(massTaunt.skill.fetchSelfId(), 18, 'Hate Aura takes the whole pack');
    assert.strictEqual(massTaunt.target, tankActor, 'the aura taunt is centred on the tank');
    assert.strictEqual(MultiPull.deliveryTaunt(tankSession, tankActor, leaderSession), null,
        'the delivery taunt runs once per pack');

    const plainTank = actor(80, 4, { name: 'PlainTank' });
    const plainSession = session(plainTank, { partyCompanion: true, followPlayerSession: leaderSession });
    plainTank.learn(skill(28, { distance: 600 }));
    leaderSession.partyPullState.multi.deliveredTauntDone = false;
    const singleTaunt = MultiPull.deliveryTaunt(plainSession, plainTank, leaderSession);
    assert.strictEqual(singleTaunt.skill.fetchSelfId(), 28, 'without Hate Aura one Aggression pulls a mob off');
    assert.ok(delivered.some((npc) => npc.fetchId() === singleTaunt.target.fetchId()), 'Aggression targets a pack mob');


    // ---- 9. crowd control leaves the delivered pack alone ----------------
    resetPull();
    const ccPack = [mob(1201, 100, 0), mob(1202, 120, 0)];
    World.npc.spawns = ccPack;
    ccPack.forEach((npc) => npc.aggro(tankActor.fetchId()));
    leaderSession.partyPullState = {
        targetId: 1201,
        pullerId: tankActor.fetchId(),
        source: 'bot',
        phase: 'engage',
        multi: { active: true, phase: 'engage', targetIds: [1201, 1202], pullCount: 2 }
    };
    const stranger = mob(1299, 400, 0);
    const pursuer = mob(1298, 420, 0, { destId: tankActor.fetchId() });
    const kept = MultiPull.filterControlTargets(tankActor, [ccPack[0], stranger, pursuer, ccPack[1]]);
    assert.deepStrictEqual(kept.map((npc) => npc.fetchId()), [1299],
        'only a mob outside the train stays a control target');
    const defenseList = [ccPack[0], ccPack[1]];
    assert.strictEqual(MultiPull.filterControlTargets(tankActor, defenseList, { selfDefense: true }), defenseList,
        'self-defense control is never filtered');
    const mageActor = actor(90, 10, { name: 'Mage' });
    const mageSession = session(mageActor, { partyCompanion: true, followPlayerSession: leaderSession });
    mageActor.session = mageSession;
    assert.strictEqual(PartyClassTactics.supportCrowdControl(mageActor, [ccPack[0], ccPack[1]]), null,
        'a mage does not sleep a mob that is being delivered');

    // ---- 10. a dead mob of the pack does not end the train ---------------
    resetPull();
    const rotationPack = [mob(1301, 100, 0), mob(1302, 120, 0), mob(1303, 140, 0)];
    World.npc.spawns = rotationPack;
    rotationPack.forEach((npc) => npc.aggro(tankActor.fetchId()));
    leaderSession.partyPullState = {
        targetId: 1301,
        pullerId: tankActor.fetchId(),
        source: 'bot',
        phase: 'engage',
        multi: { active: true, phase: 'engage', targetIds: [1301, 1302, 1303], pullCount: 3 }
    };
    rotationPack[0].kill();
    const rotated = PartyPulling.current(leaderSession, settings);
    assert.strictEqual(Number(rotated.target.fetchId()), 1302, 'the next living mob becomes the shared target');
    assert.strictEqual(leaderSession.partyPullState.multi.active, true, 'the train survives the first kill');
    assert.deepStrictEqual(leaderSession.partyPullState.multi.targetIds, [1302, 1303],
        'the dead mob leaves the pack');
    rotationPack[1].kill();
    const stillRunning = PartyPulling.current(leaderSession, settings);
    assert.strictEqual(Number(stillRunning.target.fetchId()), 1303, 'the train keeps the last living mob');
    rotationPack[2].kill();
    const finished = PartyPulling.current(leaderSession, settings);
    assert.strictEqual(finished.target, null, 'a finished pack ends the pull');
    assert.deepStrictEqual(leaderSession.partyPullState, {}, 'the vanilla reset runs once the whole pack is dead');

    // ---- 11. hot background party gates ----------------------------------
    resetPull();
    const bgParty = { partyId: 'bg-1', stats: { objective: {} } };
    const bgContext = (over = {}) => ({
        party: bgParty,
        members: [leaderSession, tankSession, healerSession],
        owner: leaderSession,
        raidObjective: false,
        radius: 1800,
        now: Date.now(),
        ...over
    });
    section.backgroundPartyEnabled = false;
    assert.strictEqual(MultiPull.tickBackgroundParty(tankSession, tankActor, generics, botAI, bgContext()), false,
        'the background train is opt-in');
    section.backgroundPartyEnabled = true;
    assert.strictEqual(MultiPull.tickBackgroundParty(tankSession, tankActor, generics, botAI,
        bgContext({ raidObjective: true })), false, 'a raid objective is not a train');
    assert.strictEqual(MultiPull.tickBackgroundParty(tankSession, tankActor, generics, botAI,
        bgContext({ party: { partyId: 'bg-2', stats: { objective: { sourceKind: 'raid' } } } })), false,
    'a raid party never pulls a train');
    assert.strictEqual(MultiPull.tickBackgroundParty(tankSession, tankActor, generics, botAI,
        bgContext({ members: [leaderSession, tankSession] })), false, 'a party of two cannot hold a train');
    assert.strictEqual(MultiPull.tickBackgroundParty(tankSession, tankActor, generics, botAI,
        bgContext({ owner: { actor: tankActor, backgroundPartyRecovery: 'bg-1' } })), false,
    'a resting party does not start a train');

    World.npc.spawns = [mob(1401, 100, 0), mob(1402, 130, 0), mob(1403, 160, 0)];
    tankSession.multiPullState = undefined;
    const backgroundStarted = MultiPull.tickBackgroundParty(tankSession, tankActor, generics, botAI, bgContext());
    assert.strictEqual(backgroundStarted, true, 'a healthy background party starts a train');
    assert.strictEqual(tankSession.multiPullState.active, true, 'the background pack lives on the puller session');
    assert.strictEqual(tankSession.multiPullState.phase, 'gather', 'the background train starts gathering');
    section.backgroundPartyEnabled = savedSection.backgroundPartyEnabled;

    console.info('party multi-pull tests passed');
} finally {
    if (typeof BotManager !== 'undefined' && BotManager.sessions) BotManager.sessions = savedSessions;
    if (typeof World !== 'undefined') {
        World.fetchNpcsInRadius = savedNpcsInRadius;
        World.npc = { spawns: [] };
    }
    if (typeof BotHuntingVisibility !== 'undefined') BotHuntingVisibility.select = savedSelect;
    if (typeof BotSkillIntent !== 'undefined') BotSkillIntent.usable = savedUsable;
    if (typeof EffectStore !== 'undefined') EffectStore.impairments = savedImpairments;
    if (typeof PartyAwareness !== 'undefined') PartyAwareness.findThreatTargetingPartyProjected = savedProjected;
    if (typeof section !== 'undefined') Object.assign(section, savedSection);
    require('node:fs').rmSync(nativeFixture.directory, { recursive: true, force: true });
}

