'use strict';
// Stage 4.5 UI: the Autopilot page as the player sees it — several alts of one
// account running at once, the Party companion goal and the Personality &
// Combat Policy panel. The page runs in a vm sandbox over a fake DOM, the way
// test_player_autopilot.js drives it; the backend contract has its own test
// (test_player_autopilot_companions.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Profile = require('../src/WorldObserver/public/autopilotProfile');
const ClanPolicy = require('../src/GameServer/Clan/ClanBotControlPolicy');
const Types = require('../src/GameServer/Bot/AI/BotPersonaTypes');

const publicDir = path.join(path.resolve(__dirname, '..'), 'src', 'WorldObserver', 'public');
const read = (name) => fs.readFileSync(path.join(publicDir, name), 'utf8');

const html = read('autopilot.html');
const pageScript = read('autopilot.js');
const profileScript = read('autopilotProfile.js');

const LABELS = {
    steady_achiever: 'Steady achiever', competitive_climber: 'Competitive climber', brawler: 'Brawler',
    lone_wolf: 'Lone wolf', pragmatic_earner: 'Pragmatic earner', patient_crafter: 'Patient crafter',
    speculator: 'Speculator', steadfast_helper: 'Steadfast helper', party_regular: 'Party regular',
    clan_loyalist: 'Clan loyalist', justice_keeper: 'Justice keeper'
};
// The overview carries the native vocabulary; the page only renders it.
const ARCHETYPES = Types.TYPE_IDS.map((id) => ({ id, label: LABELS[id], drive: Types.TYPES[id].drive }));

const delay = () => new Promise((resolve) => setImmediate(resolve));
async function flush() {
    for (let attempt = 0; attempt < 5; attempt += 1) await delay();
}

// The smallest DOM the page and the panel touch, plus the collector the
// assertions read the rendered panel through.
function element(tag = 'div') {
    const node = {
        tagName: tag, children: [], dataset: {}, attributes: {}, type: '', className: '',
        textContent: '', value: '', checked: false, disabled: false, hidden: false, title: '',
        append(...nodes) { node.children.push(...nodes); },
        appendChild(child) { node.children.push(child); return child; },
        replaceChildren(...nodes) { node.children = nodes; },
        setAttribute(name, value) { node.attributes[name] = String(value); },
        getAttribute(name) { return Object.hasOwn(node.attributes, name) ? node.attributes[name] : null; }
    };
    return node;
}

function walk(node, visit) {
    visit(node);
    for (const child of node.children) walk(child, visit);
}

function fieldsOf(host) {
    const found = {};
    walk(host, (node) => { if (node.dataset.pilotProfileField) found[node.dataset.pilotProfileField] = node; });
    return found;
}

function createPage() {
    const controls = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element()]));
    const requests = [];
    const page = {
        controls, requests,
        overview: { freeProgression: true, botLoot: true, maxLevel: 80, archetypes: ARCHETYPES, characters: [] }
    };
    let poll = null;
    const respond = (payload, status = 200) => ({ ok: status >= 200 && status < 300, status,
        json: async () => JSON.parse(JSON.stringify(payload)) });
    const sandbox = {
        document: { hidden: false, createElement: (tag) => element(tag), getElementById: (id) => controls[id] },
        clearTimeout, setTimeout,
        setInterval(callback) { poll = callback; return 1; },
        WorldObserverShell: { connection() {} },
        WorldObserverI18n: require('../src/WorldObserver/public/i18n'),
        observerText: require('../src/WorldObserver/public/i18n').text,
        async fetch(url, init = {}) {
            const method = init.method || 'GET';
            const body = init.body ? JSON.parse(init.body) : undefined;
            requests.push({ url, method, body });
            if (url.includes('/knowledge/items?')) return respond({ items: [] });
            return respond(page.overview);
        }
    };
    const context = vm.createContext(sandbox);
    vm.runInContext('var window = globalThis;', context, { filename: 'window.js' });
    vm.runInContext(profileScript, context, { filename: 'autopilotProfile.js' });
    vm.runInContext(pageScript, context, { filename: 'autopilot.js' });
    page.poll = () => poll();
    return page;
}


function checkVocabulary() {
    // The panel speaks the native vocabularies only: no lossy aliases.
    assert.deepEqual(Profile.STANCES.map((row) => row.value), ['auto', ...ClanPolicy.COMBAT_STANCES]);
    assert.deepEqual(Profile.BUFF_MODES.map((row) => row.value), [...ClanPolicy.BUFF_MODES]);
    assert.deepEqual([...Profile.PROFILE_KEYS], ['archetype', 'combatStance', 'buffMode', 'supportOnly', 'spoilFirst']);
    assert.equal(Profile.SAVE_URL, '/observer/api/autopilot/profile');
    assert.equal(ARCHETYPES.length, 11, 'the roster view carries all eleven persona types');
}

