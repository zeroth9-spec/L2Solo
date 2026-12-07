'use strict';
// Builds data/c4-npc-dialogues.json from the L2J_Mobius_C4_ScionsOfDestiny html
// datapack. A C4 source page 30xxx.htm belongs to the NPC this server knows as
// 7xxx (the Mobius ids are 23000 higher), so only peaceful NPCs already present
// in the catalog are imported. Every L2J bypass is stripped: NpcTalk keeps the
// live server buttons and C4NpcDialogueService merges them with the C4 text.
//
//   node scripts/build-c4-npc-dialogues.js <path-to-datapack-html> [--name pack] [--out file]
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ID_SHIFT = 23000;
const DEFAULT_OUTPUT = 'data/c4-npc-dialogues.json';
// A specialised folder wins over default when one NPC is authored twice.
const FOLDERS = ['guard', 'merchant', 'warehouse', 'trainer', 'villagemaster', 'teleporter',
    'adventurer_guildsman', 'fisherman', 'petmanager', 'default', 'observation'];
// The C4 client truncates an NPC page at 8192 characters; the runtime adds the
// live server buttons and a Back link below the imported text.
const MAX_PAGE_LENGTH = 8192;
const CONTROL_RESERVE = 512;
const MIN_LORE_LENGTH = 40;
const OWN_VARIABLES = /%(?:npcname|playername)%/gi;
const FOREIGN_VARIABLE = /%[a-zA-Z_][a-zA-Z0-9_]*%/;
const CHAT_ACTION = /npc_%objectId%_Chat\s+(\d+)/i;
const TERRITORY_ACTION = /npc_%objectId%_TerritoryStatus/i;

function usage(message) {
    if (message) console.error(message);
    console.error('usage: node scripts/build-c4-npc-dialogues.js <path-to-datapack-html> [--name pack] [--out file]');
    process.exit(1);
}

function outputOf(argv) {
    const at = argv.indexOf('--out');
    return at >= 0 && argv[at + 1] ? argv[at + 1] : DEFAULT_OUTPUT;
}

const FLAGS = new Set(['--out', '--name']);
const argv = process.argv.slice(2);
const sourceArgument = argv.find((value, index) => !value.startsWith('--') && !FLAGS.has(argv[index - 1]));
if (!sourceArgument) usage();
const SOURCE = path.resolve(sourceArgument);
if (!fs.existsSync(SOURCE) || !fs.statSync(SOURCE).isDirectory()) {
    usage(`"${SOURCE}" is not a directory`);
}
const outputFile = outputOf(argv);

// The pack name goes into the file header so a regeneration is traceable.
function packNameOf(cli) {
    const at = cli.indexOf('--name');
    if (at >= 0 && cli[at + 1]) return cli[at + 1];
    const base = path.basename(SOURCE);
    const parent = path.basename(path.dirname(SOURCE));
    if (base.toLowerCase() !== 'html') return base;
    // .../L2J_Mobius_C4_ScionsOfDestiny/html names the pack; .../1/html does not.
    return parent.length > 3 && /[a-z]/i.test(parent) ? parent : base;
}

require(path.join(ROOT, 'src/Global'));

function attribute(openTag, name) {
    const quoted = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i').exec(openTag)
        || new RegExp(`${name}\\s*=\\s*'([^']*)'`, 'i').exec(openTag);
    return quoted ? quoted[1] : '';
}

function actionOf(anchor) {
    return attribute(anchor, 'action');
}

