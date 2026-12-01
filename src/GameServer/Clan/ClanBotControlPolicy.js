'use strict';

const CONTROL_PATCH_KEYS = Object.freeze([
    'classPlan',
    'levelLock',
    'combatStance',
    'buffMode',
    'supportOnly',
    'spoilFirst'
]);
const COMBAT_STANCES = Object.freeze(['balanced', 'aggressive', 'defensive', 'ranged']);
const BUFF_MODES = Object.freeze(['auto', 'physical', 'magic', 'minimal']);

const CONTROL_PATCH_KEY_SET = new Set(CONTROL_PATCH_KEYS);
const COMBAT_STANCE_SET = new Set(COMBAT_STANCES);
const BUFF_MODE_SET = new Set(BUFF_MODES);

function ProgressionCap() {
    return invoke('GameServer/Progression/ProgressionCap');
}

function validatePatchStructure(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, code: 'invalid_control_patch' };
    }
    const keys = Object.keys(patch);
    if (!keys.length || keys.some((key) => !CONTROL_PATCH_KEY_SET.has(key))) {
        return { ok: false, code: 'invalid_control_patch' };
    }
    return { ok: true, keys };
}

function validateLevelLock(currentLevel, value, effectiveCap = ProgressionCap().effectiveLevelCap()) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (value === undefined || typeof value === 'boolean' || typeof value === 'object') {
        return { ok: false, code: 'invalid_level_lock' };
    }
    if (typeof value === 'string' && value.trim() === '') {
        return { ok: false, code: 'invalid_level_lock' };
    }
    const parsed = Number(value);
    const cap = Math.max(1, Number(effectiveCap) || 1);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > cap) {
        return { ok: false, code: 'invalid_level_lock' };
    }
    const floor = Math.max(1, Math.floor(Number(currentLevel) || 1));
    if (parsed < floor) {
        return { ok: false, code: 'level_lock_below_current' };
    }
    return { ok: true, value: parsed };
}

function validateCombatStance(value) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_combat_stance' };
    }
    const normalized = value.trim().toLowerCase();
    if (!COMBAT_STANCE_SET.has(normalized)) {
        return { ok: false, code: 'invalid_combat_stance' };
    }
    return { ok: true, value: normalized };
}

function validateBuffMode(value) {
    if (value === null) {
        return { ok: true, value: null };
    }
    if (typeof value !== 'string') {
        return { ok: false, code: 'invalid_buff_mode' };
    }
    const normalized = value.trim().toLowerCase();
    if (!BUFF_MODE_SET.has(normalized)) {
        return { ok: false, code: 'invalid_buff_mode' };
    }
    return { ok: true, value: normalized };
}

function validateBooleanFlag(value, errorCode) {
    if (value === null) {
        return { ok: true, value: false };
    }
    if (typeof value !== 'boolean') {
        return { ok: false, code: errorCode };
    }
    return { ok: true, value };
}

function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractContext(subject, actorOverride = null) {
    if (!subject || typeof subject !== 'object') {
        if (!actorOverride || typeof actorOverride !== 'object') return null;
        return extractContext(actorOverride, null);
    }
    if (subject.session || subject.actor) {
        const session = subject.session || (typeof subject.fetchId === 'function' ? subject.session : subject);
        const actor = actorOverride || subject.actor || (typeof subject.fetchId === 'function' ? subject : null);
        return { session, actor, state: session?.coldLifeState || null };
    }
    if (typeof subject.fetchId === 'function') {
        return { session: subject.session || null, actor: subject, state: subject.session?.coldLifeState || null };
    }
    if (Object.hasOwn(subject, 'botSession') || Object.hasOwn(subject, 'clanControl') || Object.hasOwn(subject, 'coldLifeState')) {
        return { session: subject, actor: actorOverride || subject.actor || null, state: subject.coldLifeState || null };
    }
    return { session: null, actor: actorOverride, state: subject };
}