function checkPageContract() {
    // The upstream page keeps short hooks: the goal option, the empty panel
    // container and the module assets.
    assert.match(html, /<option value="companion">Party companion<\/option>/);
    assert.match(html, /id="companionHelp"/);
    assert.match(html, /<section id="profilePanel" class="pilot-profile-panel"[^>]*><\/section>/);
    assert.match(html, /\/observer\/autopilotProfile\.js/);
    assert.match(html, /\/observer\/autopilotProfile\.css/);
    // The panel must stay outside the fieldset the page disables for a run.
    const settings = html.slice(html.indexOf('<fieldset id="settings">'), html.indexOf('</fieldset>'));
    assert(!settings.includes('profilePanel'), 'the profile panel cannot live inside the disabled settings fieldset');
    assert.match(settings, /id="kind"/, 'the goal select is still in the settings fieldset');
}

function characterBetaProfile(overrides = {}) {
    return {
        characterId: 2, archetype: 'steadfast_helper', combatStance: 'defensive', buffMode: 'magic',
        supportOnly: true, spoilFirst: false,
        persona: { characterId: 2, archetype: 'steadfast_helper', label: 'Steadfast helper',
            primaryDrive: 'social', traits: {}, inclinations: {},
            textCard: 'steadfast helper focused on other people before itself' },
        ...overrides
    };
}

async function checkMultiAltAndCompanion() {
    const page = createPage();
    const { controls } = page;
    await flush();
    page.overview.characters = [
        { id: 1, name: 'Alpha', level: 40, active: true, otherActive: true, activity: 'Ready for party invite',
            goal: { kind: 'companion', warehouse: false, lootPolicy: 'keep' },
            profile: { characterId: 1, archetype: 'clan_loyalist', combatStance: 'balanced', buffMode: 'auto',
                supportOnly: true, spoilFirst: false,
                persona: { characterId: 1, archetype: 'clan_loyalist', label: 'Clan loyalist',
                    primaryDrive: 'social', traits: {}, inclinations: {},
                    textCard: 'clan loyalist focused on the people around it' } } },
        { id: 2, name: 'Beta', level: 40, active: false, otherActive: true, activity: 'Offline' },
        { id: 3, name: 'Gamma', level: 40, active: false, otherActive: true, accountOnline: true, activity: 'Offline' },
        { id: 4, name: 'Delta', level: 80, active: false, otherActive: false, activity: 'Goal reached',
            goal: { kind: 'companion', warehouse: false, lootPolicy: 'keep' } }
    ];
    page.poll();
    await flush();

    // 1. Every alt on autopilot is visible at once in the roster.
    assert.equal(controls.roster.children.length, 4);
    const statusOf = (index) => controls.roster.children[index].children[3];
    assert.equal(statusOf(0).textContent, 'On autopilot');
    assert.equal(statusOf(0).dataset.state, 'active');
    assert.equal(statusOf(1).textContent, 'Offline', 'a second alt of the same account is not "Account busy"');
    assert.equal(statusOf(1).dataset.state, 'idle');
    assert.match(statusOf(1).title, /Another alt of this account/);
    assert.equal(statusOf(2).textContent, 'Account in game');

    // 2. A running companion reports its goal and its live activity.
    assert.equal(controls.activity.textContent, 'Ready for party invite');
    assert.equal(controls.goalName.textContent, 'Party companion');
    assert.match(controls.goalProgress.textContent, /partyload/);
    assert(controls.itemProgress.hidden);
    assert.equal(controls.runLootName.textContent, 'Party loot rules');
    assert(controls.settings.hidden && controls.settings.disabled);
    assert(controls.start.hidden);
    // The panel is outside the fieldset, so a running alt keeps it.
    assert.equal(controls.profilePanel.hidden, false);
    const fields = fieldsOf(controls.profilePanel);
    assert.equal(fields.archetype.disabled, false);
    assert.equal(fields.save.disabled, true, 'nothing is edited yet');

    // 3. A second alt of the same account starts freely; a live client does not.
    controls.roster.children[1].children[0].onchange();
    assert.equal(controls.status.textContent, 'Offline');
    assert.equal(controls.start.hidden, false);
    assert.equal(controls.start.disabled, false, 'another running alt must not block this one');
    assert.match(controls.availability.textContent, /run at the same time/);
    assert.equal(controls.settings.hidden, false);
    controls.roster.children[2].children[0].onchange();
    assert.equal(controls.status.textContent, 'Account in game');
    assert.equal(controls.start.disabled, true, 'a live client on the account still blocks the start');
    assert.equal(controls.availability.textContent, 'Sign out of the game to start autopilot.');
    assert.equal(controls.profilePanel.hidden, false, 'the profile stays editable for a client in game');

    // 4. Party companion: only the party loot rules are accepted.
    controls.roster.children[1].children[0].onchange();
    controls.kind.value = 'companion';
    controls.kind.onchange();
    assert(controls.amountField.hidden && controls.amount.disabled);
    assert(controls.itemLabel.hidden && controls.quantityHelp.hidden);
    assert(controls.permissions.hidden && controls.progressionHelp.hidden);
    assert.equal(controls.companionHelp.hidden, false);
    assert.equal(controls.lootPolicy.value, 'keep');
    assert.equal(controls.lootPolicy.disabled, true, 'the other loot policies are blocked for a companion');
    controls.farm.onsubmit({ preventDefault() {} });
    await flush();
    const started = page.requests.filter((request) => request.url.endsWith('/observer/api/autopilot/start'));
    assert.equal(started.length, 1);
    assert.deepEqual(started[0].body, { characterId: 2, goal: { kind: 'companion', lootPolicy: 'keep', warehouse: false } });

    // 5. Leaving the companion mode gives the loot select back, with the
    //    remembered farming choice instead of a stuck 'keep'.
    controls.kind.value = 'level';
    controls.kind.onchange();
    assert.equal(controls.lootPolicy.disabled, false);
    assert.equal(controls.lootPolicy.value, 'unload');
    assert.equal(controls.companionHelp.hidden, true);
    assert.equal(controls.amountField.hidden, false);
    controls.kind.value = 'progression';
    controls.kind.onchange();
    assert.equal(controls.lootPolicy.value, 'bot');
    controls.kind.value = 'companion';
    controls.kind.onchange();
    assert.equal(controls.lootPolicy.value, 'keep');

    // 6. The live companion activity of every grouped mode reaches the report.
    controls.roster.children[0].children[0].onchange();
    for (const activity of ['With the party', 'Following clan orders', 'Siege']) {
        page.overview.characters[0].activity = activity;
        page.poll();
        await flush();
        assert.equal(controls.activity.textContent, activity);
        assert.equal(controls.goalName.textContent, 'Party companion');
    }

    // 7. The companion mode outranks the max-level fallback: a level-capped alt
    //    reloads as a companion, not as the item goal the level rule picks.
    assert.equal(controls.roster.children.length, 4);
    controls.roster.children[3].children[0].onchange();
    assert.equal(controls.kind.value, 'companion');
    assert.equal(controls.lootPolicy.value, 'keep');
    assert.equal(controls.lootPolicy.disabled, true);
    assert.equal(controls.levelOption.disabled, true, 'the level goal is closed at the cap');
    assert.equal(controls.amountField.hidden, true);
}


