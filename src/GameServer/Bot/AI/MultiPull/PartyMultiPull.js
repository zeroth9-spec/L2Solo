// The party multi-pull ("train"): a puller gathers several mobs at once and
// brings them back to the camp, where the tank takes the pack off the puller
// and the support line does not waste its control on mobs that are being
// delivered. Everything lives here; the upstream files keep one-line hooks.
//
// Vanilla stays untouched: with the module disabled, with `pullCount = 1`, or
// with a single-mob pull already running, every export answers what the vanilla
// code would have answered (`null`, the same array, the same object).
//
// The vanilla phase names are kept (`state.phase` stays approach/aggro/return/
// engage): five upstream checks test that list by value, and the sub-phase of a
// train lives in `state.multi.phase` (gather/deliver/engage) instead.
// World is resolved lazily: this module sits inside World's own load chain (the
// companion bypass reaches it), so a top-level capture can hand back a
// half-built module. `invoke` is a Map lookup, so a call costs nothing.
function world() {
    return invoke('GameServer/World/World');
}
const BotRoles = invoke('GameServer/Bot/AI/BotRoles');
const PartyAwareness = invoke('GameServer/Bot/AI/PartyAwareness');
const BotRaidSafety = invoke('GameServer/Bot/AI/BotRaidSafety');
const BotSkillIntent = invoke('GameServer/Bot/AI/BotSkillIntent');
const BotPartyChat = invoke('GameServer/Bot/AI/BotPartyChat');
const SpotService = invoke('GameServer/Bot/AI/SpotService');
const EffectStore = invoke('GameServer/Effects/EffectStore');
const NpcObjectIndex = require('../../../World/NpcObjectIndex');
const Policy = invoke('GameServer/Bot/AI/MultiPull/MultiPullPolicy');

// The distances of the vanilla coordinator (PartyPulling): a train is the same
// walk, so a puller must approach, contact and deliver at the same radii.
const PULL_SEARCH_RADIUS = 2200;
const PULL_CONTACT_DISTANCE = 260;
const PULL_RETURN_DISTANCE = 180;
const PULL_ABANDON_DISTANCE = 5000;
// A tag that never turns the mob onto the puller is a failed tag, not a train.
const TAG_TIMEOUT_MS = 8000;
// Provoke's aura radius/2 is the tolerance of its "does it all fit" check.
const PACK_MOVE_DRIFT = 200;
// Hate Aura (18, a 200 aura taunt), Aggression (28, a single 400-800 taunt)
// and Provoke (286, the Warlord/Destroyer 500-900 aggro aura).
const HATE_AURA_ID = 18;
const AGGRESSION_ID = 28;
const PROVOKE_ID = 286;
const NOTE_LIMIT = 32;

function point(actor) {
    return {
        locX: Number(actor?.fetchLocX?.() || 0),
        locY: Number(actor?.fetchLocY?.() || 0),
        locZ: Number(actor?.fetchLocZ?.() || 0)
    };
}

function distance2d(a, b) {
    const dx = Number(a?.locX || 0) - Number(b?.locX || 0);
    const dy = Number(a?.locY || 0) - Number(b?.locY || 0);
    return Math.sqrt((dx * dx) + (dy * dy));
}

function ratio(value, max) {
    return Number(value || 0) / Math.max(1, Number(max || 1));
}

function npcById(id) {
    const numeric = Number(id || 0);
    if (!numeric) return null;
    return NpcObjectIndex.find(world(), numeric);
}

function aliveNpc(npc) {
    if (!npc) return false;
    return npc.isDead?.() !== true && npc.fetchAttackable?.() === true
        && !BotRaidSafety.isProtectedRaidEntity(npc);
}

function learnSkill(actor, id) {
    return actor?.skillset?.fetchSkill?.(id) || null;
}

function skillRadius(skill) {
    const semantic = skill?.fetchSemantic?.() || {};
    const radius = Number(semantic.radius);
    return Number.isFinite(radius) && radius > 0 ? radius : 0;
}

function pullState(leaderSession) {
    if (!leaderSession) return {};
    if (!leaderSession.partyPullState) leaderSession.partyPullState = {};
    return leaderSession.partyPullState;
}

function multiState(leaderSession) {
    const multi = pullState(leaderSession).multi;
    return multi && multi.active === true && multi.background !== true ? multi : null;
}

// Is a train running for this leader? A caller that must not disturb one asks
// this before it acts (the control filter and the delivery taunt do).
function isGathering(leaderSession) {
    return !!multiState(leaderSession);
}

