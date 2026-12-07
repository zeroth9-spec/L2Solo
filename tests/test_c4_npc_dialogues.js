const assert = require('assert');

require('../src/Global');

const Service = invoke('GameServer/World/C4NpcDialogueService');
const TemplePriests = invoke('GameServer/World/C4TemplePriests');
const DIALOGUES = require('../data/c4-npc-dialogues.json');

const MAX_PAGE = 8192;
const ALLOWED_ACTION = /^bypass -h c4-(?:chat \d+ \d+|territory-status)$/;

// 1. The table is consistent: every row is stored under its own NPC id, and no
// L2J control survived the import (the whole point of the runtime rewrite).
const ids = Object.keys(DIALOGUES.npc);
assert.ok(ids.length > 700, `the C4 import must cover the peaceful NPCs, got ${ids.length}`);
assert.strictEqual(DIALOGUES.header.schema, 1);
assert.strictEqual(DIALOGUES.header.idShift, -23000);
assert.strictEqual(Number(DIALOGUES.header.counts.npcs), ids.length);
let pageCount = 0;
let pkCount = 0;
for (const key of ids) {
    const entry = DIALOGUES.npc[key];
    assert.strictEqual(String(Number(key)), key, `NPC key ${key} must be a plain numeric id`);
    assert.ok(entry.main && entry.main.length > 0, `NPC ${key} must keep a greeting`);
    assert.deepStrictEqual(Object.keys(entry).filter((field) => !['folder', 'main', 'pages', 'pk'].includes(field)), [],
        `NPC ${key} must not carry unknown fields`);
    const fragments = [entry.main, entry.pk || '', ...Object.values(entry.pages || {})];
    for (const fragment of fragments) {
        assert.ok(fragment.length <= MAX_PAGE - 512, `NPC ${key} page exceeds the client limit: ${fragment.length}`);
        assert.doesNotMatch(fragment, /%[a-zA-Z_]/, `NPC ${key} keeps an unsubstituted L2J variable`);
        assert.doesNotMatch(fragment, /<button|<img/i, `NPC ${key} keeps an L2J widget`);
        assert.doesNotMatch(fragment, /npc_%objectId%/i, `NPC ${key} keeps an L2J bypass`);
    }
    for (const action of entry.main.matchAll(/action="([^"]*)"/gi)) {
        assert.match(action[1], ALLOWED_ACTION, `NPC ${key} greeting carries the alien action "${action[1]}"`);
    }
    for (const [page, text] of Object.entries(entry.pages || {})) {
        pageCount += 1;
        assert.match(page, /^\d+$/, `NPC ${key} subpage ${page} must be a numeric C4 page name`);
        for (const action of text.matchAll(/action="([^"]*)"/gi)) {
            assert.match(action[1], ALLOWED_ACTION, `NPC ${key} page ${page} carries the alien action "${action[1]}"`);
            // 2. Navigation integrity: a `c4-chat` link never points at a page
            // that was dropped, wherever it stands in the tree.
            const target = /^bypass -h c4-chat (\d+) (\d+)$/.exec(action[1]);
            assert.strictEqual(Number(target[1]), Number(key), `NPC ${key} page ${page} links to another NPC`);
            if (target[2] !== '0') assert.ok(entry.pages[target[2]], `NPC ${key} page ${page} links to missing page ${target[2]}`);
        }
    }
    for (const action of entry.main.matchAll(/bypass -h c4-chat \d+ (\d+)/gi)) {
        if (action[1] !== '0') assert.ok(entry.pages?.[action[1]], `NPC ${key} greeting links to missing page ${action[1]}`);
    }
    if (entry.pk) {
        pkCount += 1;
        assert.doesNotMatch(entry.pk, /action=/, `NPC ${key} karma page must be plain words`);
    }
}
assert.strictEqual(DIALOGUES.header.counts.pages, pageCount, 'the header must count the stored lore pages');
assert.strictEqual(DIALOGUES.header.counts.pk, pkCount, 'the header must count the stored karma pages');
assert.ok(pageCount > 250, `the import must keep the lore subpages, got ${pageCount}`);
assert.ok(pkCount > 100, `the import must keep the karma pages, got ${pkCount}`);

// 3. Known NPCs speak with their own words, not a neighbouring id's.
assert.match(DIALOGUES.npc[7001].main, /^Trader Lector:<br>May I give you a piece of advice\?/);
assert.match(DIALOGUES.npc[7039].main, /^Captain Gilbert:<br>Nice to meet you, young friend/);
assert.match(DIALOGUES.npc[7070].main, /^High Priest Sylvain:<br>Welcome to the warm bosom of Einhasad/);
assert.match(DIALOGUES.npc[7005].main, /^Warehouse Keeper Wilford:<br>Welcome to the Iron Gate/);
assert.match(DIALOGUES.npc[7080].main, /^Gatekeeper Clarissa:<br>/);
assert.match(DIALOGUES.npc[7039].pages['1'], /The lighthouse was built by the Elves long ago/);
assert.match(DIALOGUES.npc[7001].pk, /I have nothing to sell to a scoundrel like you/);
assert.ok(DIALOGUES.npc[7039].main.includes('c4-territory-status'), 'a town guard must offer the live tax report');
assert.strictEqual(DIALOGUES.npc[7116], undefined, 'NPC 7116 has no C4 page and must stay on its own stub');