function labelOf(anchor) {
    const inner = anchor.replace(/^<a\b[^>]*>/i, '').replace(/<\/a>$/i, '');
    return inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function visibleText(html) {
    return String(html)
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

function hasForeignVariable(html) {
    return FOREIGN_VARIABLE.test(String(html).replace(OWN_VARIABLES, ''));
}

// One C4 page reduced to the text this server can serve: `Chat <n>` becomes the
// runtime navigation bypass, `TerritoryStatus` becomes the live report, and every
// other L2J control is dropped. `validPages` decides which lore links survive, so
// a page is never rewritten before the page set it points into is settled.
function cleanFragment(source, npcId, validPages) {
    let html = String(source)
        .replace(/<title>[\s\S]*?<\/title>/gi, ' ')
        .replace(/<\/?(?:html|body)\b[^>]*>/gi, ' ');
    html = html.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, (anchor) => {
        const action = actionOf(anchor);
        const label = labelOf(anchor);
        const chat = CHAT_ACTION.exec(action);
        if (chat) {
            if (chat[1] !== '0' && !validPages.has(chat[1])) return '';
            return `<a action="bypass -h c4-chat ${npcId} ${chat[1]}">${label}</a>`;
        }
        if (TERRITORY_ACTION.test(action)) {
            return `<a action="bypass -h c4-territory-status">${label}</a>`;
        }
        return '';
    });
    html = html.replace(/<button\b[^>]*>[\s\S]*?<\/button>/gi, '');
    html = html.replace(/<center>\s*<\/center>/gi, '');
    html = html.replace(/<\/?center>/gi, '');
    html = html.replace(/\s*\r?\n\s*/g, ' ');
    html = html.replace(/[ \t]{2,}/g, ' ');
    html = html.replace(/<br\s*\/?>\s+/gi, '<br>');
    html = html.replace(/(?:<br\s*\/?>\s*){3,}/gi, '<br><br>');
    html = html.replace(/^(?:\s|<br\s*\/?>|<br1>)+/i, '').replace(/(?:\s|<br\s*\/?>|<br1>)+$/i, '');
    return html.trim();
}

// Only NPCs the server already spawns are imported: a C4 page for a castle
// servant, a clan hall manager or a service NPC owned by Siege/ClanHall is not
// this dialogue's business, and an unknown id would only produce dead text.
function catalog() {
    const DataCache = invoke('GameServer/DataCache');
    DataCache.init();
    const peaceful = new Map();
    for (const npc of DataCache.npcs) {
        const kind = String(npc.template?.kind || '');
        if (npc.template?.hostile !== false || kind === 'Monster' || kind === 'Boss') continue;
        const selfId = Number(npc.selfId);
        if (!Number.isFinite(selfId) || peaceful.has(selfId)) continue;
        peaceful.set(selfId, { name: String(npc.template?.name || '').trim(), kind });
    }
    return peaceful;
}

function ownedIds() {
    const owned = new Set([8126, 8225]);
    const services = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/World/c4_castle_services.json'), 'utf8'));
    for (const castle of services.castles || []) for (const row of castle.npcs || []) owned.add(Number(row[1]));
    const sieges = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/World/c4_castle_sieges.json'), 'utf8'));
    for (const npc of sieges.npcs || []) owned.add(Number(npc.selfId));
    const halls = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/Npcs/clan_halls.json'), 'utf8'));
    for (const npc of halls) owned.add(Number(npc.selfId));
    return owned;
}

function localId(mobiusId, peaceful, owned) {
    // Castle servants, clan-hall managers and Mammon/Arena keep their own dialogs.
    for (const candidate of [mobiusId - ID_SHIFT, mobiusId]) {
        if (owned.has(candidate)) return 0;
        if (peaceful.has(candidate)) return candidate;
    }
    return 0;
}

function collect(peaceful, owned) {
    const entries = new Map();
    const stats = { folders: [], numeric: 0, nonNumeric: 0, absent: 0, foreign: 0 };
    for (const folder of FOLDERS) {
        const directory = path.join(SOURCE, folder);
        if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) continue;
        stats.folders.push(folder);
        const groups = new Map();
        for (const file of fs.readdirSync(directory)) {
            if (!file.toLowerCase().endsWith('.htm')) continue;
            const match = /^(\d+)(?:-([a-z0-9]+))?\.htm$/i.exec(file);
            if (!match) {
                stats.nonNumeric += 1;
                continue;
            }
            stats.numeric += 1;
            const mobiusId = Number(match[1]);
            if (!groups.has(mobiusId)) groups.set(mobiusId, []);
            groups.get(mobiusId).push({ suffix: match[2] ? match[2].toLowerCase() : null, file });
        }
        for (const [mobiusId, group] of groups) {
            const selfId = localId(mobiusId, peaceful, owned);
            if (!selfId) {
                stats.absent += 1;
                continue;
            }
            // A specialised folder claimed this NPC first (FOLDERS priority).
            if (entries.has(selfId)) continue;
            const raw = { folder, main: null, pk: null, pages: new Map() };
            for (const item of group) {
                const text = fs.readFileSync(path.join(directory, item.file), 'utf8');
                if (item.suffix === null) raw.main = raw.main ?? text;
                else if (item.suffix === 'pk') raw.pk = raw.pk ?? text;
                else raw.pages.set(item.suffix, text);
            }
            entries.set(selfId, raw);
        }
    }
    return { entries, stats };
}

function usable(fragment) {
    if (!fragment) return false;
    if (fragment.length > MAX_PAGE_LENGTH - CONTROL_RESERVE) return false;
    if (hasForeignVariable(fragment)) return false;
    return visibleText(fragment).length >= MIN_LORE_LENGTH;
}

// Settles the page set of one NPC. Page -1 can lead to page 2 while page 2 holds
// nothing but L2J buttons: dropping 2 costs -1 its only link, and -1 goes too.
// Rebuilding until no page changes leaves no dangling `c4-chat` reference.
function settledPages(raw, selfId) {
    const valid = new Set(raw.pages.keys());
    let dropped = 0;
    for (let pass = 0; pass < 16; pass += 1) {
        let changed = false;
        for (const key of [...valid]) {
            if (usable(cleanFragment(raw.pages.get(key), selfId, valid))) continue;
            valid.delete(key);
            dropped += 1;
            changed = true;
        }
        if (!changed) break;
    }
    return { valid, dropped };
}

