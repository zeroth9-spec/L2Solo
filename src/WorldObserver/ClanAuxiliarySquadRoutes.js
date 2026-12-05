'use strict';
// Auxiliary squads of a player-managed clan: the whole write side of
// ClanSquadService behind the observer's clan routes. The service owns the
// registry, the parties and the control injection, so this module only parses
// the request, maps a service code to an HTTP status and invalidates the
// observer caches after a mutation. Reads need no body; POST and PATCH require
// JSON so a cross-origin browser write stays behind the CORS preflight, while
// DELETE carries no body at all.
const ClanSquadService = require('../GameServer/Clan/Auxiliary/ClanSquadService');
const Policy = require('../GameServer/Clan/Auxiliary/ClanSquadPolicy');
const ClanService = require('../GameServer/Clan/ClanService');

const COLLECTION = /^\/observer\/api\/clan\/(\d+)\/squads$/;
const IMPORT_PRESET = /^\/observer\/api\/clan\/(\d+)\/squads\/import-preset$/;
const EXPORT_PRESET = /^\/observer\/api\/clan\/(\d+)\/squads\/export-preset$/;
const ITEM = /^\/observer\/api\/clan\/(\d+)\/squads\/(\d+)$/;

const BODY_LIMIT = 32768;

// A service code names the answer: a squad that changed under the editor or a
// name the clan already uses is a conflict, a missing squad is 404, a clan that
// is not player-managed (or does not exist) is forbidden. Everything else is a
// validation failure of the payload.
const STATUS_BY_CODE = new Map([
    ['clan_not_player_managed', 403],
    ['squad_not_found', 404],
    ['squad_changed', 409],
    ['squad_name_taken', 409]
]);

function squadMutationStatus(result) {
    if (result?.ok) return 200;
    return STATUS_BY_CODE.get(result?.code) || 400;
}

function methodNotAllowed(response, allow) {
    response.writeHead(405, { Allow: allow });
    response.end();
}

function jsonContent(request) {
    const contentType = String(request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

function fail(response, sendJson, error) {
    sendJson(response, { ok: false, error: error?.message }, Number(error?.statusCode) || 500);
}

function limits() {
    return {
        minMembers: Policy.MIN_MEMBERS,
        maxMembers: Policy.MAX_MEMBERS,
        maxName: Policy.MAX_NAME
    };
}

// The ground of a squad as the player reads it, resolved the same way the
// individual bot controls resolve assignedSpotName (Stage 3): the catalogue
// name, never the raw id the client would otherwise show until it loads spots.
function resolveSpotName(spotId) {
    if (!spotId) return null;
    try {
        const spot = invoke('GameServer/Bot/Population/SpotProfiles').findById(spotId);
        if (spot && spot.raidBoss !== true) return String(spot.name || spot.id);
    } catch (_) { /* the client falls back to the id */ }
    return null;
}

// The clan leader is the preset owner: the client names the clan, the server
// resolves whose .partysave/.partyload is meant.
function leaderOf(clanId) {
    return Number(ClanService.findById(clanId)?.leaderId) || 0;
}

function sendMutation(response, sendJson, invalidateClanBotCaches, promise) {
    promise
        .then((result) => {
            if (result?.ok) invalidateClanBotCaches();
            sendJson(response, result, squadMutationStatus(result));
        })
        .catch((error) => fail(response, sendJson, error));
}

// Returns true when it answered the request.
function clanAuxiliarySquadRoutes(request, response, url, helpers) {
    const { readJsonBody, sendJson, invalidateClanBotCaches } = helpers;
    const pathname = url.pathname;
    const collection = COLLECTION.exec(pathname);
    const importPreset = IMPORT_PRESET.exec(pathname);
    const exportPreset = EXPORT_PRESET.exec(pathname);
    const item = ITEM.exec(pathname);
    if (!collection && !importPreset && !exportPreset && !item) return false;
    const clanId = Number((collection || importPreset || exportPreset || item)[1]);

    // The preset paths are matched before the :squadId pattern on purpose: they
    // are literal segments, and a squad is addressed by a number only.
    if (importPreset || exportPreset) {
        if (request.method !== 'POST') {
            methodNotAllowed(response, 'POST');
            return true;
        }
        if (!jsonContent(request)) {
            sendJson(response, { ok: false, code: 'invalid_content_type' }, 415);
            return true;
        }
        const leaderCharacterId = leaderOf(clanId);
        const pending = importPreset
            ? ClanSquadService.importFromPartyPreset({ clanId, leaderCharacterId })
            : ClanSquadService.exportToPartyPreset({ clanId, leaderCharacterId });
        sendMutation(response, sendJson, invalidateClanBotCaches, pending);
        return true;
    }

    if (collection) {
        if (request.method === 'GET') {
            ClanSquadService.listSquads({ clanId })
                .then((result) => {
                    if (!result?.ok) {
                        sendJson(response, result, squadMutationStatus(result));
                        return;
                    }
                    sendJson(response, {
                        clanId: result.clanId,
                        squads: result.squads.map((squad) => ({ ...squad, spotName: resolveSpotName(squad.spotId) })),
                        directives: [...Policy.DIRECTIVES],
                        limits: limits()
                    }, 200);
                })
                .catch((error) => fail(response, sendJson, error));
            return true;
        }
        if (request.method !== 'POST') {
            methodNotAllowed(response, 'GET, POST');
            return true;
        }
        if (!jsonContent(request)) {
            sendJson(response, { ok: false, code: 'invalid_content_type' }, 415);
            return true;
        }
        readJsonBody(request, BODY_LIMIT)
            .then((payload) => ClanSquadService.createSquad({
                clanId,
                name: payload?.name,
                memberIds: payload?.memberIds,
                directive: payload?.directive,
                spotId: payload?.spotId,
                status: payload?.status
            }))
            .then((result) => {
                if (result?.ok) invalidateClanBotCaches();
                sendJson(response, result, squadMutationStatus(result));
            })
            .catch((error) => fail(response, sendJson, error));
        return true;
    }

    const squadId = Number(item[2]);
    if (request.method === 'DELETE') {
        sendMutation(response, sendJson, invalidateClanBotCaches,
            ClanSquadService.deleteSquad({ clanId, squadId }));
        return true;
    }
    if (request.method !== 'PATCH') {
        methodNotAllowed(response, 'PATCH, DELETE');
        return true;
    }
    if (!jsonContent(request)) {
        sendJson(response, { ok: false, code: 'invalid_content_type' }, 415);
        return true;
    }
    readJsonBody(request, BODY_LIMIT)
        .then((payload) => ClanSquadService.updateSquad({
            clanId,
            squadId,
            expectedRevision: payload?.expectedRevision,
            patch: payload?.patch
        }))
        .then((result) => {
            if (result?.ok) invalidateClanBotCaches();
            sendJson(response, result, squadMutationStatus(result));
        })
        .catch((error) => fail(response, sendJson, error));
    return true;
}

module.exports = clanAuxiliarySquadRoutes;