// The mobs of the train as the world sees them now: the ids this pull tagged,
// plus every live mob already chasing the puller (a social add or a mob that
// aggroed on its own belongs to the same delivery).
function packMobs(leaderSession, pullerId) {
    const state = pullState(leaderSession);
    const multi = state.multi;
    if (!multi || multi.active !== true) return [];
    const ids = new Set();
    [state.targetId, ...(multi.targetIds || [])].forEach((id) => {
        const numeric = Number(id || 0);
        if (numeric) ids.add(numeric);
    });
    const found = [];
    ids.forEach((id) => {
        const npc = npcById(id);
        if (aliveNpc(npc)) found.push(npc);
    });
    const puller = Number(pullerId || state.pullerId || 0);
    if (puller) {
        (world().npc?.spawns || []).forEach((npc) => {
            if (!aliveNpc(npc)) return;
            if (Number(npc.fetchDestId?.() || 0) !== puller) return;
            if (found.includes(npc)) return;
            found.push(npc);
        });
    }
    return found;
}

// The mob ids of a running train for the vanilla combat-state readers: the
// shared target plus the rest of the pack and everything already chasing the
// puller. With no train this is exactly the vanilla one-element answer, so
// `PartyCombatState` keeps its old behaviour for a single pull.
function ignoreIds(state, pullerId) {
    const multi = state?.multi;
    if (!multi || multi.active !== true || multi.background === true) {
        return state?.targetId ? [state.targetId] : [];
    }
    const ids = new Set();
    [state.targetId, ...(multi.targetIds || [])].forEach((id) => {
        const numeric = Number(id || 0);
        if (numeric) ids.add(numeric);
    });
    const puller = Number(pullerId || state.pullerId || 0);
    if (puller) {
        (world().npc?.spawns || []).forEach((npc) => {
            if (Number(npc?.fetchDestId?.() || 0) !== puller) return;
            if (!aliveNpc(npc)) return;
            ids.add(Number(npc.fetchId()));
        });
    }
    return [...ids];
}

// The train survives the death of the mob the party is fighting: the shared
// target moves to the next living mob of the pack, and the vanilla state is
// dropped only when the whole pack is gone (or the leader relocated, which no
// pull survives). `null` tells the vanilla reset to run.
function rotateTarget(leaderSession, lostTarget = null) {
    const state = pullState(leaderSession);
    const multi = state.multi;
    if (!multi || multi.active !== true) return null;
    const leader = leaderSession?.actor;
    if (lostTarget && leader && distance2d(point(leader), point(lostTarget)) > PULL_ABANDON_DISTANCE) {
        multi.active = false;
        return null;
    }
    const camp = point(leader);
    const living = packMobs(leaderSession, state.pullerId)
        .filter((npc) => distance2d(camp, point(npc)) <= PULL_ABANDON_DISTANCE)
        .sort((a, b) => distance2d(camp, point(a)) - distance2d(camp, point(b)));
    if (living.length === 0) {
        multi.active = false;
        return null;
    }
    state.targetId = living[0].fetchId();
    multi.targetIds = living.map((npc) => npc.fetchId()).filter(Boolean);
    multi.pendingId = null;
    return living[0];
}

// Server-stepped movement, the vanilla `PartyPulling.moveTo` without its
// route-search bookkeeping: one route is kept until it stops or the
// destination drifts.
function moveToward(session, bot, holder, destination) {
    if (session.stuckTicks) {
        session.stuckTicks = 0;
        session.lastStuckSampleAt = Date.now();
    }
    const to = point(destination);
    if (holder.moveTarget && distance2d(holder.moveTarget, to) <= PACK_MOVE_DRIFT
        && (bot.state?.fetchTowards?.() || session.moveTimer)) {
        return { started: false };
    }
    holder.movePhase = 'multiPull';
    holder.moveTarget = to;
    bot.moveTo({ from: point(bot), to });
    return { started: true };
}

function clearMove(holder) {
    delete holder.movePhase;
    delete holder.moveTarget;
}

function stopPullerActions(session, bot) {
    bot.attack?.abortCast?.(session, bot);
    bot.attack?.clearTimers?.();
    bot.state?.setHits?.(false);
    bot.state?.setCasts?.(false);
    bot.automation?.abortAll?.(bot);
}

function actionInFlight(bot) {
    return !!(bot?.state?.fetchTowards?.() || bot?.state?.fetchHits?.() || bot?.state?.fetchCasts?.());
}

function learnTaunt(actor, id) {
    const skill = learnSkill(actor, id);
    return skill && BotSkillIntent.usable(actor, skill, 0.08) ? skill : null;
}