function buildEntry(selfId, raw) {
    const { valid, dropped } = settledPages(raw, selfId);
    const pages = {};
    for (const key of [...valid].sort((a, b) => Number(a) - Number(b))) {
        pages[key] = cleanFragment(raw.pages.get(key), selfId, valid);
    }
    const main = raw.main ? cleanFragment(raw.main, selfId, valid) : '';
    if (!usable(main)) return null;
    // The pack also ships pages that only a non-numeric L2J branch reaches
    // (`Chat noteach`), which this server has no bypass for: keep what the
    // greeting can actually walk to.
    const reachable = reachablePages(selfId, main, pages);
    for (const key of Object.keys(pages)) if (!reachable.has(key)) delete pages[key];
    const entry = { folder: raw.folder, main };
    if (Object.keys(pages).length) entry.pages = pages;
    const pk = raw.pk ? cleanFragment(raw.pk, selfId, new Set()) : '';
    if (pk) entry.pk = pk;
    return { entry, dropped: dropped + valid.size - reachable.size };
}

function reachablePages(selfId, main, pages) {
    const reachable = new Set();
    const queue = [main];
    const pattern = new RegExp(`c4-chat ${selfId} (\\d+)`, 'g');
    while (queue.length) {
        for (const match of queue.pop().matchAll(pattern)) {
            const key = match[1];
            if (key === '0' || reachable.has(key) || !pages[key]) continue;
            reachable.add(key);
            queue.push(pages[key]);
        }
    }
    return reachable;
}

// The C4 headline ("Captain Gilbert:") against the catalog row, to surface an id
// that maps to the wrong NPC. Alternate spellings of the same name are expected.
function headlineOf(fragment) {
    return visibleText(fragment.split(/<br\s*\/?>/i)[0]).toLowerCase();
}

const harmonious = (fragment, name) => {
    const headline = headlineOf(fragment);
    const expected = name.toLowerCase().trim();
    return expected.length > 0 && headline.includes(expected);
};

function main() {
    const peaceful = catalog();
    const owned = ownedIds();
    const { entries, stats } = collect(peaceful, owned);
    const dialogues = new Map();
    const report = { matched: 0, noMain: 0, pages: 0, droppedPages: 0, pk: 0, territory: 0, mismatches: [] };
    for (const [selfId, raw] of entries) {
        const built = buildEntry(selfId, raw);
        if (!built) {
            report.noMain += 1;
            continue;
        }
        report.matched += 1;
        report.droppedPages += built.dropped;
        report.pages += Object.keys(built.entry.pages || {}).length;
        if (built.entry.pk) report.pk += 1;
        if (built.entry.main.includes('c4-territory-status')) report.territory += 1;
        if (!harmonious(built.entry.main, peaceful.get(selfId).name)) {
            report.mismatches.push(`${selfId} ${peaceful.get(selfId).name} :: ${headlineOf(built.entry.main).slice(0, 60)}`);
        }
        dialogues.set(selfId, built.entry);
    }
    const ordered = {};
    for (const selfId of [...dialogues.keys()].sort((a, b) => a - b)) ordered[selfId] = dialogues.get(selfId);
    const packName = packNameOf(argv);
    const payload = {
        header: {
            schema: 1,
            generator: 'scripts/build-c4-npc-dialogues.js',
            source: packName,
            idShift: -ID_SHIFT,
            builtAt: new Date().toISOString(),
            counts: {
                npcs: dialogues.size,
                mains: report.matched,
                pages: report.pages,
                pk: report.pk,
                territory: report.territory
            }
        },
        npc: ordered
    };
    const target = path.join(ROOT, outputFile);
    fs.writeFileSync(target, JSON.stringify(payload) + '\n');
    const size = fs.statSync(target).size;
    console.log(`source ${SOURCE} (${packName})`);
    console.log(`folders ${stats.folders.join(', ')}`);
    console.log(`files scanned ${stats.numeric} numeric, ${stats.nonNumeric} skipped as non-numeric`);
    console.log(`NPC without a known catalog id ${stats.absent}`);
    console.log(`dialogues ${dialogues.size}: ${report.matched} greetings, ${report.pages} lore pages `
        + `(${report.droppedPages} dropped as empty), ${report.pk} pk variants, ${report.territory} tax reports`);
    console.log(`NPC with pages that had no usable greeting ${report.noMain}`);
    console.log(`wrote ${outputFile} (${(size / 1024).toFixed(0)} KiB)`);
    const mismatches = report.mismatches.sort();
    if (mismatches.length) {
        console.log(`headline differs from the catalog name for ${mismatches.length} NPC (expected for alternate spellings):`);
        for (const row of mismatches.slice(0, 20)) console.log(`  ${row}`);
    }
}

main();

