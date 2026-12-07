'use strict';

// The C4 greeting a peaceful NPC gives, restored from the original datapack by
// scripts/build-c4-npc-dialogues.js. NpcTalk still decides which buttons this
// server implements; this service puts the authored text above them, so
// data/Html keeps its own stubs and the upstream files stay untouched.
//
// Only two controls survive the import, and both live here:
//   c4-chat <selfId> <page>  the NPC's own lore subpages, page 0 is the greeting
//   c4-territory-status      the live lord and tax rate of the castle territory

const DIALOGUES = require('../../../data/c4-npc-dialogues.json');
const HtmlKit = require('./Generics/HtmlKit');

const ServerResponse = invoke('GameServer/Network/Response');

const ANCHOR_AT = /<a\b[^>]*>/i;
// The heading a page opens with ("Captain Gilbert:<br>"), which the imported
// text above already carries.
const HEADLINE = /^\s*[^<>]{0,80}:\s*(?:<br\s*\/?>\s*)?/;
const WRAPPER = /<\/?(?:html|body|center)\b[^>]*>/gi;
const WAREHOUSE = /bypass -h warehouse (?:clan-)?(?:deposit|withdraw)\b/;

const karma = () => invoke('GameServer/Karma');
const clans = () => invoke('GameServer/Clan/ClanService');
const world = () => invoke('GameServer/World/World');
const npcIndex = () => invoke('GameServer/World/NpcObjectIndex');
const templePriests = () => invoke('GameServer/World/C4TemplePriests');
const npcTalk = () => invoke('GameServer/World/Generics/NpcTalk');

const dialogue = (selfId) => DIALOGUES.npc[Number(selfId)] || null;

// The client breaks a line on <br> and on <br1>; two links written one after
// another would otherwise run together as a single line of text.
function separateLinks(html) {
    return String(html ?? '')
        .replace(/<br1>/gi, '<br>')
        .replace(/<\/a>(?!\s*<br)/gi, '</a><br>');
}

// Blocks are joined with a blank line; a page that already ended in a break
// would otherwise open a hole.
function collapse(html) {
    return String(html ?? '').replace(/(?:<br>){3,}/g, '<br><br>');
}

function bodyOf(html) {
    const match = /<body[^>]*>([\s\S]*)<\/body>/i.exec(String(html ?? ''));
    return (match ? match[1] : String(html ?? '')).replace(WRAPPER, '');
}

// What of the page NpcTalk built still belongs on the screen: its buttons and
// the lines that explain them. A stub's own greeting is dropped because the C4
// text replaces it, except where the page is a menu of its own (a temple
// priest's race list) or a set of captions (the two warehouse windows, which
// look identical without "Personal"/"Clan" above them).
function serverTail(body, keepProse) {
    let text = body;
    if (keepProse) text = text.replace(HEADLINE, '');
    else {
        const at = text.search(ANCHOR_AT);
        // A page with no control at all (noquest.html) says nothing that the C4
        // text does not say better.
        if (at < 0) return '';
        text = text.slice(at);
    }
    return separateLinks(text).trim();
}

// The pack's `-pk` page is the refusal a character with karma meets; it opens
// with the same heading as the greeting, so only its words are added, as a
// warning: the NPC's services still answer, exactly as the rest of the server.
function warningOf(entry) {
    return entry?.pk ? separateLinks(entry.pk.replace(HEADLINE, '')).trim() : '';
}

// The greeting page of a peaceful NPC, with the buttons this server implements
// below the C4 text. Any page NpcTalk built for an NPC without C4 data is
// returned untouched.
function decorate(baseHtml, session, npc) {
    const selfId = Number(npc?.fetchSelfId?.());
    const entry = dialogue(selfId);
    if (!entry) return baseHtml;
    const parts = [separateLinks(entry.main)];
    if (karma().closesTowns(session?.actor?.fetchKarma?.())) {
        const warning = warningOf(entry);
        if (warning) parts.push(warning);
    }
    const body = bodyOf(baseHtml);
    const tail = serverTail(body, templePriests().handles(selfId) || WAREHOUSE.test(body));
    if (tail) parts.push(tail);
    return collapse(`<html><body>${parts.join('<br><br>')}</body></html>`);
}

function facadeOf(talk) {
    if (!talk) return null;
    return {
        fetchSelfId: () => talk.selfId,
        fetchId: () => talk.objectId,
        fetchName: () => talk.name,
        fetchTitle: () => talk.title
    };
}

// Back out of a subpage: re-entering the NPC keeps every button of the greeting
// live (a quest branch, a shop, a warehouse), so the world's own NPC is used
// whenever it still stands where the player left it.
function reopen(session, talk) {
    const live = talk?.objectId === undefined ? null : npcIndex().find(world(), talk.objectId);
    const bridge = live || facadeOf(talk);
    if (!bridge) return false;
    npcTalk()(session, bridge);
    return true;
}

// `c4-chat <selfId> <page>`: page 0 is the greeting again, another page is one
// of the NPC's C4 lore subpages.
function chat(session, talk, page) {
    const selfId = Number(talk?.selfId);
    const entry = dialogue(selfId);
    if (!entry || !session?.actor) return false;
    const key = String(page ?? '0');
    if (key === '0') return reopen(session, talk);
    const text = entry.pages?.[key];
    if (!text) return false;
    const back = `<a action="bypass -h c4-chat ${selfId} 0">Back</a>`;
    const html = text.includes(`c4-chat ${selfId} `) ? text : `${text}<br>${back}`;
    session.dataSendToMe(ServerResponse.npcHtml(talk.objectId, `<html><body>${collapse(html)}</body></html>`));
    session.dataSendToMe(ServerResponse.actionFailed());
    return true;
}

// The C4 "See the Lord and get the tax rate information" link: the castle that
// holds the NPC's territory, its lord and the rate charged there today.
function territoryStatus(session, talk) {
    const Rules = invoke('GameServer/Siege/Rules');
    const Runtime = invoke('GameServer/Siege/Runtime');
    const npc = talk?.objectId === undefined ? null : npcIndex().find(world(), talk.objectId);
    const point = npc
        ? { locX: Number(npc.fetchLocX?.() || 0), locY: Number(npc.fetchLocY?.() || 0) }
        : { locX: Number(session?.actor?.fetchLocX?.() || 0), locY: Number(session?.actor?.fetchLocY?.() || 0) };
    const castleId = Rules.territoryCastleId(point);
    const castle = Rules.CASTLES.find((entry) => entry.id === castleId) || null;
    const state = castle ? Runtime.status(castle.id) : null;
    const owner = state?.owner ? clans().findById(Number(state.owner)) : null;
    const lines = [];
    if (castle) {
        lines.push(`<center>${HtmlKit.esc(castle.name)} Castle</center>`);
        lines.push(`Castle lord: ${HtmlKit.esc(owner?.name || 'NPC garrison')}`);
        lines.push(`Tax rate: ${Number(state?.residence?.tax || 0)}%`);
    } else {
        lines.push('This place pays no tax to a castle.');
    }
    lines.push(`<a action="bypass -h c4-chat ${Number(talk?.selfId || 0)} 0">Back</a>`);
    session.dataSendToMe(ServerResponse.npcHtml(
        talk?.objectId ?? 0,
        `<html><body>${lines.join('<br>')}<br></body></html>`
    ));
    session.dataSendToMe(ServerResponse.actionFailed());
    return true;
}

module.exports = { decorate, chat, territoryStatus, dialogue };
