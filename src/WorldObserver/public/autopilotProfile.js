(function exposeAutopilotProfile(root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.WorldObserverAutopilotProfile = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, (root) => {
    'use strict';

    // Personality and combat policy of an autopilot alt: the observer face of
    // AutopilotAltPersonaService. Every value here is the native one the clan
    // bot control and the hot policy overlay already read, so nothing is
    // translated on the way to POST /observer/api/autopilot/profile.
    const STANCES = Object.freeze([
        { value: 'auto', label: 'Auto (follow the class)' },
        { value: 'balanced', label: 'Balanced' },
        { value: 'aggressive', label: 'Aggressive' },
        { value: 'defensive', label: 'Defensive' },
        { value: 'ranged', label: 'Ranged' }
    ].map(Object.freeze));
    const BUFF_MODES = Object.freeze([
        { value: 'auto', label: 'Auto (by the party)' },
        { value: 'physical', label: 'Physical buffs' },
        { value: 'magic', label: 'Magic buffs' },
        { value: 'minimal', label: 'Minimal buffs' }
    ].map(Object.freeze));
    const DEFAULTS = Object.freeze({ archetype: '', combatStance: 'auto', buffMode: 'auto',
        supportOnly: false, spoilFirst: false });
    const PROFILE_KEYS = Object.freeze(Object.keys(DEFAULTS));
    const SAVE_URL = '/observer/api/autopilot/profile';
    const TITLE = 'Personality & Combat Policy';
    const EMPTY_PERSONA = 'No persona card yet. One is written when you save this profile or start the autopilot.';
    const ACTIONS_HINT = 'Saved at once: a running alt picks the change up without a restart.';

    const documentOf = () => (root && root.document) || (typeof document !== 'undefined' ? document : null);

    function pickProfile(profile) {
        return {
            archetype: typeof profile?.archetype === 'string' ? profile.archetype : DEFAULTS.archetype,
            combatStance: profile?.combatStance || DEFAULTS.combatStance,
            buffMode: profile?.buffMode || DEFAULTS.buffMode,
            supportOnly: profile?.supportOnly === true,
            spoilFirst: profile?.spoilFirst === true
        };
    }

    function sameProfile(a, b) {
        return PROFILE_KEYS.every((key) => a[key] === b[key]);
    }

    // One panel per page. The markup is built here, never in autopilot.html, so
    // an upstream merge keeps the page hook down to the empty container.
    function create(options = {}) {
        const request = typeof options.fetch === 'function' ? options.fetch : (...args) => root.fetch(...args);
        const apply = typeof options.apply === 'function' ? options.apply : () => {};
        const state = {
            characterId: 0, draft: { ...DEFAULTS }, saved: { ...DEFAULTS },
            archetypes: [], persona: null, dirty: false, saving: false, status: '', error: ''
        };
        const fields = {};
        let host = null;
        let built = false;

        function element(name, className, text) {
            const node = documentOf().createElement(name);
            if (className) node.className = className;
            if (text !== undefined) node.textContent = text;
            return node;
        }

        function option(value, text) {
            const node = element('option', null, text);
            node.value = value;
            return node;
        }

        function fillSelect(select, rows) {
            select.replaceChildren(...rows.map((row) => option(row.value, row.label)));
        }

        function checkRow(name, text) {
            const box = element('input');
            box.type = 'checkbox';
            box.dataset.pilotProfileField = name;
            box.onchange = touch;
            fields[name] = box;
            const label = element('label', 'pilot-profile-check');
            label.append(box, element('span', null, text));
            return label;
        }

        function build(target) {
            const head = element('div', 'pilot-profile-head');
            head.append(element('h3', 'pilot-profile-title', TITLE));
            fields.status = element('p', 'pilot-profile-status');
            fields.status.setAttribute('role', 'status');
            fields.status.dataset.pilotProfileField = 'status';
            head.append(fields.status);

            const grid = element('div', 'pilot-profile-grid');

            const archetypeField = element('div', 'pilot-profile-field pilot-profile-field-wide');
            fields.archetype = element('select');
            fields.archetype.dataset.pilotProfileField = 'archetype';
            fields.archetype.onchange = touch;
            const archetypeLabel = element('label', null, 'Archetype');
            archetypeLabel.append(fields.archetype);
            fields.card = element('div', 'pilot-profile-card');
            fields.card.dataset.pilotProfileField = 'card';
            fields.cardText = element('strong', 'pilot-profile-card-text', EMPTY_PERSONA);
            fields.cardText.dataset.pilotProfileField = 'cardText';
            fields.cardDrive = element('small', 'pilot-profile-card-drive');
            fields.cardDrive.dataset.pilotProfileField = 'cardDrive';
            fields.card.append(fields.cardText, fields.cardDrive);
            archetypeField.append(archetypeLabel, fields.card);
            grid.append(archetypeField);

            const stanceField = element('div', 'pilot-profile-field');
            fields.stance = element('select');
            fields.stance.dataset.pilotProfileField = 'stance';
            fields.stance.onchange = touch;
            fillSelect(fields.stance, STANCES);
            const stanceLabel = element('label', null, 'Combat stance');
            stanceLabel.append(fields.stance);
            stanceField.append(stanceLabel);
            grid.append(stanceField);

            const buffField = element('div', 'pilot-profile-field');
            fields.buff = element('select');
            fields.buff.dataset.pilotProfileField = 'buffMode';
            fields.buff.onchange = touch;
            fillSelect(fields.buff, BUFF_MODES);
            const buffLabel = element('label', null, 'Buff mode');
            buffLabel.append(fields.buff);
            buffField.append(buffLabel);
            grid.append(buffField);

            const flags = element('fieldset', 'pilot-profile-flags');
            flags.append(element('legend', null, 'Behaviour'));
            flags.append(checkRow('supportOnly', 'Support only'), checkRow('spoilFirst', 'Spoil first'));

            const actions = element('div', 'pilot-profile-actions');
            fields.save = element('button', 'app-button pilot-profile-save', 'Save profile');
            // The panel lives inside <form id="farm">: a submit button here would
            // start the autopilot instead of saving the profile.
            fields.save.type = 'button';
            fields.save.dataset.pilotProfileField = 'save';
            fields.save.onclick = () => { save(); };
            actions.append(fields.save, element('p', 'pilot-profile-hint', ACTIONS_HINT));

            target.append(head, grid, flags, actions);
        }

        function writeControls() {
            fields.archetype.value = state.draft.archetype;
            fields.stance.value = state.draft.combatStance;
            fields.buff.value = state.draft.buffMode;
            fields.supportOnly.checked = state.draft.supportOnly;
            fields.spoilFirst.checked = state.draft.spoilFirst;
        }

        // The native archetype vocabulary arrives with the overview; only a
        // changed list rebuilds the options, so a poll never closes the select.
        function fillArchetypes() {
            const select = fields.archetype;
            const signature = state.archetypes.map((row) => `${row.id}:${row.label}:${row.drive}`).join('|');
            if (select.dataset.signature === signature) return;
            select.dataset.signature = signature;
            select.replaceChildren(option('', 'Auto (by class)'));
            for (const row of state.archetypes) select.append(option(row.id, `${row.label} · ${row.drive}`));
            select.value = state.dirty ? state.draft.archetype : state.saved.archetype;
        }

        function paint() {
            if (!built) return;
            const persona = state.persona;
            fields.cardText.textContent = persona?.textCard || EMPTY_PERSONA;
            fields.cardDrive.textContent = persona
                ? `${persona.label || persona.archetype} · ${persona.primaryDrive} drive` : '';
            fields.card.dataset.persona = persona ? 'ready' : 'empty';
            fields.save.disabled = !state.dirty || state.saving;
            fields.save.dataset.dirty = state.dirty ? 'true' : 'false';
            const status = state.saving ? 'Saving…' : state.error || state.status;
            if (fields.status.textContent !== status) fields.status.textContent = status;
            fields.status.dataset.state = state.error ? 'error' : state.dirty ? 'dirty' : state.status ? 'saved' : '';
        }

        function touch() {
            if (!built) return;
            state.draft = {
                archetype: fields.archetype.value,
                combatStance: fields.stance.value,
                buffMode: fields.buff.value,
                supportOnly: fields.supportOnly.checked === true,
                spoilFirst: fields.spoilFirst.checked === true
            };
            state.dirty = !sameProfile(state.draft, state.saved);
            state.status = '';
            state.error = '';
            paint();
        }

        // The overview profile of the saved character wins after a save; the
        // draft of the player survives every background poll until then.
        function adopt(overview) {
            const row = (overview?.characters || []).find((candidate) => Number(candidate.id) === state.characterId);
            if (!row) return;
            state.saved = pickProfile(row.profile);
            state.draft = { ...state.saved };
            state.persona = row.profile?.persona || null;
            state.dirty = false;
            writeControls();
        }

        async function save() {
            if (!built || state.saving || !state.dirty || !state.characterId) return;
            state.saving = true;
            state.status = '';
            state.error = '';
            paint();
            try {
                const payload = { characterId: state.characterId };
                for (const key of PROFILE_KEYS) payload[key] = state.draft[key];
                const response = await request(SAVE_URL, { method: 'POST',
                    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
                const result = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(result?.error || 'The profile could not be saved.');
                adopt(result);
                state.status = 'Saved';
                apply(result);
            } catch (error) {
                state.error = error?.message || 'The profile could not be saved.';
            } finally {
                state.saving = false;
                paint();
            }
        }

        // Called from the page on every draw: the panel stays editable for an
        // offline character, for a live client and for an alt already running.
        function mount(target, context = {}) {
            if (!target || !documentOf()) return;
            if (target !== host) {
                host = target;
                host.replaceChildren();
                built = false;
            }
            if (!built) {
                build(host);
                built = true;
            }
            const id = Number(context.characterId) || 0;
            if (state.characterId !== id) {
                // A different character: the draft of the previous one goes.
                state.characterId = id;
                state.dirty = false;
                state.saving = false;
                state.status = '';
                state.error = '';
                state.draft = { ...DEFAULTS };
                state.saved = { ...DEFAULTS };
                state.persona = null;
                writeControls();
            }
            state.archetypes = Array.isArray(context.archetypes) ? context.archetypes : [];
            state.persona = context.profile?.persona || null;
            fillArchetypes();
            if (!state.dirty) {
                state.saved = pickProfile(context.profile);
                state.draft = { ...state.saved };
                writeControls();
            }
            host.hidden = false;
            paint();
        }

        return { state, mount, save };
    }

    const api = { create, pickProfile, sameProfile, STANCES, BUFF_MODES, DEFAULTS, PROFILE_KEYS, SAVE_URL };
    return api;
}));
