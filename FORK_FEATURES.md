# L2Solo Fork Features (`feat/clan-bot-control`)

This fork builds on top of **L2Solo** (`0.3.1+`) with a "thin hooks, thick modules" architecture designed to stay cleanly mergeable with upstream releases. All additions are scoped strictly to **player-managed clans** and **manually launched player autopilot alts**, keeping autonomous world simulation, bot economy, and castle siege mechanics intact.

---

## 1. Player-Managed Clan Bot Control

Available directly inside **World Observer** on the clan detail card and clan manager (hidden for `autonomous` clans).

- **Class Progression Plans:** Pin an explicit class transfer branch (`classPlan`) for any generated bot in a player-managed clan. Changing a branch resets only that bot's personal equipment plan without polluting shared progression memos.
- **Level Caps & Persistent Combat Policies:**
  - **Level Lock:** Cap a bot's progression at a chosen level (halts XP gain and aligns cold/hot economic valuations and party comparisons).
  - **Combat Policy (`HotBotPolicyOverlay`):** Configure per-bot `combatStance` (`balanced`, `aggressive`, `defensive`, `ranged`), `buffMode` (`auto`, `physical`, `magic`, `minimal`), `supportOnly`, and `spoilFirst` (up to 3 spoil attempts before DPS).
- **Autonomous Bot Directives:**
  - `auto` — standard autonomous progression.
  - `farm_spot` — anchors the bot to a chosen non-raid hunting ground across both cold and hot simulation.
  - `earn_adena` — shifts spot selection and economic weighting toward maximum net Adena/loot income.
  - `standby_town` — recalls and holds the bot in a chosen town (resting via the unified `Posture` owner) without triggering fault holds.
  - **Priority Hierarchy:** Active castle sieges (`botSiegeParty`, `playerSiegeCastle`, `siegeSupplyPreparation`), player party/command party summons, clan operations, and survival recovery always outrank personal directives.
- **Data Safety:** Stored in `bot_life_state.statsJson.clanControl`, protected from worker overwrites via `Database.preserveClanControlSql` and `ColdSimulationOwner.withClanControlLeaf`, and automatically cleared when a bot leaves, is kicked, or the clan dissolves.

---

## 2. Persistent Auxiliary Squads 

Form permanent, self-sustaining sub-parties of **2–9 clan bots** inside a player-managed clan without keeping the player online.

- **Lifecycle & Protection:** Stored in a lazily created `clan_auxiliary_squads` table and reconciled every 30s into `bot_background_parties` (`aux_<id>_<generation>`). Auxiliary parties resist voluntary disbanding (`soloSooner`, `outleveled`, `weapon_bridge`) and handle `bag_full` via temporary market/town trips with automatic return tickets.
- **Squad Directives:** `auto`, `farm_spot` (pinned across cold and hot lifecycle), and `earn_adena`, plus `active` / `paused` states. Member personal `clanControl` snapshots are preserved while in a squad and restored automatically on pause, removal, or disband.
- **In-Game `.partysave` / `.partyload` / `.siege` Bridge:**
  - **Import from `.partysave`:** Turns saved additional command parties from `character_party_presets` into persistent auxiliary squads.
  - **Export to `.partyload`:** Writes active squads into the leader's `additional` preset slots without overwriting the leader's `main` party, allowing one-command deployment into `ClanCommandParty` and `.siege`.
- **World Observer UI:** Dedicated **Auxiliary squads** panel (with searchable level-grouped spot selector, live party status badges, duplicate-member guards, and polling-safe edit forms).

---

## 3. Living Autopilot Alts & Personas (Stage 4.5)

Extends the native **Offline Character Autopilot** (`World Observer → Autopilot`) so offline player alts can serve as full-featured party companions while remaining strictly manual-launch only.

- **Multi-Alt Launch per Offline Account:** Multiple characters on a separate offline alt account can run simultaneously. Logging into that account with a real game client safely stops and persists all active alts on that account.
- **`Party companion` Goal Mode:** Spawns the alt ready for `/invite`, `.partyload`, or `.siege` (`lootPolicy: 'keep'`) without wandering off to solo-farm or spend Adena. When invited into a player party, clan command party, or siege, control switches seamlessly to `BotAI` (and `BotAssault` during sieges); leaving the group restores the alt's autopilot task.
- **Standard Personas & Live Combat Policies:**
  - Choose any of the 11 standard `BotPersonaTypes` archetypes (or auto-select by class) and configure native `combatStance`, `buffMode`, `supportOnly`, and `spoilFirst` settings.
  - Profiles persist in `player_autopilot_profiles`, update `bot_personas` with cache invalidation, warm up `BotSocialMemory`, and apply **live** to already-running alts without restarting.
  - Running alts respond to whispers, party chat, and companion reactions just like native bots.
- **Strict Isolation:** Autopilot alts **never** create `bot_life_state` rows, never enter cold `PopulationService` simulation, and remain rejected by `ClanBotControl` (`target_not_bot`) and `ClanSquadService`.

---

## 4. Added HTTP Endpoints (World Observer)

| Endpoint | Methods | Purpose |
| :--- | :--- | :--- |
| `/observer/api/clans/assignable-spots` | `GET` | Cached hunting ground catalog for bot/squad spot pickers |
| `/observer/api/clan/:id/bots/:botId/settings` | `POST` | Update `classPlan`, `levelLock`, combat policy, and personal directive |
| `/observer/api/clan/:id/squads` | `GET`, `POST` | List or create auxiliary squads (`player_managed` only) |
| `/observer/api/clan/:id/squads/:squadId` | `PATCH`, `DELETE` | Update directive/roster/status or delete squad (`pending` if hot) |
| `/observer/api/clan/:id/squads/import-preset` | `POST` | Import auxiliary squads from clan leader's `.partysave` preset |
| `/observer/api/clan/:id/squads/export-preset` | `POST` | Export active squads into leader's `additional` `.partyload` slots |
| `/observer/api/autopilot/profile` | `POST` | Save alt persona archetype & combat policy (loopback-only, live-applied) |