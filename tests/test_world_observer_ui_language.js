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
assert.strictEqual(UiLanguage.label('reason', 'future_runtime_code'), 'Future runtime code',
    'unknown runtime codes must still be readable');
assert.strictEqual(UiLanguage.humanize('partyWait'), 'Party wait');
assert.strictEqual(UiLanguage.humanize('Hound Dog of Hallate fields'), 'Hound Dog of Hallate fields',
    'already readable world names must preserve their casing');
assert.strictEqual(UiLanguage.humanize('EXP'), 'EXP');
assert.strictEqual(UiLanguage.label('reason', null), '—');

console.log('World observer UI language checks passed');
