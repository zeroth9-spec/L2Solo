'use strict';
// The auxiliary squads registry (clan_auxiliary_squads): one row per squad a
// player asked for in a player-managed clan. The running party stays in
// bot_background_parties (partyId aux_<squadId>_<generation>), so this table is
// small and every write is a revision move: a reconcile that lost a race reads
// the row again instead of overwriting a newer one.
const Policy = require('./ClanSquadPolicy');

const TABLE = 'clan_auxiliary_squads';

function install(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clanId INTEGER NOT NULL,
        name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'enabled' CHECK(status IN ('enabled','paused')),
        directive TEXT NOT NULL DEFAULT 'auto' CHECK(directive IN ('auto','farm_spot','earn_adena')),
        spotId TEXT,
        memberIdsJson TEXT NOT NULL DEFAULT '[]',
        injectedJson TEXT NOT NULL DEFAULT '{}',
        leaderId INTEGER NOT NULL DEFAULT 0,
        partyId TEXT,
        generation INTEGER NOT NULL DEFAULT 0,
        minSize INTEGER NOT NULL DEFAULT 2,
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        UNIQUE(clanId, name),
        UNIQUE(partyId));
        CREATE INDEX IF NOT EXISTS clan_auxiliary_squads_clan ON ${TABLE}(clanId, status);
        CREATE INDEX IF NOT EXISTS clan_auxiliary_squads_party ON ${TABLE}(partyId);`);
}

function parseJson(raw, fallback) {
    if (typeof raw !== 'string' || !raw.length) return fallback;
    try {
        const value = JSON.parse(raw);
        return value && typeof value === 'object' ? value : fallback;
    } catch (_) { return fallback; }
}

const object = (value, fallback = {}) => (value && typeof value === 'object' && !Array.isArray(value) ? value : fallback);

function normalizeRow(row) {
    if (!row) return null;
    const members = parseJson(row.memberIdsJson, []);
    const injection = parseJson(row.injectedJson, {});
    return {
        ...row,
        id: Number(row.id) || 0,
        clanId: Number(row.clanId) || 0,
        status: String(row.status || Policy.STATUS.ENABLED),
        directive: String(row.directive || 'auto'),
        spotId: row.spotId || null,
        memberIds: Array.isArray(members) ? members.map(Number).filter(id => id > 0) : [],
        injected: injection && typeof injection.members === 'object' && injection.members ? injection : { version: 1, members: {} },
        injectedMemberIds: Object.keys(injection?.members || {}).map(Number).filter(id => id > 0),
        leaderId: Number(row.leaderId) || 0,
        generation: Number(row.generation) || 0,
        minSize: Number(row.minSize) || Policy.MIN_MEMBERS,
        revision: Number(row.revision) || 0,
        createdAt: Number(row.createdAt) || 0,
        updatedAt: Number(row.updatedAt) || 0
    };
}

function create({ one, all, write, inTransaction, now }) {
    const read = id => normalizeRow(one(`SELECT * FROM ${TABLE} WHERE id = ?`, [Number(id)]));
    const readClan = clanId => all(`SELECT * FROM ${TABLE} WHERE clanId = ? ORDER BY id`, [Number(clanId)]).map(normalizeRow);
    const placeholders = ids => ids.map(() => '?').join(',');

    // The roster of a squad as the readers see it: each member's name and level,
    // read from the characters table (a member that left the clan keeps its name:
    // the reconcile drops it by the clan's own roster, not by a missing row).
    function withMembers(row) {
        if (!row) return null;
        const ids = row.memberIds;
        const rows = ids.length ? all(`SELECT id, name, level, classId FROM characters WHERE id IN (${placeholders(ids)})`, ids) : [];
        const byId = new Map(rows.map(entry => [Number(entry.id), entry]));
        return { ...row, members: ids.map(id => ({ characterId: id, name: byId.get(id)?.name || '',
            level: Number(byId.get(id)?.level) || 0, classId: Number(byId.get(id)?.classId) || 0 })) };
    }

    return {
        fetchAuxiliarySquad(squadId) {
            return Promise.resolve().then(() => withMembers(read(squadId)));
        },
        fetchAuxiliarySquads(clanId = 0) {
            return Promise.resolve().then(() => (Number(clanId) > 0
                ? readClan(clanId) : all(`SELECT * FROM ${TABLE} ORDER BY id`).map(normalizeRow)).map(withMembers));
        },
        // The cold membership of these bots: what a forming fences and what a
        // directive writes (never the worker's caches: a rival may hold them).
        fetchAuxiliarySquadStates(characterIds = []) {
            const ids = [...new Set((characterIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 40);
            if (!ids.length) return Promise.resolve([]);
            return Promise.resolve().then(() => all(`SELECT characterId, accountName, characterName, level, phase, activity,
                partyId, hp, statsJson FROM bot_life_state WHERE characterId IN (${placeholders(ids)})`, ids)
                .map(row => ({ characterId: Number(row.characterId), accountName: String(row.accountName || ''),
                    name: String(row.characterName || ''), level: Number(row.level) || 1, phase: String(row.phase || ''),
                    activity: String(row.activity || ''), partyId: row.partyId || null,
                    vitals: { hp: Number(row.hp) || 0 }, stats: parseJson(row.statsJson, {}) })));
        },
        // The control each member carries now: the injection's "before" (what a
        // release gives back).
        fetchAuxiliarySquadControls(characterIds = []) {
            const ids = [...new Set((characterIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 40);
            if (!ids.length) return Promise.resolve(new Map());
            return Promise.resolve().then(() => new Map(all(`SELECT characterId, statsJson FROM bot_life_state
                WHERE characterId IN (${placeholders(ids)})`, ids).map(row => [Number(row.characterId),
                object(parseJson(row.statsJson, {}).clanControl)])));
        },
        createAuxiliarySquad(input = {}) {
            const validation = Policy.validateCreate(input);
            if (!validation.ok) return Promise.resolve({ ok: false, code: validation.code });
            const squad = validation.squad, timestamp = now();
            return inTransaction(() => {
                if (one(`SELECT id FROM ${TABLE} WHERE clanId = ? AND name = ?`, [squad.clanId, squad.name])) {
                    return { ok: false, code: Policy.CODE.SQUAD_NAME_TAKEN };
                }
                const result = write(`INSERT INTO ${TABLE}(clanId, name, status, directive, spotId, memberIdsJson, injectedJson,
                    leaderId, partyId, generation, minSize, revision, createdAt, updatedAt)
                    VALUES (?, ?, ?, ?, ?, ?, '{}', 0, NULL, 0, ?, 1, ?, ?)`,
                [squad.clanId, squad.name, squad.status, squad.directive, squad.spotId, JSON.stringify(squad.memberIds),
                    Policy.MIN_MEMBERS, timestamp, timestamp]);
                return { ok: true, row: withMembers(read(Number(result.insertId))) };
            }, 'clan-squad:create');
        },
        saveAuxiliarySquad({ squadId, expectedRevision = null, patch = {} } = {}) {
            const id = Number(squadId);
            if (!Number.isSafeInteger(id) || id <= 0) return Promise.resolve({ ok: false, code: Policy.CODE.SQUAD_NOT_FOUND });
            return inTransaction(() => {
                const current = read(id);
                if (!current) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
                if (expectedRevision !== null && expectedRevision !== undefined
                    && Number(expectedRevision) !== current.revision) return { ok: false, code: Policy.CODE.SQUAD_CHANGED };
                const validation = Policy.validatePatch(patch, current);
                if (!validation.ok) return { ok: false, code: validation.code };
                if (validation.squad.name !== current.name
                    && one(`SELECT id FROM ${TABLE} WHERE clanId = ? AND name = ? AND id <> ?`,
                        [current.clanId, validation.squad.name, id])) {
                    return { ok: false, code: Policy.CODE.SQUAD_NAME_TAKEN };
                }
                const next = validation.squad;
                write(`UPDATE ${TABLE} SET name = ?, status = ?, directive = ?, spotId = ?, memberIdsJson = ?,
                    revision = revision + 1, updatedAt = ? WHERE id = ? AND revision = ?`,
                [next.name, next.status, next.directive, next.spotId, JSON.stringify(next.memberIds), now(), id, current.revision]);
                const row = read(id);
                if (Number(row?.revision) === current.revision) return { ok: false, code: Policy.CODE.SQUAD_CHANGED };
                return { ok: true, row: withMembers(row) };
            }, 'clan-squad:save');
        },
        // The reconcile's own roster write: a member that left the clan or the
        // game is dropped even when the squad falls below its minimum (the caller
        // dissolves the party and pauses the squad); the player's own edit goes
        // through saveAuxiliarySquad and its minimum.
        trimAuxiliarySquadMembers({ squadId, memberIds = [] } = {}) {
            const id = Number(squadId);
            const ids = [...new Set((memberIds || []).map(Number).filter(value => Number.isSafeInteger(value) && value > 0))];
            return inTransaction(() => {
                const current = read(id);
                if (!current) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
                const removed = current.memberIds.filter(value => !ids.includes(value));
                write(`UPDATE ${TABLE} SET memberIdsJson = ?, revision = revision + 1, updatedAt = ?
                    WHERE id = ? AND revision = ?`, [JSON.stringify(ids), now(), id, current.revision]);
                const row = read(id);
                if (Number(row?.revision) === current.revision) return { ok: false, code: Policy.CODE.SQUAD_CHANGED };
                return { ok: true, row: withMembers(row), removed };
            }, 'clan-squad:trim');
        },
        deleteAuxiliarySquad(squadId) {
            const id = Number(squadId);
            return inTransaction(() => {
                const current = read(id);
                if (!current) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
                write(`DELETE FROM ${TABLE} WHERE id = ?`, [id]);
                return { ok: true, row: current };
            }, 'clan-squad:delete');
        },
        deleteClanAuxiliarySquads(clanId) {
            const id = Number(clanId);
            if (!Number.isSafeInteger(id) || id <= 0) return Promise.resolve({ ok: false, code: Policy.CODE.INVALID_CLAN });
            return inTransaction(() => {
                const rows = readClan(id);
                if (rows.length) write(`DELETE FROM ${TABLE} WHERE clanId = ?`, [id]);
                return { ok: true, rows };
            }, 'clan-squad:delete-clan');
        },
        // The party a squad runs in (a form or a dissolve wrote it): its id, the
        // generation it was formed at and the leader that formed it.
        setAuxiliarySquadParty({ squadId, partyId = null, generation = null, leaderId = null } = {}) {
            const id = Number(squadId);
            return inTransaction(() => {
                const current = read(id);
                if (!current) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
                const nextGeneration = generation === null || generation === undefined
                    ? current.generation : Math.max(0, Number(generation) || 0);
                const nextLeader = leaderId === null || leaderId === undefined ? current.leaderId : Number(leaderId) || 0;
                write(`UPDATE ${TABLE} SET partyId = ?, generation = ?, leaderId = ?, revision = revision + 1, updatedAt = ?
                    WHERE id = ? AND revision = ?`,
                [partyId ? String(partyId) : null, nextGeneration, nextLeader, now(), id, current.revision]);
                const row = read(id);
                if (Number(row?.revision) === current.revision) return { ok: false, code: Policy.CODE.SQUAD_CHANGED };
                return { ok: true, row: withMembers(row) };
            }, 'clan-squad:party');
        },
        // The control the squad injected (the "before" of every member it wrote)
        // and for whom: a release restores exactly these.
        saveAuxiliarySquadInjection({ squadId, injected = { version: 1, members: {} } } = {}) {
            const id = Number(squadId);
            const value = { version: 1,
                members: injected?.members && typeof injected.members === 'object' ? injected.members : {} };
            const json = JSON.stringify(value);
            return inTransaction(() => {
                const current = read(id);
                if (!current) return { ok: false, code: Policy.CODE.SQUAD_NOT_FOUND };
                if (String(current.injectedJson || '{}') === json) return { ok: true, changed: false, row: withMembers(current) };
                write(`UPDATE ${TABLE} SET injectedJson = ?, revision = revision + 1, updatedAt = ? WHERE id = ? AND revision = ?`,
                    [json, now(), id, current.revision]);
                const row = read(id);
                if (Number(row?.revision) === current.revision) return { ok: false, code: Policy.CODE.SQUAD_CHANGED };
                return { ok: true, changed: true, row: withMembers(row) };
            }, 'clan-squad:injection');
        }
    };
}

module.exports = { install, create, TABLE, normalizeRow };