// NpcTalk hands the page it built to decorate(); these are the pieces it builds.
const MERCHANT_PAGE = '<html><body>\nTrader Lector:<br>\nWelcome! I deal in weapons suitable for young adventurers like you. '
    + 'What can I do for you today?<br>\n<a action="bypass -h buy-shop npc">Buy Weapons</a><br>\n'
    + '<a action="bypass -h sell-shop">Sell items</a><br>\n<a action="bypass -h html 7001-quest">Quest</a>\n</body></html>';
const WAREHOUSE_PAGE = '<html><body><center><br>Personal Warehouse<br><br>'
    + '<a action="bypass -h warehouse deposit">Deposit item</a><br>'
    + '<a action="bypass -h warehouse withdraw">Withdraw item</a><br>Clan Warehouse<br><br>'
    + '<a action="bypass -h warehouse clan-deposit">Deposit item</a><br>'
    + '<a action="bypass -h warehouse clan-withdraw">Withdraw item</a></center></body></html>';
const PRIEST_PAGE = '<html><body>\n    High Priest Sylvain:<br>\n    The gods watch over all who seek to master their destiny. '
    + 'I am Sylvain, High Priest of Dion. If you have reached Level 20, 40, or 76, I can guide you through the Class '
    + 'Transfer ritual to unlock new power.<br>\n    Please select your race:<br>\n'
    + '    <a action="bypass -h change-class menu human">Humans</a><br1>\n'
    + '    <a action="bypass -h change-class menu elven">Elves</a><br1>\n'
    + '    <a action="bypass -h change-class menu darkelven">Dark Elves</a><br1>\n'
    + '    <a action="bypass -h change-class menu orcdwarf">Orcs & Dwarves</a><br><br>\n'
    + '    <a action="bypass -h clan menu">Clan</a>\n</body></html>';

const ServerResponse = invoke('GameServer/Network/Response');
const npcHtml = ServerResponse.npcHtml;
ServerResponse.npcHtml = (objectId, html) => ({ objectId, html });

function sessionAt(locX = 83400, locY = 147943, karmaValue = 0) {
    const packets = [];
    return {
        actor: {
            fetchKarma: () => karmaValue, fetchClan: () => null, fetchId: () => 1, fetchLevel: () => 10,
            fetchLocX: () => locX, fetchLocY: () => locY
        },
        questStatesLoaded: true,
        questStates: new Map(),
        packets,
        dataSendToMe(packet) { packets.push(packet); }
    };
}

const npcOf = (selfId) => ({ fetchSelfId: () => selfId });
const plain = sessionAt();

// 4. The greeting replaces the stub's prose but never its buttons, and every
// live control keeps a line of its own.
const merchant = Service.decorate(MERCHANT_PAGE, plain, npcOf(7001));
assert.match(merchant, /^<html><body>Trader Lector:<br>May I give you a piece of advice\?/);
assert.ok(!merchant.includes('Welcome! I deal in weapons'), 'the stub greeting must give way to the C4 text');
assert.ok(merchant.includes('<a action="bypass -h buy-shop npc">Buy Weapons</a>'), 'the live shop must stay');
assert.ok(merchant.includes('<a action="bypass -h sell-shop">Sell items</a>'), 'the live sell list must stay');
assert.ok(merchant.includes('<a action="bypass -h html 7001-quest">Quest</a>'), 'the quest branch must stay');
assert.match(merchant, /Buy Weapons<\/a><br>\s*<a action="bypass -h sell-shop"/, 'two controls must not share a line');
assert.ok(merchant.length < MAX_PAGE, `the decorated greeting must fit the client page, got ${merchant.length}`);

// 5. The two warehouse windows stay distinguishable.
const warehouse = Service.decorate(WAREHOUSE_PAGE, plain, npcOf(7005));
assert.match(warehouse, /^<html><body>Warehouse Keeper Wilford:<br>Welcome to the Iron Gate/);
assert.ok(warehouse.indexOf('Personal Warehouse') < warehouse.indexOf('Clan Warehouse'), 'the personal window comes first');
assert.match(warehouse, /Personal Warehouse(?:<br>)+<a action="bypass -h warehouse deposit">Deposit item<\/a>/);
assert.match(warehouse, /Clan Warehouse(?:<br>)+<a action="bypass -h warehouse clan-deposit">Deposit item<\/a>/);
assert.strictEqual((warehouse.match(/Deposit item/g) || []).length, 2);

// 6. A temple priest keeps its own menu text above the imported greeting.
assert.ok(TemplePriests.handles(7070));
const priest = Service.decorate(PRIEST_PAGE, plain, npcOf(7070));
assert.match(priest, /Welcome to the warm bosom of Einhasad/);
assert.match(priest, /Please select your race:/, 'the class transfer menu keeps its instructions');
assert.match(priest, /change-class menu human/, 'the class transfer links must stay');
assert.match(priest, /bypass -h clan menu/, 'the clan menu must stay');
assert.strictEqual(priest.split('High Priest Sylvain:').length - 1, 1, 'the stub must not repeat the heading');

