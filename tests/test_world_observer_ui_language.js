const assert = require('assert');

const UiLanguage = require('../src/WorldObserver/public/uiLanguage');

assert.strictEqual(UiLanguage.label('reason', 'clan_equipment_market'), 'Buying clan gear');
assert.strictEqual(UiLanguage.label('reason', 'party_not_ready'), 'Party not ready');
assert.strictEqual(UiLanguage.label('event', 'action_succeeded'), 'Action completed');
assert.strictEqual(UiLanguage.label('status', 'executing'), 'In progress');
assert.strictEqual(UiLanguage.label('plan', 'goal_plan'), 'Goal planning');
assert.strictEqual(UiLanguage.label('strategy', 'direct_drop'), 'Direct drop');
assert.strictEqual(UiLanguage.label('botControl', 'class_branch_locked'), 'Class branch is locked after the 2nd class transfer');
assert.strictEqual(UiLanguage.label('botControl', 'target_not_player_managed'), 'Only bots in a player-managed clan can be configured');
assert.strictEqual(UiLanguage.label('botControl', 'unreachable_class_plan'), 'This class branch is not reachable from the bot’s current class');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_level_lock'), 'Enter a whole level within the allowed cap, or leave blank to unlock');
assert.strictEqual(UiLanguage.label('botControl', 'level_lock_below_current'), 'Level cap cannot be lower than the bot’s current level');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_combat_stance'), 'Choose a valid combat stance');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_buff_mode'), 'Choose a valid buff mode');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_support_only'), 'Support-only setting must be on or off');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_spoil_first'), 'Spoil-first setting must be on or off');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_directive'), 'Choose a valid directive');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_assigned_spot'), 'Choose a valid hunting spot');
assert.strictEqual(UiLanguage.label('botControl', 'raid_spot_not_allowed'), 'Raid boss locations cannot be assigned as a farming spot');
assert.strictEqual(UiLanguage.label('botControl', 'assigned_spot_required'), 'Choose a hunting spot to activate Farm spot');
assert.strictEqual(UiLanguage.label('botControl', 'invalid_standby_town'), 'Choose a valid standby town or Auto');
assert.strictEqual(UiLanguage.label('combatStance', 'balanced'), 'Balanced');
assert.strictEqual(UiLanguage.label('combatStance', 'ranged'), 'Ranged');
assert.strictEqual(UiLanguage.label('buffMode', 'auto'), 'Auto');
assert.strictEqual(UiLanguage.label('buffMode', 'minimal'), 'Minimal');
assert.strictEqual(UiLanguage.label('directive', 'auto'), 'Auto');
assert.strictEqual(UiLanguage.label('directive', 'farm_spot'), 'Farm spot');
assert.strictEqual(UiLanguage.label('directive', 'earn_adena'), 'Earn Adena');
assert.strictEqual(UiLanguage.label('directive', 'standby_town'), 'Standby in town');
assert.strictEqual(UiLanguage.label('squad', 'clan_not_player_managed'), 'Only a player-managed clan can keep auxiliary squads');
assert.strictEqual(UiLanguage.label('squad', 'squad_changed'), 'The squad changed while you were editing. Review it and try again');
assert.strictEqual(UiLanguage.label('squad', 'squad_name_taken'), 'This clan already has a squad with that name');
assert.strictEqual(UiLanguage.label('squad', 'assigned_spot_required'), 'Choose a hunting spot to activate Farm spot');
assert.strictEqual(UiLanguage.label('squad', 'member_already_in_squad'), 'One of these bots is already in another squad');
assert.strictEqual(UiLanguage.label('squad', 'main_party_preset_required'), 'Save a main party in game first: export needs a base composition');
assert.strictEqual(UiLanguage.label('reason', 'future_runtime_code'), 'Future runtime code',
    'unknown runtime codes must still be readable');
assert.strictEqual(UiLanguage.humanize('partyWait'), 'Party wait');
assert.strictEqual(UiLanguage.humanize('Hound Dog of Hallate fields'), 'Hound Dog of Hallate fields',
    'already readable world names must preserve their casing');