// Situations in which the vanilla coordinator pauses or cancels a pull. A
// train never overrides them: before it starts it lets the vanilla code answer
// (returning null), and once it is running it delivers what it has.
function pullBlocked(leaderSession, bot) {
    if (leaderSession?.actor?.isDead?.()) return 'party_revival';
    if (leaderSession?.partyPullState?.type === 'raid' || leaderSession?.partyRaidEngagement) return 'raid';
    if (invoke('GameServer/Bot/AI/PartyCompanionService').regroupActive(leaderSession)) return 'party_regrouping';
    if (bot?.state?.fetchSeated?.() === true) return 'party_recovering';
    if (PartyAwareness.partySessions(leaderSession, { includeDead: true })
        .some((memberSession) => memberSession.actor?.isDead?.() === true)) return 'party_revival';
    return null;
}

function healerMpRatio(leaderSession) {
    const healer = PartyAwareness.partySessions(leaderSession)
        .map((memberSession) => memberSession.actor)
        .find((actor) => actor && BotRoles.inferRole(actor) === 'healer');
    if (!healer) return 1;
    return ratio(healer.fetchMp?.(), healer.fetchMaxMp?.());
}

// A mob already fighting the camp is a fight, not a pull. Mobs that belong to
// this train are not adds; the check is the same projection the vanilla
// coordinator makes.
function addInCamp(leaderSession, state) {
    const threat = PartyAwareness.findThreatTargetingPartyProjected(leaderSession);
    const id = Number(threat?.actor?.fetchId?.() || 0);
    if (!id) return null;
    if (id === Number(state.targetId || 0)) return null;
    if ((state.multi?.targetIds || []).some((held) => Number(held) === id)) return null;
    const puller = Number(state.pullerId || 0);
    if (puller && Number(threat.targetId || 0) === puller) return null;
    return threat.actor;
}

// Why the train must be delivered now, or null while it may still grow.
function safetyValve(leaderSession, bot, state, now) {
    const cfg = Policy.config();
    const multi = state.multi || {};
    const pullCount = Policy.clampPullCount(multi.pullCount);
    const blocked = pullBlocked(leaderSession, bot);
    if (blocked) return blocked;
    if (packMobs(leaderSession, state.pullerId).length >= pullCount) return 'pack_full';
    if (ratio(bot.fetchHp?.(), bot.fetchMaxHp?.()) < cfg.minPullerHpRatio) return 'puller_low_hp';
    const impairments = EffectStore.impairments(bot);
    if (impairments.disabled || impairments.rooted) return 'puller_impaired';
    if (now - Number(multi.gatherStartedAt || now) > cfg.maxGatherMs) return 'gather_timeout';
    if (healerMpRatio(leaderSession) < cfg.minHealerMpRatio) return 'healer_low_mp';
    if (addInCamp(leaderSession, state)) return 'add_in_camp';
    return null;
}