// 7. An NPC the pack does not describe is served exactly as before.
assert.strictEqual(Service.decorate(MERCHANT_PAGE, plain, npcOf(1)), MERCHANT_PAGE);
// A page with no control of its own (noquest.html) adds nothing to the C4 text.
const NOQUEST_PAGE = '<html><body>\n    You are either not on a quest that involves this NPC, or you don\'t meet '
    + 'this NPC\'s minimum quest requirements.<br>\n</body></html>';
const rift = Service.decorate(NOQUEST_PAGE, plain, npcOf(8488));
assert.strictEqual(rift.includes('You are either not on a quest'), false, 'the noquest line must not pad the greeting');
assert.match(rift, /c4-chat 8488 2/, 'the C4 lore links must survive on such an NPC');

// 7b. A gatekeeper keeps its whole menu: travel, diamonds and the quest branch
// must survive under the C4 greeting, and the generic line gives way to it.
const GatekeeperTeleports = invoke('GameServer/World/C4GatekeeperTeleports');
const gatekeeperMenu = GatekeeperTeleports.menu(7080, true);
const gatekeeper = Service.decorate(gatekeeperMenu, plain, npcOf(7080));
assert.match(gatekeeper, /^<html><body>Gatekeeper Clarissa:<br>We Gatekeepers use the will of the Gods/);
for (const action of ['gatekeeper-teleport', 'diamond-exchange', 'gatekeeper-quest']) {
    assert.ok(gatekeeper.includes(`<a action="bypass -h ${action}">`), `gatekeeper 7080 must keep ${action}`);
}
assert.strictEqual(gatekeeper.includes('How can I help you?'), false, 'the C4 text replaces the generic line');
assert.ok(gatekeeper.length < MAX_PAGE, `the decorated gatekeeper menu must fit the client page, got ${gatekeeper.length}`);

// 8. Karma adds the pack's refusal as a warning line; nothing is locked.
const warned = Service.decorate(MERCHANT_PAGE, sessionAt(83400, 147943, 1), npcOf(7001));
assert.match(warned, /I have nothing to sell to a scoundrel like you/);
assert.strictEqual(warned.split('Trader Lector:').length - 1, 1, 'the karma line must not repeat the heading');
assert.match(warned, /buy-shop npc/, 'the karma line is a warning, not a lock');
assert.strictEqual(merchant.includes('scoundrel'), false, 'a neutral character must not read the refusal');


// 9. Lore subpages open, keep their own navigation, and refuse a page the pack
// does not ship.
const reader = sessionAt();
const guard = { selfId: 7039, objectId: 500000, name: 'Gilbert', title: 'Captain' };
assert.strictEqual(Service.chat(reader, guard, '1'), true);
assert.match(reader.packets[0].html, /The lighthouse was built by the Elves long ago/);
assert.match(reader.packets[0].html, /<a action="bypass -h c4-chat 7039 0">Return<\/a>/);
assert.strictEqual(Service.chat(reader, guard, '9'), false, 'a page the pack does not ship must be refused');

// 10. Page 0 is the greeting again, so its buttons work from a subpage too.
const back = sessionAt();
assert.strictEqual(Service.chat(back, { selfId: 7070, objectId: -1, name: 'Sylvain', title: 'High Priest' }, '0'), true);
assert.match(back.packets[0].html, /Welcome to the warm bosom of Einhasad/);
assert.match(back.packets[0].html, /change-class menu human/, 'Back must rebuild the live menu, not a cached page');

// 11. The tax report follows the castle that holds the territory, and says so
// when there is none.
const territory = sessionAt();
assert.strictEqual(Service.territoryStatus(territory, { selfId: 7001, objectId: -1 }), true);
assert.match(territory.packets[0].html, /Giran Castle/);
assert.match(territory.packets[0].html, /Castle lord: /);
assert.match(territory.packets[0].html, /Tax rate: \d+%/);
assert.match(territory.packets[0].html, /<a action="bypass -h c4-chat 7001 0">Back<\/a>/);
const field = sessionAt(-100000, -100000);
assert.strictEqual(Service.territoryStatus(field, { selfId: 7001, objectId: -1 }), true);
assert.match(field.packets[0].html, /This place pays no tax to a castle/);

// 12. Even the longest imported greeting still fits beside the live buttons.
const longest = ids.reduce((best, id) => DIALOGUES.npc[id].main.length > DIALOGUES.npc[best].main.length ? id : best, ids[0]);
const biggest = Service.decorate('<html><body><a action="bypass -h buy-shop npc">Buy</a></body></html>', plain, npcOf(Number(longest)));
assert.ok(biggest.length < MAX_PAGE, `NPC ${longest} must fit the client page, got ${biggest.length}`);

ServerResponse.npcHtml = npcHtml;
console.log('test_c4_npc_dialogues: ok');

