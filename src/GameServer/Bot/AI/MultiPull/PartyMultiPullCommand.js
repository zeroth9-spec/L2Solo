// The `.pull` chat command of the party multi-pull. It is the only writer of
// the train settings next to the companion panel, and it never bypasses
// `PartyCompanionService.updateSettings`, so `pullCount` is normalized in one
// place. Typed in the ordinary (local) chat; `Speak.dispatchLocalCommand`
// hands every `.pull ...` line here before the broadcast.
const Policy = invoke('GameServer/Bot/AI/MultiPull/MultiPullPolicy');
const PartyCompanionService = invoke('GameServer/Bot/AI/PartyCompanionService');
const PartyPulling = invoke('GameServer/Bot/AI/PartyPulling');

const HINT = 'Usage: .pull (status) | .pull <1-6> | .pull <bot name> <1-6> | .pull auto|leader|off';

function reply(session, text) {
    const actor = session?.actor;
    if (!actor) return;
    session.dataSendToMe?.(invoke('GameServer/Network/Response').speak(actor, { kind: 0, text }));
}

function refreshPanel(session) {
    try {
        PartyCompanionService.refreshPanel?.(session);
    } catch {
        // A panel that cannot render must never fail the command.
    }
}

function companions(session) {
    return PartyCompanionService.membersForLeader(session).filter((memberSession) => memberSession?.actor);
}

function findCompanion(members, name) {
    const lookup = String(name || '').trim().toLowerCase();
    if (!lookup) return null;
    return members.find((memberSession) => (
        String(memberSession.actor.fetchName?.() || '').toLowerCase() === lookup
    )) || null;
}

// The panel's own Pull row does exactly this (CompanionControl.setPullMode); a
// chat command has to leave the same state behind.
function setPullMode(leaderSession, mode) {
    PartyPulling.cancel(leaderSession);
    PartyCompanionService.updateSettings(leaderSession, { pullMode: mode, pullerId: null });
    leaderSession.partyPullState = {};
    companions(leaderSession).forEach((memberSession) => {
        memberSession.autoTaunt = mode !== 'off';
        memberSession.partyPuller = false;
        memberSession.currentTargetId = undefined;
        memberSession.actor.unselect?.();
        if (memberSession.multiPullState) delete memberSession.multiPullState;
    });
}

function assignPuller(leaderSession, memberSession, pullCount) {
    PartyPulling.cancel(leaderSession);
    PartyCompanionService.updateSettings(leaderSession, {
        pullMode: 'bot',
        pullerId: memberSession.actor.fetchId(),
        pullCount
    });
    leaderSession.partyPullState = {};
    companions(leaderSession).forEach((companionSession) => {
        companionSession.partyPuller = companionSession === memberSession;
        companionSession.autoTaunt = true;
    });
}

function statusText(session, settings) {
    const policy = Policy.config();
    const count = Policy.clampPullCount(settings.pullCount);
    const state = session.partyPullState || {};
    const multi = state.multi?.active === true ? state.multi : null;
    const puller = companions(session)
        .find((memberSession) => Number(memberSession.actor.fetchId()) === Number(settings.pullerId || 0));
    const phase = multi ? `${multi.phase} ${(multi.targetIds || []).length}/${count}` : (state.phase || 'idle');
    return [
        `Pull ${settings.pullMode}${puller ? ` (${puller.actor.fetchName()})` : ''}`,
        `Pack x${count}`,
        `Phase ${phase}`,
        policy.enabled === true && policy.playerPartyEnabled === true ? 'multi-pull on' : 'multi-pull off'
    ].join(' | ');
}

function handleCommand(session, text) {
    const match = /^\.pull(?:\s+(.+))?$/i.exec(String(text || '').trim());
    if (!match) return false;
    const actor = session?.actor;
    if (!actor) return true;
    const members = companions(session);
    if (members.length === 0) {
        reply(session, 'Multi-pull needs a party companion. Invite a bot first (.bot).');
        return true;
    }
    const args = String(match[1] || '').trim();
    const settings = PartyCompanionService.getSettings(session);
    const policy = Policy.config();
    const enabled = policy.enabled === true && policy.playerPartyEnabled === true;

    if (!args || /^status$/i.test(args)) {
        reply(session, `${statusText(session, settings)} — ${HINT}`);
        return true;
    }

    if (/^(off|auto|leader)$/i.test(args)) {
        const mode = args.toLowerCase();
        setPullMode(session, mode);
        reply(session, `Pull mode: ${mode}.`);
        refreshPanel(session);
        return true;
    }

    const countOnly = /^(?:count\s+)?(\d+)$/i.exec(args);
    if (countOnly) {
        const requested = Number(countOnly[1]);
        if (!Number.isFinite(requested) || requested < 1) {
            reply(session, HINT);
            return true;
        }
        if (requested >= 2 && !enabled) {
            reply(session, 'Multi-pull is disabled on this server.');
            return true;
        }
        const count = Policy.clampPullCount(requested);
        PartyCompanionService.updateSettings(session, { pullCount: count });
        reply(session, count >= 2
            ? `Multi-pull: ${count} mobs per pull.${settings.pullMode === 'bot' ? '' : ' Name a bot puller with .pull <bot name>.'}`
            : 'Multi-pull off: one mob per pull.');
        refreshPanel(session);
        return true;
    }

    const assignment = /^(.+?)(?:\s+(\d+))?$/i.exec(args);
    const memberSession = findCompanion(members, assignment[1]);
    if (!memberSession) {
        reply(session, `No companion named "${assignment[1]}". ${HINT}`);
        return true;
    }
    const count = assignment[2]
        ? Policy.clampPullCount(assignment[2])
        : Math.max(1, Policy.clampPullCount(settings.pullCount));
    if (count >= 2 && !enabled) {
        reply(session, 'Multi-pull is disabled on this server.');
        return true;
    }
    if (count >= 2 && !Policy.isEligiblePuller(memberSession.actor, { pullCount: count })) {
        reply(session, `${memberSession.actor.fetchName()} cannot pull a train: `
            + `a tank${policy.allowPolearmPullers ? ' or a polearm (Warlord/Orc Raider/Destroyer)' : ''} is needed.`);
        return true;
    }
    assignPuller(session, memberSession, count);
    reply(session, count >= 2
        ? `${memberSession.actor.fetchName()} pulls ${count} mobs at a time.`
        : `${memberSession.actor.fetchName()} pulls one mob at a time.`);
    refreshPanel(session);
    return true;
}

module.exports = { handleCommand };

