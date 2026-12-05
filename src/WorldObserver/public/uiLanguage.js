(function initWorldObserverUiLanguage(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.WorldObserverUiLanguage = api;
})(typeof window !== 'undefined' ? window : globalThis, () => {
    const LABELS = Object.freeze({
        status: Object.freeze({
            active: 'Active',
            blocked: 'Blocked',
            cancelled: 'Cancelled',
            complete: 'Completed',
            completed: 'Completed',
            executing: 'In progress',
            failed: 'Blocked',
            idle: 'Idle',
            pending: 'Queued',
            paused: 'Paused',
            preparing: 'Preparing',
            running: 'Running',
            succeeded: 'Completed'
        }),
        type: Object.freeze({
            adena: 'Adena',
            equipment: 'Equipment',
            item: 'Item',
            operation: 'Operation'
        }),
        plan: Object.freeze({
            contribution: 'Contribution',
            craft: 'Crafting',
            farm: 'Farming',
            goal_plan: 'Goal planning',
            market: 'Market',
            party: 'Party operation',
            prepare: 'Party preparation',
            warehouse: 'Warehouse'
        }),
        reason: Object.freeze({
            clan_craft_crafter_unavailable: 'Waiting for a clan crafter',
            clan_craft_recipe_unavailable: 'No crafting recipe',
            clan_craft_material_source_unavailable: 'Missing materials have no suitable drop source',
            clan_craft_collecting_materials: 'Gathering crafting materials',
            clan_craft_component_ready: 'Crafting components',
            clan_craft_ready: 'Ready to craft',
            clan_craft_success: 'Craft succeeded',
            clan_craft_failure: 'Craft failed; inputs consumed',
            clan_equipment_craft: 'Crafting clan gear',
            clan_equipment_farm: 'Farming clan gear',
            clan_equipment_market: 'Buying clan gear',
            clan_equipment_prepare: 'Preparing a clan party',
            clan_order_delivered: 'Delivered to member',
            farm_source_selected: 'Drop source selected',
            goal_completed: 'Goal completed',
            item_source_unavailable: 'No known drop source',
            item_level_up: 'Member level increased',
            market_demand_open: 'Market request opened',
            market_no_offer: 'No suitable offer',
            market_offer_available: 'Offer available',
            market_offer_unavailable: 'Waiting for an offer',
            no_equipment_beneficiary: 'No compatible upgrade found',
            party_not_ready: 'Party not ready',
            party_operation_started: 'Clan party deployed',
            party_operation_succeeded: 'Clan operation completed',
            party_ready: 'Party ready',
            player_managed_sync: 'Player clan synced',
            player_order_edit: 'Goal updated',
            player_order_cancel: 'Order cancelled',
            player_order_pause: 'Order paused',
            player_order_replan: 'Order replanned',
            player_order_resume: 'Order resumed',
            stale_snapshot: 'World state changed',
            terminal_level: 'Maximum clan level reached',
            warehouse_delivery_pending: 'Waiting to deliver',
            warehouse_progress: 'Warehouse progress'
        }),
        event: Object.freeze({
            player_order_crafted: 'Order item crafted',
            player_order_craft_failed: 'Craft attempt failed',
            player_order_pause: 'Goal paused',
            player_order_resume: 'Goal resumed',
            player_order_cancel: 'Goal cancelled',
            player_order_replan: 'Plan recalculated',
            action_failed: 'Action blocked',
            action_succeeded: 'Action completed',
            equipment_goal_advanced: 'Gear goal advanced',
            equipment_goal_created: 'Gear goal created',
            equipment_goal_updated: 'Gear goal updated',
            goal_completed: 'Goal completed',
            goal_created: 'Goal created',
            goal_plan_selected: 'Plan selected',
            goal_progress: 'Goal progress',
            party_operation_started: 'Operation started',
            party_operation_succeeded: 'Operation completed',
            party_roster_refreshed: 'Party roster refreshed',
            player_order_cancelled: 'Order cancelled',
            player_order_completed: 'Order completed',
            player_order_edit: 'Goal updated',
            player_order_created: 'Order created',
            player_order_paused: 'Order paused',
            player_order_progress: 'Order progress',
            player_order_replanned: 'Order replanned',
            player_order_resumed: 'Order resumed'
        }),
        strategy: Object.freeze({
            craft: 'Crafting',
            direct_drop: 'Direct drop',
            farm: 'Farming',
            market: 'Market'
        }),
        botControl: Object.freeze({
            loopback_only: 'Bot controls can only be changed from the host machine',
            invalid_content_type: 'Invalid request format',
            invalid_target: 'Invalid clan or bot selected',
            invalid_control_patch: 'No valid bot settings were provided',
            target_not_player_managed: 'Only bots in a player-managed clan can be configured',
            not_player_managed: 'Only bots in a player-managed clan can be configured',
            character_not_found: 'Bot not found',
            not_found: 'Bot not found',
            not_clan_member: 'This bot is no longer a member of the clan',
            not_member: 'This bot is no longer a member of the clan',
            target_not_bot: 'Only clan bots can be configured here',
            not_bot: 'Only clan bots can be configured here',
            bot_life_state_missing: 'Bot simulation state is unavailable',
            invalid_current_class: 'Bot class could not be recognized',
            invalid_class_plan: 'Choose a valid class branch or Auto',
            unreachable_class_plan: 'This class branch is not reachable from the bot’s current class',
            class_branch_locked: 'Class branch is locked after the 2nd class transfer',
            invalid_level_lock: 'Enter a whole level within the allowed cap, or leave blank to unlock',
            level_lock_below_current: 'Level cap cannot be lower than the bot’s current level',
            invalid_combat_stance: 'Choose a valid combat stance',
            invalid_buff_mode: 'Choose a valid buff mode',
            invalid_support_only: 'Support-only setting must be on or off',
            invalid_spoil_first: 'Spoil-first setting must be on or off',
            invalid_directive: 'Choose a valid directive',
            invalid_assigned_spot: 'Choose a valid hunting spot',
            raid_spot_not_allowed: 'Raid boss locations cannot be assigned as a farming spot',
            assigned_spot_required: 'Choose a hunting spot to activate Farm spot',
            invalid_standby_town: 'Choose a valid standby town or Auto',
            stale_snapshot: 'Bot state changed while saving. Try again',
            stale_revision: 'Bot state changed while saving. Try again'
        }),
        squad: Object.freeze({
            clan_not_player_managed: 'Only a player-managed clan can keep auxiliary squads',
            squad_not_found: 'This squad no longer exists',
            squad_changed: 'The squad changed while you were editing. Review it and try again',
            squad_name_taken: 'This clan already has a squad with that name',
            invalid_clan: 'The selected clan is invalid',
            invalid_name: 'Enter a squad name',
            invalid_members: 'Choose different clan bots for the squad',
            squad_too_small: 'A squad needs at least two bots',
            squad_too_large: 'A squad holds at most nine bots',
            invalid_directive: 'Choose a valid directive',
            invalid_assigned_spot: 'Choose a valid hunting spot',
            assigned_spot_required: 'Choose a hunting spot to activate Farm spot',
            invalid_status: 'Choose a valid squad state',
            invalid_patch: 'No valid squad changes were provided',
            member_already_in_squad: 'One of these bots is already in another squad',
            member_busy: 'One of these bots is busy and cannot join a squad right now',
            not_clan_member: 'One of these bots is not a member of the clan',
            invalid_target: 'Invalid clan or squad selected',
            preset_empty: 'The saved party has no extra groups to import',
            main_party_preset_required: 'Save a main party in game first: export needs a base composition',
            invalid_content_type: 'Invalid request format'
        }),
        combatStance: Object.freeze({
            balanced: 'Balanced',
            aggressive: 'Aggressive',
            defensive: 'Defensive',
            ranged: 'Ranged'
        }),
        buffMode: Object.freeze({
            auto: 'Auto',
            physical: 'Physical',
            magic: 'Magic',
            minimal: 'Minimal'
        }),
        directive: Object.freeze({
            auto: 'Auto',
            farm_spot: 'Farm spot',
            earn_adena: 'Earn Adena',
            standby_town: 'Standby in town'
        })
    });

    function humanize(value, fallback = '—') {
        if (value === null || value === undefined || value === '') return fallback;
        const raw = String(value).trim();
        const looksLikeCode = /[_-]/.test(raw) || /[a-z0-9][A-Z]/.test(raw) || !/\s/.test(raw);
        if (!looksLikeCode || /^[A-Z0-9.]+$/.test(raw)) return raw || fallback;
        const words = raw
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replaceAll('_', ' ')
            .replaceAll('-', ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase()
            .replace(/\bone handed\b/g, 'one-handed');
        return words ? words.charAt(0).toUpperCase() + words.slice(1) : fallback;
    }

    function label(group, value, fallback = '—') {
        if (value === null || value === undefined || value === '') return fallback;
        return LABELS[group]?.[String(value)] || humanize(value, fallback);
    }

    return { LABELS, humanize, label };
});