// The mobs worth adding to a train, best first: a compact cluster that fills
// the free slots without overflowing them. A pull wider than the free slots
// plus one (a social group already larger than the train) is not a candidate:
// the camp would be overrun by exactly what this module exists to bound.
function gatherCandidates(bot, campActor, remaining, { now = Date.now(), excluded = new Set(), rejected = {} } = {}) {
    if (!campActor) return [];
    const camp = point(campActor);
    const origin = point(bot);
    const nearby = world().fetchNpcsInRadius(origin.locX, origin.locY, PULL_SEARCH_RADIUS);
    const pack = SpotService.idlePack(nearby);
    const ranked = [];
    for (const npc of nearby) {
        if (!aliveNpc(npc)) continue;
        if (npc.fetchDestId?.()) continue;
        const id = Number(npc.fetchId());
        if (excluded.has(id)) continue;
        if (Number(rejected[id] || 0) > now) continue;
        if (distance2d(origin, point(npc)) > PULL_SEARCH_RADIUS) continue;
        const size = SpotService.livePull(npc, pack);
        if (size > remaining + 1) continue;
        const score = Math.round(600 + (Math.max(1, size) - 1) * 180
            - distance2d(camp, point(npc)) / 6 - distance2d(origin, point(npc)) / 12);
        ranked.push({ target: npc, score, size, reasons: [`pack:${size}`] });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked;
}

// Provoke (286) is a 500-900 aggro aura: it pulls every hostile in it at once.
// It is therefore used only when every idle attackable mob in the aura still
// fits the train, and never when a raid entity stands inside it. The mob that
// is already selected holds one slot (`remaining` excludes it), so the aura may
// hold the free slots plus that one mob: the whole train in a single cast.
function provokeFits(bot, skill, remaining) {
    const radius = skillRadius(skill);
    if (radius <= 0) return false;
    const origin = point(bot);
    const inAura = world().fetchNpcsInRadius(origin.locX, origin.locY, radius)
        .filter((npc) => npc.fetchAttackable?.() === true && npc.isDead?.() !== true)
        .filter((npc) => distance2d(origin, point(npc)) <= radius);
    if (inAura.some((npc) => BotRaidSafety.isProtectedRaidEntity(npc))) return false;
    const idle = inAura.filter((npc) => !npc.fetchDestId?.());
    return idle.length > 0 && idle.length <= remaining + 1;
}

// How to turn one mob onto the puller, cheapest first: the Warlord's aura
// (several at once, inside its strict fit), the single-mob Aggression, and
// otherwise the vanilla opening hit once the puller stands next to it.
function tagDecision(bot, npc, remaining) {
    const cfg = Policy.config();
    if (cfg.allowProvoke && remaining >= 2) {
        const provoke = learnTaunt(bot, PROVOKE_ID);
        if (provoke && provokeFits(bot, provoke, remaining)) {
            return { skill: provoke, reason: 'multi_pull_provoke' };
        }
    }
    const aggression = learnTaunt(bot, AGGRESSION_ID);
    if (aggression) return { skill: aggression, reason: 'multi_pull_aggression' };
    return null;
}

function announceTrain(session, key, templates) {
    if (!session) return;
    try {
        BotPartyChat.announce(session, { priority: 'coordination', key, templates });
    } catch {
        // Party chat is cosmetic: a missing chat state must never fail a pull.
    }
}

// Open a train on the best cluster near the puller. `false` means "no cluster
// fits the count": the vanilla single-pull selection keeps that tick.
function startGather(leaderSession, bot, settings, now) {
    const pullCount = Policy.clampPullCount(settings?.pullCount);
    const state = pullState(leaderSession);
    const excluded = new Set();
    [state.targetId, ...(state.multi?.targetIds || [])].forEach((id) => {
        const numeric = Number(id || 0);
        if (numeric) excluded.add(numeric);
    });
    const ranked = gatherCandidates(bot, leaderSession.actor, pullCount, {
        now,
        excluded,
        rejected: leaderSession.partyPullRejectedTargets || {}
    });
    if (ranked.length === 0) return false;
    const chosen = invoke('GameServer/Bot/AI/BotHuntingVisibility')
        .select(leaderSession, 'pull', bot, ranked, (candidate) => candidate.target).candidate;
    if (!chosen) return false;
    state.targetId = chosen.target.fetchId();
    state.pullerId = bot.fetchId();
    state.source = 'bot';
    state.phase = 'approach';
    state.startedAt = now;
    state.announced = false;
    state.encounterId = `${leaderSession.actor.fetchId()}:${chosen.target.fetchId()}:${now}`;
    state.selectionScore = chosen.score;
    state.selectionReasons = chosen.reasons || [];
    state.multi = {
        active: true,
        background: false,
        phase: 'gather',
        targetIds: [],
        pendingId: chosen.target.fetchId(),
        pendingSince: null,
        pullCount,
        gatherStartedAt: now,
        deliveredTauntDone: false
    };
    announceTrain(bot?.session || null, `multi-pull:${chosen.target.fetchId()}`, [
        `Pulling a pack of ${pullCount}. Hold the camp.`,
        `Gathering ${pullCount} mobs — stay back.`
    ]);
    return true;
}

// The shared target of the train: the first living mob of the pack, so the
// vanilla readers (`current`, the pause check, the loot gate) always point at
// something the party can hit.
function syncSharedTarget(state, multi) {
    const alive = (multi.targetIds || []).map(npcById).filter(aliveNpc);
    multi.targetIds = alive.map((npc) => npc.fetchId());
    if (alive.length === 0) return null;
    if (alive.includes(npcById(state.targetId))) return npcById(state.targetId);
    state.targetId = alive[0].fetchId();
    return alive[0];
}

// Hand a running train over to the vanilla `engage` flow: the pack is at the
// camp, the tank taunts it, and ordinary party combat fights it.
function beginDeliver(session, bot, leaderSession, reason) {
    const state = pullState(leaderSession);
    const multi = state.multi;
    if (!multi || multi.active !== true) return null;
    multi.phase = 'deliver';
    multi.deliverReason = reason;
    multi.deliverStartedAt = Date.now();
    // Everything already on the puller comes home with it: the delivery, the
    // rotation and the control filter all read `targetIds`, so a mob that was
    // tagged in flight has to be in the list even if its confirmation never ran.
    multi.targetIds = packMobs(leaderSession, state.pullerId).map((npc) => npc.fetchId());
    multi.pendingId = null;
    multi.pendingSince = null;
    syncSharedTarget(state, multi);
    state.phase = 'return';
    stopPullerActions(session, bot);
    clearMove(multi);
    if (!multi.deliverAnnounced) {
        multi.deliverAnnounced = true;
        const count = packMobs(leaderSession, state.pullerId).length;
        announceTrain(session, `multi-pull-back:${state.encounterId || state.targetId}`, [
            `Bringing ${count} back — take them off me.`,
            `Incoming x${count}. Camp, get ready.`
        ]);
    }
    return deliverTick(session, bot, leaderSession);
}

function deliverTick(session, bot, leaderSession) {
    const state = pullState(leaderSession);
    const multi = state.multi;
    if (!multi || multi.active !== true) return null;
    const leader = leaderSession?.actor;
    if (!leader) return null;
    const target = npcById(state.targetId);
    const puller = { session, actor: bot, kind: 'bot' };
    if (distance2d(point(bot), point(leader)) > PULL_RETURN_DISTANCE) {
        moveToward(session, bot, multi, leader);
        return { handled: true, puller, action: 'multi_pull_return', target };
    }
    clearMove(multi);
    multi.phase = 'engage';
    multi.deliveredTauntDone = false;
    state.phase = 'engage';
    // The vanilla `engage` branch owns the fight from here on.
    return null;
}

// One gather tick: confirm the tag in flight, or pick the next mob of the
// train. Returns `{ result }` when the puller acted, `{ deliver }` when the
// train must go home (or nothing is left to add).
function gatherTick(session, bot, leaderSession, Generics, BotAI, multi, now) {
    const state = pullState(leaderSession);
    const pullCount = Policy.clampPullCount(multi.pullCount);
    const pack = packMobs(leaderSession, state.pullerId);
    const remaining = Math.max(0, pullCount - pack.length);
    const puller = { session, actor: bot, kind: 'bot' };

    let pending = npcById(multi.pendingId);
    if (multi.pendingId && !aliveNpc(pending)) {
        multi.pendingId = null;
        pending = null;
    }
    // A tag that never turned the mob is a failed tag: another mob is worth
    // more than circling one that ignores the puller.
    if (pending && multi.pendingSince && now - Number(multi.pendingSince) > TAG_TIMEOUT_MS) {
        multi.pendingId = null;
        pending = null;
    }

    if (pending) {
        const id = pending.fetchId();
        if (Number(pending.fetchDestId?.() || 0) === Number(bot.fetchId())) {
            multi.pendingId = null;
            multi.pendingSince = null;
            if (!(multi.targetIds || []).includes(id)) multi.targetIds = [...(multi.targetIds || []), id];
            syncSharedTarget(state, multi);
            return { result: { handled: true, puller, action: 'multi_pull_tagged', target: pending } };
        }
        const distance = distance2d(point(bot), point(pending));
        const decision = actionInFlight(bot) ? null : tagDecision(bot, pending, remaining);
        if (decision && BotSkillIntent.inRange(bot, pending, decision.skill)) {
            const semantic = decision.skill.fetchSemantic?.() || {};
            const primary = semantic.sourceTarget === 'aura' ? bot : pending;
            bot.select({ id: primary.fetchId() });
            Generics.skillExec(session, bot, { id: primary.fetchId(), selfId: decision.skill.fetchSelfId(), ctrl: true });
            multi.pendingSince ||= now;
            return { result: { handled: true, puller, action: decision.reason, target: pending } };
        }
        if (distance > PULL_CONTACT_DISTANCE) {
            moveToward(session, bot, multi, pending);
            return { result: { handled: true, puller, action: 'multi_pull_approach', target: pending } };
        }
        if (actionInFlight(bot)) {
            return { result: { handled: true, puller, action: 'multi_pull_wait', target: pending } };
        }
        bot.automation?.abortAll?.(bot);
        clearMove(multi);
        bot.select({ id });
        BotAI.executeCombat(session, bot, pending, Generics, { basicAttackOnly: true });
        multi.pendingSince ||= now;
        return { result: { handled: true, puller, action: 'multi_pull_aggro', target: pending } };
    }

    if (remaining <= 0) return { deliver: 'pack_full' };
    if (actionInFlight(bot)) {
        return { result: { handled: true, puller, action: 'multi_pull_wait', target: npcById(state.targetId) } };
    }
    const ranked = gatherCandidates(bot, leaderSession.actor, remaining, {
        now,
        excluded: new Set([state.targetId, multi.pendingId, ...(multi.targetIds || [])]
            .map((id) => Number(id || 0)).filter(Boolean)),
        rejected: leaderSession.partyPullRejectedTargets || {}
    });
    const chosen = invoke('GameServer/Bot/AI/BotHuntingVisibility')
        .select(leaderSession, 'pull', bot, ranked, (candidate) => candidate.target).candidate;
    if (!chosen) return { deliver: pack.length > 0 ? 'no_more_candidates' : 'no_candidates' };
    multi.pendingId = chosen.target.fetchId();
    multi.pendingSince = null;
    multi.lastSelectedAt = now;
    if (!aliveNpc(npcById(state.targetId))) state.targetId = chosen.target.fetchId();
    return { result: { handled: true, puller, action: 'multi_pull_selected', target: chosen.target } };
}

// The whole player-party train in one entry point: `null` means "the vanilla
// coordinator keeps this tick", which is the answer for a disabled module, a
// single-mob pull, and every phase the vanilla code already owns.
function tickPuller(session, bot, leaderSession, settings, Generics, BotAI) {
    if (!Policy.canPlayerMultiPull(settings)) return null;
    const state = pullState(leaderSession);
    const now = Date.now();
    let multi = state.multi;
    if (multi && multi.background === true) return null;

    if (!multi || multi.active !== true) {
        // A vanilla single pull that is already running, and every pause the
        // vanilla coordinator knows (revival, regroup, rest, buffs), keep their
        // own answer.
        if (state.targetId) return null;
        if (pullBlocked(leaderSession, bot)) return null;
        if (!startGather(leaderSession, bot, settings, now)) return null;
        multi = state.multi;
    }

    if (multi.phase === 'engage') return null;
    if (multi.phase === 'deliver') return deliverTick(session, bot, leaderSession);

    const valve = safetyValve(leaderSession, bot, state, now);
    if (valve) return beginDeliver(session, bot, leaderSession, valve);

    const step = gatherTick(session, bot, leaderSession, Generics, BotAI, multi, now);
    if (step.deliver) return beginDeliver(session, bot, leaderSession, step.deliver);
    return step.result;
}

// What `PartyPulling.current` reports for a running train. The vanilla object
// is returned untouched (same reference) with no train, so a disabled module
// cannot be observed at all; the gather sub-phase keeps the camp held because
// `FollowingState` waits while the pull is not engageable.
function decorateCurrent(result, leaderSession, settings) {
    if (!Policy.canPlayerMultiPull(settings)) return result;
    const state = pullState(leaderSession);
    const multi = state.multi;
    if (!multi || multi.active !== true || !result?.enabled) return result;
    const gathering = multi.phase === 'gather';
    return {
        ...result,
        pullCount: Policy.clampPullCount(multi.pullCount),
        gatheredIds: packMobs(leaderSession, state.pullerId).map((npc) => npc.fetchId()),
        gather: gathering,
        gatherSubPhase: multi.phase,
        engageable: gathering ? false : result.engageable
    };
}

// The tank takes the delivered pack off the puller: Hate Aura (18) when at
// least two of the pack stand in its 200 aura, otherwise one Aggression (28)
// per tick on a mob that is still chasing the puller. The contract is the
// vanilla one (`{ skill, target }`, cast on the actor for an aura), so
// `FollowingState.castSkillOn` runs it unchanged. Once per pack.
function deliveryTaunt(session, bot, leaderSession) {
    if (Policy.config().deliverMassTaunt !== true) return null;
    const state = pullState(leaderSession);
    const multi = state.multi;
    if (!multi || multi.active !== true || multi.background === true) return null;
    if (multi.deliveredTauntDone === true || state.phase !== 'engage') return null;
    const pack = packMobs(leaderSession, state.pullerId);
    if (pack.length < 2) return null;
    const aura = learnSkill(bot, HATE_AURA_ID);
    if (aura && BotSkillIntent.usable(bot, aura, 0.08)) {
        const radius = skillRadius(aura);
        const inAura = pack.filter((npc) => distance2d(point(bot), point(npc)) <= radius);
        if (inAura.length >= 2) {
            multi.deliveredTauntDone = true;
            return { skill: aura, target: bot, reason: 'multi_pull_mass_taunt' };
        }
    }
    const aggression = learnSkill(bot, AGGRESSION_ID);
    if (!aggression || !BotSkillIntent.usable(bot, aggression, 0.08)) return null;
    const range = Number(aggression.fetchDistance?.());
    const add = pack
        .filter((npc) => Number(npc.fetchDestId?.() || 0) !== Number(bot.fetchId()))
        .filter((npc) => !Number.isFinite(range) || range < 0 || distance2d(point(bot), point(npc)) <= range)
        .sort((a, b) => distance2d(point(bot), point(a)) - distance2d(point(bot), point(b)))[0];
    if (!add) return null;
    multi.deliveredTauntDone = true;
    return { skill: aggression, target: add, reason: 'multi_pull_deliver_add' };
}

// The leader session behind an actor, without a world lookup: a companion
// follows the player that owns it, and a mock actor may carry no session.
function leaderSessionOf(actor) {
    const session = actor?.session;
    if (!session) return null;
    if (session.followPlayerSession) return session.followPlayerSession;
    return session.partyPullState ? session : null;
}

// The mobs a support companion must not root or sleep: they are being
// delivered to the tank, and a controlled mob stops following the puller.
// Personal self-defense is never filtered, and a disabled module returns the
// input array itself.
function filterControlTargets(actor, threats, { selfDefense = false } = {}) {
    if (!Array.isArray(threats) || threats.length === 0) return threats;
    if (selfDefense) return threats;
    const cfg = Policy.config();
    if (cfg.enabled !== true || cfg.suppressCrowdControl !== true) return threats;
    const state = leaderSessionOf(actor)?.partyPullState;
    const multi = state?.multi;
    if (!multi || multi.active !== true || multi.background === true) return threats;
    const packIds = new Set([state.targetId, ...(multi.targetIds || [])]
        .map((id) => Number(id || 0)).filter(Boolean));
    const puller = Number(state.pullerId || 0);
    return threats.filter((target) => {
        if (packIds.has(Number(target?.fetchId?.() || 0))) return false;
        return !puller || Number(target?.fetchDestId?.() || 0) !== puller;
    });
}

// The companion panel row of the puller says how many mobs it brings: the
// note is capped at the 32 characters the client card and the hub protocol
// already expect.
function decorateNote(note, companionSession, settings) {
    if (Policy.config().enabled !== true) return note;
    if (settings?.pullMode !== 'bot') return note;
    const count = Policy.clampPullCount(settings?.pullCount);
    if (count < 2) return note;
    if (Number(settings?.pullerId || 0) !== Number(companionSession?.actor?.fetchId?.() || 0)) return note;
    return `${note} · Pack x${count}`.slice(0, NOTE_LIMIT);
}

// Who pulls for a hot background party: a tank first, then a polearm when the
// server allows one. Any other role would not survive the pack.
function backgroundPuller(members) {
    const ranked = members
        .filter((memberSession) => Policy.isEligiblePuller(memberSession.actor, { pullCount: 3 }))
        .sort((a, b) => (BotRoles.inferRole(a.actor) === 'tank' ? 0 : 1)
            - (BotRoles.inferRole(b.actor) === 'tank' ? 0 : 1)
            || Number(a.actor.fetchId()) - Number(b.actor.fetchId()));
    return ranked[0] || null;
}

function backgroundPack(session) {
    const state = session?.multiPullState;
    if (!state) return [];
    return (state.targetIds || []).map(npcById).filter(aliveNpc);
}

// The background train has no player leader, so its pack lives on the puller
// session and its camp is the party owner. Anything doubtful (a raid
// objective, a dead or resting member, an add at the camp) answers `false`:
// the ordinary background flow keeps that tick.
function tickBackgroundParty(session, bot, Generics, AI, ctx = {}) {
    if (!Policy.canBackgroundMultiPull()) return false;
    const { party, members = [], owner, raidObjective, now = Date.now() } = ctx;
    if (raidObjective || !party || !owner?.actor) return false;
    if (party.stats?.objective?.sourceKind === 'raid' || party.stats?.objective?.raidBoss === true) return false;
    if (owner.backgroundPartyRecovery) return false;
    if (PartyAwareness.partySessions(owner, { includeDead: true })
        .some((memberSession) => memberSession.actor?.isDead?.() === true)) return false;
    const living = members.filter((memberSession) => memberSession?.actor && memberSession.actor.isDead?.() !== true);
    if (living.length < 3) return false;
    const healer = living.find((memberSession) => BotRoles.inferRole(memberSession.actor) === 'healer');
    const cfg = Policy.config();
    if (!healer || ratio(healer.actor.fetchMp?.(), healer.actor.fetchMaxMp?.()) < cfg.minHealerMpRatio) return false;
    if (backgroundPuller(living) !== session) {
        if (session.multiPullState) delete session.multiPullState;
        return false;
    }
    const camp = owner.actor;
    const pullCount = Math.min(3, cfg.maxPullCount);
    const state = session.multiPullState || (session.multiPullState = {});
    if (!state.active) {
        if (ratio(bot.fetchHp?.(), bot.fetchMaxHp?.()) < cfg.minPullerHpRatio) return false;
        if (PartyAwareness.npcThreateningActor(owner)) return false;
        const ranked = gatherCandidates(bot, camp, pullCount, { now });
        if (ranked.length === 0) return false;
        const chosen = invoke('GameServer/Bot/AI/BotHuntingVisibility')
            .select(session, 'multiPull', bot, ranked, (candidate) => candidate.target).candidate;
        if (!chosen) return false;
        Object.assign(state, {
            active: true, phase: 'gather', pullCount, targetIds: [], pendingId: chosen.target.fetchId(),
            pendingSince: null, startedAt: now, gatherStartedAt: now
        });
        return true;
    }

    const pack = backgroundPack(session);
    if (state.phase === 'gather') {
        const impairments = EffectStore.impairments(bot);
        const threat = PartyAwareness.findThreatTargetingPartyProjected(owner);
        const addId = Number(threat?.actor?.fetchId?.() || 0);
        const stop = impairments.disabled || impairments.rooted
            || ratio(bot.fetchHp?.(), bot.fetchMaxHp?.()) < cfg.minPullerHpRatio
            || now - Number(state.gatherStartedAt || now) > cfg.maxGatherMs
            || pack.length >= pullCount
            || (addId > 0 && !(state.targetIds || []).some((held) => Number(held) === addId)
                && Number(threat.targetId || 0) !== Number(bot.fetchId()));
        if (stop) state.phase = 'deliver';
    }

    if (state.phase === 'gather') {
        const pending = npcById(state.pendingId);
        const free = Math.max(1, pullCount - pack.length);
        const ranked = gatherCandidates(bot, camp, free, {
            now,
            excluded: new Set([...(state.targetIds || []), state.pendingId]
                .map((id) => Number(id || 0)).filter(Boolean))
        });
        const chosen = pending && aliveNpc(pending) && !pending.fetchDestId?.()
            ? pending : (ranked[0]?.target || null);
        if (!chosen) {
            state.phase = 'deliver';
        } else {
            state.pendingId = chosen.fetchId();
            if (Number(chosen.fetchDestId?.() || 0) === Number(bot.fetchId())) {
                if (!(state.targetIds || []).includes(chosen.fetchId())) {
                    state.targetIds = [...(state.targetIds || []), chosen.fetchId()];
                }
                state.pendingId = null;
            } else if (actionInFlight(bot)) {
                return true;
            } else {
                const decision = tagDecision(bot, chosen, free);
                if (decision && BotSkillIntent.inRange(bot, chosen, decision.skill)) {
                    const semantic = decision.skill.fetchSemantic?.() || {};
                    const primary = semantic.sourceTarget === 'aura' ? bot : chosen;
                    bot.select({ id: primary.fetchId() });
                    Generics.skillExec(session, bot, { id: primary.fetchId(), selfId: decision.skill.fetchSelfId(), ctrl: true });
                } else if (distance2d(point(bot), point(chosen)) > PULL_CONTACT_DISTANCE) {
                    moveToward(session, bot, state, chosen);
                } else {
                    bot.automation?.abortAll?.(bot);
                    clearMove(state);
                    bot.select({ id: chosen.fetchId() });
                    AI.executeCombat?.(session, bot, chosen, Generics, { basicAttackOnly: true });
                }
                return true;
            }
        }
    }

    if (state.phase === 'deliver') {
        if (distance2d(point(bot), point(camp)) > PULL_RETURN_DISTANCE) {
            moveToward(session, bot, state, camp);
            return true;
        }
        // Delivered: the ordinary background combat flow fights the pack.
        delete session.multiPullState;
    }
    return false;
}

module.exports = {
    ignoreIds,
    rotateTarget,
    packMobs,
    tickPuller,
    deliverTick,
    deliveryTaunt,
    decorateCurrent,
    decorateNote,
    filterControlTargets,
    tickBackgroundParty,
    backgroundPuller,
    isGathering,
    healerMpRatio,
    // The puller rank of a train, `undefined` for a vanilla single pull.
    pullerRank: Policy.autoPullerRank
};