function effectiveControl(subject, actorOverride = null) {
    const ctx = extractContext(subject, actorOverride);
    if (!ctx) return null;
    const { session, actor, state } = ctx;

    const raw = session?.clanControl
        ?? session?.coldLifeState?.stats?.clanControl
        ?? state?.stats?.clanControl
        ?? state?.clanControl
        ?? null;
    if (!isPlainObject(raw)) return null;

    if (session) {
        if (session.botSession === false) return null;
        if (session.accountId && !String(session.accountId).startsWith('bot_') && session.botSession !== true) {
            return null;
        }
    }
    if (state?.accountName && !String(state.accountName).startsWith('bot_')) {
        return null;
    }

    const clanId = Number(
        actor?.fetchClanId?.()
        ?? state?.stats?.clanId
        ?? state?.clanId
        ?? 0
    );
    if (!(clanId > 0)) return null;

    let dbManaged = null;
    try {
        const Database = invoke('Database');
        if (Database?.isReady?.()) {
            dbManaged = Database.isPlayerManagedClanSync(clanId);
        }
    } catch (_) {
        // In isolated worker threads or unit tests without Database, rely on explicit flag/presence.
    }
    if (dbManaged === false) return null;

    if (dbManaged === null) {
        const explicitFlag = [
            session?.playerManagedClan,
            session?.coldLifeState?.playerManagedClan,
            actor?.playerManagedClan,
            state?.playerManagedClan
        ].find((flag) => flag === true || flag === false);
        if (explicitFlag === false) return null;
    }

    return raw;
}

function effectiveLevelLock(subject, actorOverride = null, config = options.default) {
    const control = effectiveControl(subject, actorOverride);
    if (!control || control.levelLock === null || control.levelLock === undefined) {
        return null;
    }
    const lock = Number(control.levelLock);
    if (!Number.isInteger(lock) || lock < 1) {
        return null;
    }
    return Math.min(lock, ProgressionCap().effectiveLevelCap(config));
}

function effectiveLevelCap(subject, actorOverride = null, config = options.default) {
    const globalCap = ProgressionCap().effectiveLevelCap(config);
    const lock = effectiveLevelLock(subject, actorOverride, config);
    return lock === null ? globalCap : Math.min(lock, globalCap);
}

function effectiveCombatPolicy(subject, actorOverride = null) {
    const control = effectiveControl(subject, actorOverride);
    const rawStance = typeof control?.combatStance === 'string'
        ? control.combatStance.trim().toLowerCase()
        : null;
    const rawBuffMode = typeof control?.buffMode === 'string'
        ? control.buffMode.trim().toLowerCase()
        : null;
    return {
        combatStance: rawStance && COMBAT_STANCE_SET.has(rawStance) ? rawStance : null,
        buffMode: rawBuffMode && BUFF_MODE_SET.has(rawBuffMode) ? rawBuffMode : 'auto',
        supportOnly: control?.supportOnly === true,
        spoilFirst: control?.spoilFirst === true
    };
}

function normalizeControlSummary(raw) {
    const control = isPlainObject(raw) ? raw : {};
    const rawStance = typeof control.combatStance === 'string'
        ? control.combatStance.trim().toLowerCase()
        : null;
    const rawBuffMode = typeof control.buffMode === 'string'
        ? control.buffMode.trim().toLowerCase()
        : null;
    return {
        classPlan: control.classPlan ?? null,
        levelLock: control.levelLock ?? null,
        combatStance: rawStance && COMBAT_STANCE_SET.has(rawStance) ? rawStance : null,
        buffMode: rawBuffMode && BUFF_MODE_SET.has(rawBuffMode) ? rawBuffMode : null,
        supportOnly: control.supportOnly === true,
        spoilFirst: control.spoilFirst === true
    };
}

module.exports = {
    CONTROL_PATCH_KEYS,
    COMBAT_STANCES,
    BUFF_MODES,
    validatePatchStructure,
    validateLevelLock,
    validateCombatStance,
    validateBuffMode,
    validateBooleanFlag,
    effectiveControl,
    effectiveLevelLock,
    effectiveLevelCap,
    effectiveCombatPolicy,
    normalizeControlSummary
};