async function checkProfilePanel() {
    const page = createPage();
    const { controls } = page;
    await flush();
    page.overview.characters = [
        { id: 1, name: 'Alpha', level: 40, active: true, activity: 'Looking for a monster',
            goal: { kind: 'level', amount: 41, lootPolicy: 'keep' },
            profile: { characterId: 1, archetype: 'clan_loyalist', combatStance: 'balanced', buffMode: 'auto',
                supportOnly: true, spoilFirst: false,
                persona: { characterId: 1, archetype: 'clan_loyalist', label: 'Clan loyalist',
                    primaryDrive: 'social', traits: {}, inclinations: {},
                    textCard: 'clan loyalist focused on the people around it' } } },
        { id: 2, name: 'Beta', level: 40, active: false, otherActive: false, activity: 'Offline' }
    ];
    page.poll();
    await flush();

    // 1. The active alt keeps a locked goal form but an editable profile.
    assert.equal(controls.settings.disabled, true);
    assert.equal(controls.profilePanel.hidden, false);
    const fields = fieldsOf(controls.profilePanel);
    assert.equal(fields.save.type, 'button', 'Save profile must never submit the farm form');
    assert.equal(fields.archetype.disabled, false);
    assert.equal(fields.stance.disabled, false);
    assert.equal(fields.buffMode.disabled, false);
    assert.equal(fields.supportOnly.disabled, false);

    // 2. All eleven native archetypes plus the automatic choice.
    assert.equal(fields.archetype.children.length, ARCHETYPES.length + 1);
    assert.equal(fields.archetype.children[0].value, '');
    assert.equal(fields.archetype.children[0].textContent, 'Auto (by class)');
    const options = new Map(fields.archetype.children.map((child) => [child.value, child.textContent]));
    for (const archetype of ARCHETYPES) {
        assert.equal(options.get(archetype.id), `${archetype.label} · ${archetype.drive}`, archetype.id);
    }
    assert.equal(options.get('steadfast_helper'), 'Steadfast helper · social');
    assert.match(fields.cardText.textContent, /^clan loyalist focused on/);
    assert.equal(fields.cardDrive.textContent, 'Clan loyalist · social drive');
    assert.equal(fields.archetype.value, 'clan_loyalist');
    assert.equal(fields.stance.value, 'balanced');
    assert.equal(fields.buffMode.value, 'auto');
    assert.equal(fields.supportOnly.checked, true);
    assert.equal(fields.save.disabled, true);

    // 3. Another character in the roster loads its own profile.
    controls.roster.children[1].children[0].onchange();
    assert.equal(fields.archetype.value, '');
    assert.match(fields.cardText.textContent, /No persona card yet/);
    assert.equal(fields.card.dataset.persona, 'empty');
    page.overview.characters[1].profile = characterBetaProfile();
    page.poll();
    await flush();
    assert.equal(fields.archetype.value, 'steadfast_helper');
    assert.equal(fields.stance.value, 'defensive');
    assert.equal(fields.buffMode.value, 'magic');
    assert.equal(fields.supportOnly.checked, true);
    assert.equal(fields.spoilFirst.checked, false);
    assert.match(fields.cardText.textContent, /^steadfast helper focused on/);
    assert.equal(fields.save.disabled, true);

    // 4. An edit marks the draft and enables the save button.
    fields.archetype.value = 'brawler';
    fields.archetype.onchange();
    assert.equal(fields.save.disabled, false);
    assert.equal(fields.status.dataset.state, 'dirty');
    fields.stance.value = 'aggressive';
    fields.stance.onchange();
    fields.buffMode.value = 'physical';
    fields.buffMode.onchange();
    fields.supportOnly.checked = false;
    fields.supportOnly.onchange();
    fields.spoilFirst.checked = true;
    fields.spoilFirst.onchange();
    const saves = () => page.requests.filter((request) => request.url.endsWith('/observer/api/autopilot/profile')).length;

    // 5. A background poll keeps the draft and saves nothing on its own.
    page.poll();
    await flush();
    assert.equal(fields.archetype.value, 'brawler', 'the poll must not overwrite the draft');
    assert.equal(fields.stance.value, 'aggressive');
    assert.equal(fields.buffMode.value, 'physical');
    assert.equal(fields.supportOnly.checked, false);
    assert.equal(fields.spoilFirst.checked, true);
    assert.equal(fields.save.disabled, false);
    assert.equal(saves(), 0);

    // 6. Save posts the native profile and takes the refreshed overview back.
    page.overview.characters[1].profile = characterBetaProfile({ archetype: 'brawler',
        combatStance: 'aggressive', buffMode: 'physical', supportOnly: false, spoilFirst: true,
        persona: { characterId: 2, archetype: 'brawler', label: 'Brawler', primaryDrive: 'progression',
            traits: {}, inclinations: {}, textCard: 'brawler focused on character progression' } });
    fields.save.onclick();
    await flush();
    assert.equal(saves(), 1);
    const saved = page.requests.find((request) => request.url.endsWith('/observer/api/autopilot/profile'));
    assert.equal(saved.method, 'POST');
    assert.deepEqual(saved.body, { characterId: 2, archetype: 'brawler', combatStance: 'aggressive',
        buffMode: 'physical', supportOnly: false, spoilFirst: true });
    assert.equal(fields.status.textContent, 'Saved');
    assert.equal(fields.status.dataset.state, 'saved');
    assert.equal(fields.save.disabled, true);
    assert.match(fields.cardText.textContent, /^brawler focused on/);
    assert.equal(fields.cardDrive.textContent, 'Brawler · progression drive');

    // 7. A draft of one character never follows another one.
    fields.archetype.value = 'lone_wolf';
    fields.archetype.onchange();
    controls.roster.children[0].children[0].onchange();
    assert.equal(fields.archetype.value, 'clan_loyalist');
    assert.equal(fields.save.disabled, true);
    assert.equal(fields.status.textContent, '');
    assert.equal(controls.settings.disabled, true, 'the running alt keeps its goal lock');
    assert.equal(fields.archetype.disabled, false, 'and keeps its editable profile');
}

(async () => {
    checkVocabulary();
    checkPageContract();
    await checkMultiAltAndCompanion();
    await checkProfilePanel();
    // The sandbox stubs every timer, so the loop drains and the report flushes.
    console.log('World Observer autopilot UI: multi-alt start, Party companion and the Personality & Combat Policy panel passed');
})().catch((error) => { console.error(error); process.exit(1); });

