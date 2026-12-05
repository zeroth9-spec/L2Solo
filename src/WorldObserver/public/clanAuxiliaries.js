(function exposeClanAuxiliaries(root) {
    'use strict';
    // Auxiliary squads UI: permanent clan squads of the clan's bots, backed by
    // ClanSquadService. The module owns its draft state (a form, a directive
    // picked before its spot, a card filter), so the clan detail re-render and
    // the 2 s poll of app.js never lose what the player typed.
    const Format = root.WorldObserverFormat || {};
    const Language = root.WorldObserverUiLanguage || null;
    const escapeHtml = typeof Format.escapeHtml === 'function' ? Format.escapeHtml : (value) => String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const REFETCH_MS = 4000;
    const DEFAULT_DIRECTIVES = ['auto', 'farm_spot', 'earn_adena'];
    const DEFAULT_LIMITS = { minMembers: 2, maxMembers: 9, maxName: 48 };

    function text(value, fallback = '—') {
        const raw = value === null || value === undefined ? '' : String(value);
        return escapeHtml(raw || fallback);
    }

    function number(value, fallback = '0') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? String(parsed) : fallback;
    }

    function humanize(value, fallback = '—') {
        return Language && typeof Language.humanize === 'function'
            ? Language.humanize(value, fallback) : fallback;
    }

    function label(code, fallback) {
        return Language && typeof Language.label === 'function'
            ? Language.label('squad', code, fallback) : fallback;
    }

    // A service code names the message; an unknown code keeps the caller's
    // wording instead of inventing one from an HTTP status.
    function errorMessage(error, fallback) {
        const code = error?.code ? String(error.code) : '';
        if (code && !code.startsWith('http_')) {
            const translated = label(code, null);
            if (translated) return translated;
        }
        return error?.message || fallback;
    }

    function rosterMap(context) {
        return new Map((context?.members || []).map((member) => [Number(member.id), member]));
    }

    function squadAverageLevel(memberIds, context) {
        const roster = rosterMap(context);
        const levels = (memberIds || []).map((id) => Number(roster.get(Number(id))?.level)).filter((level) => level > 0);
        if (!levels.length) return Math.max(1, Number(context?.clan?.averageLevel) || 1);
        return Math.round(levels.reduce((sum, level) => sum + level, 0) / levels.length);
    }

    // One option label for a card, a form and the individual bot controls:
    // `Lv 36–44 · Field of Whispers (Dion)`.
    function spotOptionLabel(spot) {
        const minLevel = Math.max(1, Number(spot?.minLevel || spot?.avgLevel || 1));
        const maxLevel = Math.max(minLevel, Number(spot?.maxLevel || minLevel));
        const levelLabel = minLevel === maxLevel ? `Lv ${minLevel}` : `Lv ${minLevel}–${maxLevel}`;
        const name = String(spot?.name || spot?.id || 'Hunting spot').trim();
        const region = String(spot?.region || '').trim();
        const areaName = String(spot?.areaName || '').trim();
        const location = region || areaName;
        const suffix = location && !name.toLowerCase().includes(location.toLowerCase()) ? ` (${location})` : '';
        return `${levelLabel} · ${name}${suffix}`;
    }

    // The catalogue wins; a spot the catalogue does not list (or a catalogue that
    // has not loaded yet) shows the name the server sent with the squad, so the
    // select never falls back to a raw id like `-13_20`.
    function catalogSpotName(state, spotId) {
        const id = spotId ? String(spotId) : '';
        if (!id) return null;
        const spot = (state.spots || []).find((entry) => String(entry.id) === id);
        return spot ? String(spot.name || spot.id) : null;
    }

    function spotName(state, spotId, fallbackName = null) {
        const id = spotId ? String(spotId) : '';
        if (!id) return '';
        const catalogName = catalogSpotName(state, id);
        if (catalogName) return catalogName;
        const fallback = fallbackName === null || fallbackName === undefined ? '' : String(fallbackName).trim();
        return fallback || id;
    }

    // The select of one squad card or of the form: near the squad's level first,
    // then the whole catalogue. A spot the catalogue no longer lists stays as
    // the selected value instead of silently resetting the assignment.
    function spotOptions(state, { filter = '', selectedId = null, selectedName = null,
        averageLevel = 1, placeholder = 'Choose spot…' } = {}) {
        const selected = selectedId ? String(selectedId) : '';
        const spots = Array.isArray(state.spots) ? state.spots : null;
        const selectedLabel = () => spotName(state, selected, selectedName);
        if (!spots) {
            const note = state.spotsLoading ? 'Loading hunting spots…'
                : state.spotsError ? 'Hunting spots unavailable' : placeholder;
            if (!selected) return `<option value="" selected>${text(note)}</option>`;
            const loadingOption = state.spotsLoading && !state.spotsError
                ? '<option value="" disabled>Loading hunting spots…</option>' : '';
            return `<option value="${text(selected)}" selected>${text(selectedLabel(), selected)}</option>${loadingOption}`;
        }
        const query = String(filter || '').trim().toLowerCase();
        const matches = spots.filter((spot) => !query || `${spot.name || ''} ${spot.region || ''} ${spot.areaName || ''} ${spot.id || ''}`
            .toLowerCase().includes(query));
        const selectedSpot = selected ? spots.find((spot) => String(spot.id) === selected) : null;
        const placeholderOption = selected
            ? (selectedSpot ? '' : `<option value="${text(selected)}" selected>${text(selectedLabel(), selected)}</option>`)
            : `<option value="" selected>${text(placeholder)}</option>`;
        const level = Math.max(1, Number(averageLevel) || 1);
        const near = matches.filter((spot) => Number(spot.maxLevel || spot.avgLevel || 1) >= level - 8
            && Number(spot.minLevel || spot.avgLevel || 1) <= level + 10);
        const rest = matches.filter((spot) => !near.includes(spot));
        const group = (groupLabel, list) => list.length
            ? `<optgroup label="${text(groupLabel)}">${list.map((spot) => `<option value="${text(spot.id)}"${selected === String(spot.id) ? ' selected' : ''}>${text(spotOptionLabel(spot))}</option>`).join('')}</optgroup>`
            : '';
        const empty = matches.length ? '' : '<option value="" disabled>No spots match the filter</option>';
        return placeholderOption + group(`Near level ${level}`, near) + group('All hunting spots', rest) + empty;
    }

    // Active, hot, paused, waiting or already being deleted after combat.
    function statusBadge(state, squad) {
        const id = Number(squad?.squadId);
        if (state.pendingDeletes?.[id]) return { kind: 'pending', label: 'Deleting after combat' };
        if (squad?.status === 'paused') return { kind: 'paused', label: 'Paused' };
        if (squad?.partyStatus === 'hot') return { kind: 'hot', label: 'Hot' };
        if (squad?.running) return { kind: 'active', label: 'Active' };
        return { kind: 'waiting', label: 'Waiting' };
    }

    function directiveLabel(value) {
        const raw = String(value || '');
        if (Language && typeof Language.label === 'function') return Language.label('directive', raw, humanize(raw));
        return humanize(raw);
    }

    function renderSquadMember(squad, member, context, roster) {
        const characterId = Number(member.characterId);
        const info = roster.get(characterId);
        const level = Number(member.level || info?.level || 0);
        const role = info?.role ? humanize(info.role) : '';
        const currentParty = String(info?.partyId || '');
        let mark = '';
        if (!info) mark = 'Left clan';
        else if (squad.partyId) mark = currentParty === String(squad.partyId) ? 'In party'
            : currentParty ? 'Busy in another party' : 'Out of formation';
        const crown = Number(squad.leaderId) === characterId
            ? '<span class="clan-aux-crown" title="Squad leader" aria-label="Squad leader">♛</span>' : '';
        const facts = [level ? `Lv ${number(level)}` : '', role ? text(role) : ''].filter(Boolean).join(' · ');
        return `<li class="clan-aux-member"><span class="clan-aux-member-name">${crown}${text(member.name || info?.name, 'Unknown bot')}</span>`
            + `<span class="clan-aux-member-facts">${facts}</span>`
            + (mark ? `<span class="clan-aux-member-mark" data-mark="${text(mark.toLowerCase().split(' ').join('-'))}">${text(mark)}</span>` : '')
            + '</li>';
    }

    function renderSquadCard(state, context, squad) {
        const id = Number(squad.squadId);
        const badge = statusBadge(state, squad);
        const draft = state.spotDrafts?.[id] || null;
        const directive = draft ? draft.directive : squad.directive;
        const spotId = draft ? draft.spotId : squad.spotId;
        const filter = state.cardFilters?.[id] || '';
        const pending = Boolean(state.pendingDeletes?.[id]);
        const busy = Boolean(state.saving) || pending;
        const roster = rosterMap(context);
        const directives = Array.isArray(state.directives) && state.directives.length ? state.directives : DEFAULT_DIRECTIVES;
        const maxMembers = Number(state.limits?.maxMembers) || DEFAULT_LIMITS.maxMembers;
        const averageLevel = squadAverageLevel(squad.memberIds, context);
        const directiveSelect = `<select class="clan-aux-select" data-clan-aux-card-directive="${id}" aria-label="Squad directive"${busy ? ' disabled' : ''}>`
            + directives.map((value) => `<option value="${text(value)}"${value === directive ? ' selected' : ''}>${text(directiveLabel(value))}</option>`).join('')
            + '</select>';
        const spotBlock = directive === 'farm_spot'
            ? `<div class="clan-aux-spot">
                <label class="clan-aux-filter-label">Ground
                    <input type="search" class="clan-aux-filter" data-clan-aux-card-filter="${id}" value="${text(filter, '')}" placeholder="Filter spots" aria-label="Filter hunting spots"${busy ? ' disabled' : ''}>
                </label>
                <select class="clan-aux-select" data-clan-aux-card-spot="${id}" aria-label="Squad hunting spot"${busy ? ' disabled' : ''}>
                    ${spotOptions(state, { filter, selectedId: spotId, selectedName: squad.spotName, averageLevel })}
                </select>
                ${spotId ? '' : '<p class="clan-aux-hint is-warn">Choose a spot to activate Farm spot. Nothing is saved until you do.</p>'}
            </div>`
            : spotId ? `<p class="clan-aux-hint">Last ground: ${text(spotName(state, spotId, squad.spotName))}</p>` : '';
        const members = (squad.members || []).map((member) => renderSquadMember(squad, member, context, roster)).join('');
        const toggle = `<button type="button" class="clan-aux-button" data-clan-aux-toggle="${id}"${busy ? ' disabled' : ''}>${squad.status === 'paused' ? 'Resume' : 'Pause'}</button>`;
        return `<article class="clan-aux-card" data-clan-aux-squad="${id}">
            <header class="clan-aux-card-head">
                <div class="clan-aux-card-title"><strong>${text(squad.name)}</strong><span class="clan-aux-badge" data-badge="${text(badge.kind)}">${text(badge.label)}</span></div>
                <span class="clan-aux-card-meta">${number((squad.memberIds || []).length)} / ${number(maxMembers)} bots${squad.partyId ? ` · ${text(squad.partyId)}` : ''}</span>
            </header>
            <div class="clan-aux-controls"><label>Directive ${directiveSelect}</label>${spotBlock}</div>
            <ul class="clan-aux-members" aria-label="Squad members">${members || '<li class="clan-aux-member is-empty">No members.</li>'}</ul>
            <div class="clan-aux-card-actions">${toggle}
                <button type="button" class="clan-aux-button" data-clan-aux-edit="${id}"${busy ? ' disabled' : ''}>Edit</button>
                <button type="button" class="clan-aux-button is-danger" data-clan-aux-delete="${id}"${busy ? ' disabled' : ''}>${pending ? 'Deleting…' : 'Delete'}</button>
            </div>
        </article>`;
    }

    // Which squad already holds a bot (the edited one excluded: its own roster is
    // selectable again).
    function squadOwnership(state, exceptSquadId = 0) {
        const owners = new Map();
        for (const squad of state.squads || []) {
            if (Number(squad.squadId) === Number(exceptSquadId)) continue;
            for (const id of squad.memberIds || []) owners.set(Number(id), squad);
        }
        return owners;
    }

    function formLimits(state) {
        return { ...DEFAULT_LIMITS, ...(state?.limits || {}) };
    }

    function validateForm(form, state) {
        const limits = formLimits(state);
        const directives = Array.isArray(state?.directives) && state.directives.length ? state.directives : DEFAULT_DIRECTIVES;
        const name = String(form?.name || '').trim();
        const memberIds = [...new Set((form?.memberIds || []).map(Number).filter((id) => id > 0))];
        if (!name) return { ok: false, message: 'Enter a squad name' };
        if (name.length > Number(limits.maxName)) return { ok: false, message: `Use at most ${limits.maxName} characters` };
        if (memberIds.length < Number(limits.minMembers)) return { ok: false, message: `Choose at least ${limits.minMembers} clan bots` };
        if (memberIds.length > Number(limits.maxMembers)) return { ok: false, message: `Choose at most ${limits.maxMembers} clan bots` };
        if (!directives.includes(form.directive)) return { ok: false, message: 'Choose a valid directive' };
        if (form.directive === 'farm_spot' && !form.spotId) {
            return { ok: false, message: 'Choose a hunting spot to activate Farm spot' };
        }
        return { ok: true, value: { name, memberIds, directive: form.directive,
            spotId: form.directive === 'farm_spot' ? form.spotId : null } };
    }

    function renderForm(state, context) {
        const form = state.form;
        if (!form) return '';
        const limits = formLimits(state);
        const directives = Array.isArray(state.directives) && state.directives.length ? state.directives : DEFAULT_DIRECTIVES;
        const isEdit = form.mode === 'edit';
        const ownership = squadOwnership(state, isEdit ? form.squadId : 0);
        const selected = (form.memberIds || []).map(Number);
        const roster = context?.members || [];
        const averageLevel = squadAverageLevel(selected, context);
        const rows = roster.map((member) => {
            const id = Number(member.id);
            const owner = ownership.get(id);
            const checked = selected.includes(id);
            const facts = [Number(member.level) ? `Lv ${number(member.level)}` : '',
                member.role ? text(humanize(member.role)) : ''].filter(Boolean).join(' · ');
            return `<label class="clan-aux-check${owner ? ' is-taken' : ''}"${owner ? ` title="Already in ${text(owner.name)}"` : ''}>
                <input type="checkbox" data-clan-aux-form-member="${id}"${checked ? ' checked' : ''}${owner ? ' disabled' : ''}>
                <span class="clan-aux-check-name">${text(member.name)}</span>
                <span class="clan-aux-check-facts">${facts}</span>
                ${owner ? `<span class="clan-aux-check-owner">In ${text(owner.name)}</span>` : ''}
            </label>`;
        }).join('');
        const spotBlock = form.directive === 'farm_spot'
            ? `<div class="clan-aux-form-row clan-aux-spot">
                <label class="clan-aux-filter-label">Filter spots
                    <input type="search" class="clan-aux-filter" data-clan-aux-form-filter value="${text(form.spotFilter || '', '')}" placeholder="Filter spots" aria-label="Filter hunting spots">
                </label>
                <label class="clan-aux-field">Ground
                    <select class="clan-aux-select" data-clan-aux-form-spot aria-label="Squad hunting spot">
                        ${spotOptions(state, { filter: form.spotFilter, selectedId: form.spotId, selectedName: form.spotName, averageLevel })}
                    </select>
                </label>
            </div>` : '';
        const validation = validateForm(form, state);
        const busy = Boolean(form.saving) || Boolean(state.saving);
        const count = `${selected.length} / ${number(limits.maxMembers)} (min ${number(limits.minMembers)})`;
        return `<form class="clan-aux-form" data-clan-aux-form="${text(form.hostId)}" data-mode="${isEdit ? 'edit' : 'create'}" aria-label="${isEdit ? 'Edit auxiliary squad' : 'New auxiliary squad'}">
            <div class="clan-aux-form-head"><strong>${isEdit ? `Edit ${text(form.name, 'squad')}` : 'New auxiliary squad'}</strong>
                <span>Squads stay together: their bots keep the ground and the directive you set here.</span></div>
            <div class="clan-aux-form-row">
                <label class="clan-aux-field">Name
                    <input type="text" data-clan-aux-form-name value="${text(form.name, '')}" maxlength="${number(limits.maxName)}" placeholder="Squad name" autocomplete="off"${busy ? ' disabled' : ''}>
                </label>
                <label class="clan-aux-field">Directive
                    <select class="clan-aux-select" data-clan-aux-form-directive${busy ? ' disabled' : ''}>
                        ${directives.map((value) => `<option value="${text(value)}"${value === form.directive ? ' selected' : ''}>${text(directiveLabel(value))}</option>`).join('')}
                    </select>
                </label>
            </div>
            ${spotBlock}
            <fieldset class="clan-aux-roster"><legend>Clan bots <b data-clan-aux-form-count>${count}</b></legend>
                <div class="clan-aux-checks">${rows || '<p class="clan-aux-hint">The clan has no bots to place in a squad.</p>'}</div>
            </fieldset>
            ${form.message ? `<p class="clan-aux-form-message" role="alert">${text(form.message)}</p>` : ''}
            <div class="clan-aux-form-actions">
                <button type="submit" class="clan-aux-button is-primary" data-clan-aux-form-submit${busy || !validation.ok ? ' disabled' : ''}>${isEdit ? 'Save squad' : 'Create squad'}</button>
                <button type="button" class="clan-aux-button" data-clan-aux-cancel${busy ? ' disabled' : ''}>Cancel</button>
            </div>
        </form>`;
    }

    function noticeMarkup(state) {
        const parts = [];
        if (state.error) parts.push(`<p class="clan-aux-notice is-error" role="alert">${text(state.error)}</p>`);
        if (state.message) {
            parts.push(`<p class="clan-aux-notice is-${text(state.message.kind || 'info')}" role="status">${text(state.message.text)}</p>`);
        }
        return parts.join('');
    }

    // The host of the clan detail or of the manager tab. A clan that is not
    // player-managed renders nothing: its squads cannot be edited from here.
    function renderSection(state, context, hostId) {
        if (context?.playerManaged !== true) return '';
        const squads = state.squads || [];
        const form = state.form && String(state.form.hostId) === String(hostId) ? renderForm(state, context) : '';
        const cards = squads.map((squad) => renderSquadCard(state, context, squad)).join('');
        const loading = !state.loaded && state.loading;
        return `<div class="clan-aux-header">
            <div class="clan-aux-heading">
                <span class="section-kicker">Auxiliary squads</span>
                <h3 class="clan-aux-title">Squads of the clan bots</h3>
                <p class="clan-aux-description">A squad keeps its bots together and holds its ground. It keeps running when you close Observer.</p>
            </div>
            <div class="clan-aux-actions">
                <button type="button" class="clan-aux-button is-primary" data-clan-aux-new${state.saving ? ' disabled' : ''}>New squad</button>
                <button type="button" class="clan-aux-button" data-clan-aux-import${state.saving ? ' disabled' : ''} title="Create squads from the extra groups of the clan leader's saved party">Import from .partysave</button>
                <button type="button" class="clan-aux-button" data-clan-aux-export${state.saving ? ' disabled' : ''} title="Write the squads to the clan leader's saved party as extra groups">Export to .partyload</button>
            </div>
        </div>
        <p class="clan-aux-hint">Import reads the extra groups of the clan leader's .partysave; Export writes the squads as extra groups of the .partyload used in game.</p>
        ${noticeMarkup(state)}
        ${form}
        ${loading && !squads.length ? '<div class="clan-aux-loading"><span class="loading-orbit"></span>Loading squads…</div>' : ''}
        ${cards ? `<div class="clan-aux-list">${cards}</div>` : loading ? ''
            : '<p class="clan-aux-empty">No auxiliary squads yet. Create one to keep a group of clan bots together on their own ground.</p>'}`;
    }

    function create(options = {}) {
        const state = {
            clanId: 0,
            squads: [],
            directives: [...DEFAULT_DIRECTIVES],
            limits: { ...DEFAULT_LIMITS },
            loaded: false,
            loading: false,
            error: null,
            message: null,
            saving: false,
            form: null,
            spotDrafts: {},
            cardFilters: {},
            pendingDeletes: {},
            spots: null,
            spotsLoading: false,
            spotsError: null,
            lastFetchAt: 0
        };
        const hosts = [];
        let hostSeq = 0;
        const request = typeof options.fetch === 'function' ? options.fetch
            : (...args) => root.fetch(...args);

        const base = () => `/observer/api/clan/${state.clanId}/squads`;

        // A re-render swaps the markup of a host, so the element the player is in
        // is remembered by its data attribute and focused again afterwards: the
        // catalogue arriving must not throw the caret out of a filter or the form.
        const FOCUS_ATTRIBUTES = ['data-clan-aux-form-name', 'data-clan-aux-form-directive',
            'data-clan-aux-form-spot', 'data-clan-aux-form-filter', 'data-clan-aux-card-directive',
            'data-clan-aux-card-spot', 'data-clan-aux-card-filter', 'data-clan-aux-form-member'];

        function focusSnapshot(entry) {
            const host = entry?.host;
            const active = root?.document?.activeElement || null;
            if (!active || !host || typeof host.contains !== 'function' || !host.contains(active)) return null;
            for (const attribute of FOCUS_ATTRIBUTES) {
                const value = typeof active.getAttribute === 'function' ? active.getAttribute(attribute) : null;
                if (value === null || value === undefined) continue;
                return {
                    host,
                    attribute,
                    value: String(value),
                    selectionStart: Number.isInteger(active.selectionStart) ? active.selectionStart : null,
                    selectionEnd: Number.isInteger(active.selectionEnd) ? active.selectionEnd : null
                };
            }
            return null;
        }

        function restoreFocus(snapshot) {
            if (!snapshot || typeof snapshot.host?.querySelector !== 'function') return;
            let target = null;
            try {
                target = snapshot.host.querySelector(`[${snapshot.attribute}="${snapshot.value}"]`)
                    || snapshot.host.querySelector(`[${snapshot.attribute}]`);
            } catch (_) { target = null; }
            if (!target || typeof target.focus !== 'function') return;
            try {
                target.focus();
                if (snapshot.selectionStart !== null && typeof target.setSelectionRange === 'function') {
                    target.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd ?? snapshot.selectionStart);
                }
            } catch (_) { /* the node went away with its host */ }
        }

        function renderAll() {
            // A manager tab re-render replaces its host: the entry that pointed at
            // the detached node goes, so a long session does not accumulate them.
            for (let index = hosts.length - 1; index >= 0; index -= 1) {
                if (hosts[index].host?.isConnected === false) hosts.splice(index, 1);
            }
            for (const entry of hosts) {
                if (!entry.host) continue;
                const focus = focusSnapshot(entry);
                entry.host.innerHTML = renderSection(state, entry.context, entry.id);
                restoreFocus(focus);
            }
        }

        function squadById(squadId) {
            return (state.squads || []).find((squad) => Number(squad.squadId) === Number(squadId)) || null;
        }

        async function readResponse(response, fallback) {
            let data = null;
            try { data = await response.json(); } catch (_) { data = null; }
            if (!response.ok || data?.ok === false || !data) {
                const error = new Error(data?.error || data?.code || fallback || `HTTP ${response.status}`);
                error.code = data?.code || `http_${response.status}`;
                error.status = response.status;
                throw error;
            }
            return data;
        }

        async function loadSquads() {
            const clanId = state.clanId;
            if (!clanId) return;
            state.loading = true;
            try {
                const response = await request(base(), { headers: { Accept: 'application/json' } });
                const data = await readResponse(response, 'Could not load auxiliary squads');
                if (state.clanId !== clanId) return;
                state.squads = Array.isArray(data.squads) ? data.squads : [];
                state.directives = Array.isArray(data.directives) && data.directives.length
                    ? data.directives : [...DEFAULT_DIRECTIVES];
                state.limits = { ...DEFAULT_LIMITS, ...(data.limits || {}) };
                state.loaded = true;
                state.error = null;
                state.lastFetchAt = Date.now();
                for (const squad of state.squads) {
                    if (state.pendingDeletes[squad.squadId] && squad.status !== 'paused') {
                        delete state.pendingDeletes[squad.squadId];
                    }
                }
            } catch (error) {
                state.error = errorMessage(error, 'Could not load auxiliary squads');
            } finally {
                state.loading = false;
                renderAll();
            }
        }

        // The catalogue comes from app.js when it already holds one; a standalone
        // host, an in-flight read (app.js answers null) or a failed shared read
        // falls back to the endpoint itself.
        async function ensureSpots(context) {
            if (Array.isArray(state.spots) || state.spotsLoading) return state.spots;
            state.spotsLoading = true;
            state.spotsError = null;
            renderAll();
            try {
                let spots = null;
                if (typeof context?.loadSpots === 'function') {
                    try { spots = await context.loadSpots(); } catch (_) { spots = null; }
                }
                if (!Array.isArray(spots) || !spots.length) {
                    const response = await request('/observer/api/clans/assignable-spots', { headers: { Accept: 'application/json' } });
                    const data = await readResponse(response, 'Could not load hunting spots');
                    spots = Array.isArray(data?.spots) ? data.spots : [];
                }
                state.spots = spots;
            } catch (error) {
                state.spotsError = errorMessage(error, 'Could not load hunting spots');
            } finally {
                state.spotsLoading = false;
                renderAll();
            }
            return state.spots;
        }

        // A squad that already holds a ground needs the catalogue without any
        // click of the player: the card is rendered right after the list, so the
        // select shows readable options from the first paint on.
        function spotsNeeded() {
            if ((state.squads || []).some((squad) => String(squad.directive) === 'farm_spot')) return true;
            return Boolean(state.form) && String(state.form.directive) === 'farm_spot';
        }

        function liveContext() {
            const entry = hosts.find((candidate) => candidate.host?.isConnected !== false) || hosts[0] || null;
            return entry?.context || null;
        }

        function maybeEnsureSpots() {
            // A failed read stays failed until the player asks again (a form or a
            // directive click): the 4 s poll must not retry it on every mount.
            if (Array.isArray(state.spots) || state.spotsLoading || state.spotsError || !spotsNeeded()) return;
            ensureSpots(liveContext());
        }

        function reset() {
            state.clanId = 0;
            state.squads = [];
            state.directives = [...DEFAULT_DIRECTIVES];
            state.limits = { ...DEFAULT_LIMITS };
            state.loaded = false;
            state.loading = false;
            state.error = null;
            state.message = null;
            state.saving = false;
            state.form = null;
            state.spotDrafts = {};
            state.cardFilters = {};
            state.pendingDeletes = {};
            state.spots = null;
            state.spotsLoading = false;
            state.spotsError = null;
            state.lastFetchAt = 0;
            hosts.length = 0;
        }

        function isEditing() {
            return Boolean(state.form) || Boolean(state.saving);
        }

        function openForm(entry, mode = 'create', squad = null) {
            state.form = {
                hostId: entry?.id || '',
                mode,
                squadId: Number(squad?.squadId) || 0,
                revision: Number(squad?.revision) || 0,
                name: squad?.name || '',
                directive: squad?.directive || 'auto',
                spotId: squad?.spotId || null,
                spotName: squad?.spotName || null,
                memberIds: squad ? [...(squad.memberIds || [])] : [],
                spotFilter: '',
                message: null,
                saving: false
            };
            state.message = null;
            renderAll();
            if (state.form.directive === 'farm_spot') ensureSpots(entry?.context);
        }

        function closeForm() {
            if (state.saving) return;
            state.form = null;
            renderAll();
        }

        async function patchSquad(entry, squad, patch, successMessage) {
            state.saving = true;
            state.message = null;
            renderAll();
            let ok = false;
            try {
                const response = await request(`${base()}/${squad.squadId}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ expectedRevision: squad.revision, patch })
                });
                await readResponse(response, 'Could not update the squad');
                state.message = { kind: 'success', text: successMessage || `${squad.name} updated` };
                ok = true;
                await loadSquads();
            } catch (error) {
                state.message = { kind: 'error', text: errorMessage(error, 'Could not update the squad') };
                if (String(error?.code) === 'squad_changed') await loadSquads();
            } finally {
                state.saving = false;
                renderAll();
            }
            return ok;
        }

        async function saveForm(entry) {
            const form = state.form;
            if (!form) return;
            const validation = validateForm(form, state);
            if (!validation.ok) {
                form.message = validation.message;
                renderAll();
                return;
            }
            const isEdit = form.mode === 'edit';
            const body = isEdit
                ? { expectedRevision: form.revision, patch: validation.value }
                : { ...validation.value, status: 'enabled' };
            state.saving = true;
            form.saving = true;
            form.message = null;
            renderAll();
            try {
                const response = await request(isEdit ? `${base()}/${form.squadId}` : base(), {
                    method: isEdit ? 'PATCH' : 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify(body)
                });
                const result = await readResponse(response, 'Could not save the squad');
                state.form = null;
                state.message = result?.pending
                    ? { kind: 'info', text: `${validation.value.name} waits for combat to end before it forms` }
                    : { kind: 'success', text: isEdit ? `${validation.value.name} saved` : `${validation.value.name} created` };
                await loadSquads();
            } catch (error) {
                form.saving = false;
                form.message = errorMessage(error, 'Could not save the squad');
                if (String(error?.code) === 'squad_changed') await loadSquads();
            } finally {
                state.saving = false;
                renderAll();
            }
        }

        async function deleteSquad(entry, squadId) {
            const squad = squadById(squadId);
            state.saving = true;
            state.message = null;
            renderAll();
            try {
                const response = await request(`${base()}/${squadId}`, { method: 'DELETE' });
                const result = await readResponse(response, 'Could not delete the squad');
                if (result?.pending) {
                    state.pendingDeletes[squadId] = true;
                    state.message = { kind: 'info',
                        text: `${squad?.name || 'Squad'}: the party is near a player, so the squad is paused and ends after combat.` };
                } else {
                    delete state.pendingDeletes[squadId];
                    state.message = { kind: 'success', text: `${squad?.name || 'Squad'} deleted` };
                }
                await loadSquads();
            } catch (error) {
                state.message = { kind: 'error', text: errorMessage(error, 'Could not delete the squad') };
            } finally {
                state.saving = false;
                renderAll();
            }
        }

        // Farm spot needs a ground: picking the directive only opens the spot
        // picker, the request waits for a chosen spot.
        async function updateDirective(entry, squadId, value) {
            const squad = squadById(squadId);
            if (!squad) return;
            if (value === 'farm_spot' && !squad.spotId) {
                state.spotDrafts[squadId] = { directive: 'farm_spot', spotId: null };
                state.message = null;
                renderAll();
                ensureSpots(entry?.context);
                return;
            }
            if (value === squad.directive) {
                delete state.spotDrafts[squadId];
                renderAll();
                return;
            }
            const patch = { directive: value };
            if (value !== 'farm_spot') patch.spotId = null;
            await patchSquad(entry, squad, patch, `${squad.name}: ${directiveLabel(value)}`);
            delete state.spotDrafts[squadId];
            renderAll();
        }

        async function selectSpot(entry, squadId, spotId) {
            const squad = squadById(squadId);
            if (!squad) return;
            const draft = state.spotDrafts[squadId];
            if (!spotId) {
                if (draft) state.spotDrafts[squadId] = { ...draft, spotId: null };
                renderAll();
                return;
            }
            if (draft) state.spotDrafts[squadId] = { ...draft, spotId };
            const saved = squad.directive === 'farm_spot' && String(squad.spotId || '') === String(spotId);
            if (saved) {
                delete state.spotDrafts[squadId];
                renderAll();
                return;
            }
            await patchSquad(entry, squad, { directive: 'farm_spot', spotId }, `${squad.name}: ground set`);
            delete state.spotDrafts[squadId];
            renderAll();
        }

        async function togglePause(entry, squad) {
            const next = squad.status === 'paused' ? 'enabled' : 'paused';
            await patchSquad(entry, squad, { status: next },
                `${squad.name}: ${next === 'paused' ? 'paused' : 'resumed'}`);
        }

        async function presetRequest(entry, kind) {
            state.saving = true;
            state.message = null;
            renderAll();
            try {
                const response = await request(`${base()}/${kind}-preset`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: '{}'
                });
                const result = await readResponse(response, kind === 'import'
                    ? 'Could not import the saved party' : 'Could not export the squads');
                if (kind === 'import') {
                    const created = Array.isArray(result.created) ? result.created.length : 0;
                    const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0;
                    state.message = created
                        ? { kind: 'success', text: `Imported ${created} squad${created === 1 ? '' : 's'}${skipped ? `, skipped ${skipped}` : ''}.` }
                        : { kind: 'info', text: 'Nothing to import: the extra groups of the saved party are already in squads, use no free bots, or the clan has no saved main party.' };
                } else {
                    const squads = Number(result.squads) || 0;
                    const total = Number(result.total) || 0;
                    state.message = { kind: 'success',
                        text: `Exported ${squads} squad${squads === 1 ? '' : 's'} (${total} bots) to the .partyload preset.` };
                }
                await loadSquads();
            } catch (error) {
                state.message = { kind: 'error', text: errorMessage(error, 'Could not use the saved party') };
            } finally {
                state.saving = false;
                renderAll();
            }
        }

        function formHost() {
            const form = state.form;
            if (!form) return null;
            const entry = hosts.find((candidate) => String(candidate.id) === String(form.hostId));
            return entry?.host || null;
        }

        // Live feedback only: the counter and the Create/Save button follow the
        // draft without a re-render, so the name field keeps its caret.
        function syncFormControls() {
            const form = state.form;
            const host = formHost();
            if (!form || !host?.querySelector) return;
            const limits = formLimits(state);
            const counter = host.querySelector('[data-clan-aux-form-count]');
            if (counter) {
                counter.textContent = `${(form.memberIds || []).length} / ${number(limits.maxMembers)} (min ${number(limits.minMembers)})`;
            }
            const submit = host.querySelector('[data-clan-aux-form-submit]');
            if (submit) submit.disabled = Boolean(form.saving) || Boolean(state.saving) || !validateForm(form, state).ok;
        }

        function onFormMember(characterId, checked) {
            const form = state.form;
            if (!form) return;
            const ids = new Set((form.memberIds || []).map(Number));
            if (checked) ids.add(Number(characterId));
            else ids.delete(Number(characterId));
            form.memberIds = [...ids];
            form.message = null;
            syncFormControls();
        }

        function onFormDirective(entry, value) {
            const form = state.form;
            if (!form) return;
            form.directive = value;
            form.message = null;
            if (value !== 'farm_spot') {
                form.spotId = null;
                form.spotName = null;
            }
            renderAll();
            if (value === 'farm_spot') ensureSpots(entry?.context);
        }

        function onFormSpot(value) {
            const form = state.form;
            if (!form) return;
            form.spotId = value || null;
            // A ground picked from the catalogue reads by its own name; the label
            // of the squad's old ground must not stick to it.
            form.spotName = catalogSpotName(state, form.spotId);
            form.message = null;
            syncFormControls();
        }

        function onFormFilter(value) {
            const form = state.form;
            if (!form) return;
            form.spotFilter = value;
            form.message = null;
            const entry = hosts.find((candidate) => String(candidate.id) === String(form.hostId));
            const select = entry?.host?.querySelector?.('[data-clan-aux-form-spot]');
            if (select) {
                select.innerHTML = spotOptions(state, { filter: value, selectedId: form.spotId,
                    selectedName: form.spotName,
                    averageLevel: squadAverageLevel(form.memberIds, entry.context) });
            }
            syncFormControls();
        }

        function onCardFilter(entry, squadId, value) {
            state.cardFilters[squadId] = value;
            const squad = squadById(squadId);
            const select = entry?.host?.querySelector?.(`[data-clan-aux-card-spot="${squadId}"]`);
            if (!select || !squad) return;
            const draft = state.spotDrafts[squadId];
            select.innerHTML = spotOptions(state, { filter: value,
                selectedId: draft ? draft.spotId : squad.spotId,
                selectedName: draft ? null : squad.spotName,
                averageLevel: squadAverageLevel(squad.memberIds, entry.context) });
        }

        function closest(event, selector) {
            const target = event?.target;
            return target && typeof target.closest === 'function' ? target.closest(selector) : null;
        }

        function onClick(entry, event) {
            const createButton = closest(event, '[data-clan-aux-new]');
            if (createButton) { event.preventDefault(); openForm(entry, 'create'); return; }
            const cancelButton = closest(event, '[data-clan-aux-cancel]');
            if (cancelButton) { event.preventDefault(); closeForm(); return; }
            const editButton = closest(event, '[data-clan-aux-edit]');
            if (editButton) {
                event.preventDefault();
                const squad = squadById(Number(editButton.dataset.clanAuxEdit));
                if (squad) openForm(entry, 'edit', squad);
                return;
            }
            const deleteButton = closest(event, '[data-clan-aux-delete]');
            if (deleteButton) {
                event.preventDefault();
                deleteSquad(entry, Number(deleteButton.dataset.clanAuxDelete));
                return;
            }
            const toggleButton = closest(event, '[data-clan-aux-toggle]');
            if (toggleButton) {
                event.preventDefault();
                const squad = squadById(Number(toggleButton.dataset.clanAuxToggle));
                if (squad) togglePause(entry, squad);
                return;
            }
            if (closest(event, '[data-clan-aux-import]')) { event.preventDefault(); presetRequest(entry, 'import'); return; }
            if (closest(event, '[data-clan-aux-export]')) { event.preventDefault(); presetRequest(entry, 'export'); }
        }

        function onChange(entry, event) {
            const cardDirective = closest(event, '[data-clan-aux-card-directive]');
            if (cardDirective) {
                updateDirective(entry, Number(cardDirective.dataset.clanAuxCardDirective), cardDirective.value);
                return;
            }
            const cardSpot = closest(event, '[data-clan-aux-card-spot]');
            if (cardSpot) {
                selectSpot(entry, Number(cardSpot.dataset.clanAuxCardSpot), cardSpot.value);
                return;
            }
            const formDirective = closest(event, '[data-clan-aux-form-directive]');
            if (formDirective) { onFormDirective(entry, formDirective.value); return; }
            const formSpot = closest(event, '[data-clan-aux-form-spot]');
            if (formSpot) { onFormSpot(formSpot.value); return; }
            const memberBox = closest(event, '[data-clan-aux-form-member]');
            if (memberBox) onFormMember(Number(memberBox.dataset.clanAuxFormMember), Boolean(memberBox.checked));
        }

        function onInput(entry, event) {
            const nameInput = closest(event, '[data-clan-aux-form-name]');
            if (nameInput) {
                if (state.form) {
                    state.form.name = nameInput.value;
                    state.form.message = null;
                }
                syncFormControls();
                return;
            }
            const formFilter = closest(event, '[data-clan-aux-form-filter]');
            if (formFilter) { onFormFilter(formFilter.value); return; }
            const cardFilter = closest(event, '[data-clan-aux-card-filter]');
            if (cardFilter) onCardFilter(entry, Number(cardFilter.dataset.clanAuxCardFilter), cardFilter.value);
        }

        function onSubmit(entry, event) {
            if (closest(event, '[data-clan-aux-form]')) {
                event.preventDefault?.();
                saveForm(entry);
            }
        }

        function bind(entry) {
            const host = entry.host;
            if (entry.bound || !host || typeof host.addEventListener !== 'function') return;
            entry.bound = true;
            host.addEventListener('click', (event) => onClick(entry, event));
            host.addEventListener('change', (event) => onChange(entry, event));
            host.addEventListener('input', (event) => onInput(entry, event));
            host.addEventListener('submit', (event) => onSubmit(entry, event));
        }

        // Mounts the section into a host. A clan that is not player-managed stays
        // hidden and empty; a clan switch resets the drafts. While a form or a
        // save is open the poll does not refetch, so the draft survives.
        async function mount(host, context) {
            if (!host) return;
            const normalized = {
                clanId: Number(context?.clanId || context?.clan?.id) || 0,
                clan: context?.clan || null,
                playerManaged: context?.playerManaged === true || context?.clan?.playerManaged === true,
                members: Array.isArray(context?.members) ? context.members : [],
                loadSpots: typeof context?.loadSpots === 'function' ? context.loadSpots : null
            };
            if (!normalized.playerManaged) {
                host.hidden = true;
                host.innerHTML = '';
                const index = hosts.findIndex((entry) => entry.host === host);
                if (index >= 0) hosts.splice(index, 1);
                return;
            }
            if (state.clanId && state.clanId !== normalized.clanId) reset();
            state.clanId = normalized.clanId;
            let entry = hosts.find((candidate) => candidate.host === host);
            if (!entry) {
                entry = { host, context: normalized, id: `aux-${++hostSeq}`, bound: false };
                hosts.push(entry);
            } else {
                entry.context = normalized;
            }
            // A form open in a host that was replaced (a manager tab switch) moves
            // to the live host instead of disappearing with the detached node.
            const liveHosts = hosts.filter((candidate) => candidate.host?.isConnected !== false);
            if (state.form && !liveHosts.some((candidate) => String(candidate.id) === String(state.form.hostId))) {
                state.form.hostId = entry.id;
            }
            bind(entry);
            host.hidden = false;
            const stale = !state.loaded || (!isEditing() && Date.now() - state.lastFetchAt > REFETCH_MS);
            if (!state.loading && state.clanId && stale) {
                renderAll();
                await loadSquads();
            }
            renderAll();
            // A squad that already farms a ground paints readable options as soon
            // as the list is in: the catalogue load is no longer tied to a click.
            maybeEnsureSpots();
        }

        return {
            state,
            mount,
            reset,
            isEditing,
            loadSquads,
            ensureSpots,
            maybeEnsureSpots,
            render: renderAll,
            openForm,
            closeForm,
            saveForm,
            deleteSquad,
            updateDirective,
            selectSpot,
            togglePause,
            presetRequest
        };
    }

    const api = { create, renderSection, renderSquadCard, renderForm, statusBadge, spotOptions,
        spotOptionLabel, spotName, validateForm, squadOwnership };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.WorldObserverClanAuxiliaries = api;
}(typeof window !== 'undefined' ? window : globalThis));