assert.strictEqual(UiLanguage.humanize('EXP'), 'EXP');
assert.strictEqual(UiLanguage.label('reason', null), '—');

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const publicDir = path.join(__dirname, '..', 'src', 'WorldObserver', 'public');
const source = name => fs.readFileSync(path.join(publicDir, name + '.js'), 'utf8');
const element = (tagName, ...childNodes) => ({ nodeType: 1, tagName, childNodes, hasAttribute: () => false });

for (const language of ['en', 'pt', 'fr', 'es', 'invalid']) {
    const preferences = new Map([['observer.language', language]]);
    const heading = { nodeType: 3, nodeValue: '  Characters\n' };
    const template = element('TEMPLATE');
    template.content = { childNodes: [heading] };
    const meta = Object.assign(element('META'), { content: 'width=device-width' });
    const documentElement = element('HTML', element('HEAD', meta), element('BODY', template));
    let reloads = 0;
    const context = vm.createContext({
        localStorage: { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
        location: { reload() { reloads += 1; } }, document: { documentElement }
    });
    for (const name of ['messages', 'i18n', 'uiLanguage', 'profileData']) vm.runInContext(source(name), context);
    const { WorldObserverI18n: i18n, WorldObserverMessages: catalogs, ProfileData } = context;
    const selected = language === 'invalid' ? 'en' : language;
    assert.strictEqual(i18n.language, selected);
    assert.strictEqual(i18n.locale, selected === 'pt' ? 'pt-BR' : selected);
    assert.strictEqual(i18n.text('Characters'), { en: 'Characters', pt: 'Personagens', fr: 'Personnages', es: 'Personajes' }[selected]);
    assert.strictEqual(heading.nodeValue, '  ' + i18n.text('Characters') + '\n');
    assert.strictEqual(documentElement.lang, i18n.locale);
    assert.strictEqual(i18n.serverMessage('Hunting Shield'), i18n.text('Hunting {0}', 'Shield'));
    assert.strictEqual(i18n.serverMessage('Casting Wind'), i18n.text('Casting {0}', 'Wind'));
    const blockedTrip = 'Warehouse unreachable. Weight limit reached. The drop is on the ground.';
    const tripParts = blockedTrip.match(/[^.]+\./g).map(part => part.trim());
    if (selected !== 'en') {
        for (const part of tripParts) assert.ok(Object.hasOwn(catalogs[selected], part));
        assert.notEqual(i18n.text('Deposit failed. Remaining loot is in the inventory.'),
            i18n.text('Warehouse full. Remaining loot is in the inventory.'));
    }
    assert.strictEqual(i18n.serverMessage(blockedTrip), tripParts.map(part => i18n.text(part)).join(' '));
    for (const section of ['inventory', 'skills']) {
        const html = ProfileData.renderCollection(section, { rows: [{ name: 'Shield', selfId: 1, amount: 1, level: 1 }], total: 1 });
        assert.ok(html.includes('>Shield<'), 'C4 names must survive collisions with translated UI labels');
        assert.ok(html.includes(i18n.text(section === 'skills' ? 'Skill' : 'Item')));
    }
    i18n.setLanguage(selected === 'es' ? 'fr' : 'es');
    assert.strictEqual(reloads, 1);
    assert.strictEqual(preferences.get('observer.language'), selected === 'es' ? 'fr' : 'es');

    if (language === 'en') {
        const keys = Object.keys(catalogs.pt).sort();
        for (const catalog of Object.values(catalogs)) {
            assert.deepStrictEqual(Object.keys(catalog).sort(), keys);
            for (const [message, translation] of Object.entries(catalog)) {
                assert.ok(translation.trim() && !/[▁<>]/u.test(translation), message);
                assert.deepStrictEqual(translation.match(/\{\d+\}/g)?.sort(), message.match(/\{\d+\}/g)?.sort(), message);
            }
        }
        for (const file of fs.readdirSync(publicDir).filter(file => file.endsWith('.html'))) {
            const html = fs.readFileSync(path.join(publicDir, file), 'utf8');
            assert.ok(html.indexOf('/observer/messages.js') > 0 && html.indexOf('/observer/messages.js') < html.indexOf('/observer/i18n.js'));
            assert.ok(html.indexOf('/observer/i18n.js') < html.indexOf('/observer/appShell.js'));
        }
    }
}

console.log('World observer UI language checks passed');
