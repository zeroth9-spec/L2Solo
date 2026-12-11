# Upstream Sync & Fork Invariants Playbook

Reference checklist for merging future `pmbstyle/L2Solo` (`upstream/main`) updates into `feat/clan-bot-control`.

---

## 1. Git & Environment Rules

- **Remotes:** `upstream` → `https://github.com/pmbstyle/L2Solo.git`, `origin` → personal GitHub fork.
- **Branches:**
  - `main` — strictly sterile mirror of `upstream/main` (never commit fork changes here).
  - `feat/clan-bot-control` — active fork branch; always sync via `git merge main --no-ff` (never rebase).
- **Local-only custom files (keep unstaged, never include in feature/merge commits):**
  - `data/clan-names.json`
  - `src/GameServer/Bot/Population/BotNameGenerator.js`
- **Upstream-owned files (always accept `main` side on merge, never manually bump):**
  - `package.json`, `package-lock.json`, `release-notes/server.md`.
- **Windows PowerShell rules:**
  - Always quote stash refs: `'stash@{0}'` (unquoted `{0}` fails in PowerShell).
  - Never use bash heredocs (`<<'MSG'`) — use `git commit -m "..."`.

### Standard Update Sequence (PowerShell)

```powershell
# 1. Back up world.sqlite manually, tag current state, stash local names
git tag save/before-X.Y.Z-merge
git stash push -m "local-names-before-X.Y.Z" -- data/clan-names.json src/GameServer/Bot/Population/BotNameGenerator.js

# 2. Fast-forward sterile main from upstream
git checkout main
git pull upstream main
git checkout feat/clan-bot-control

# 3. Preview scope and conflicts before merging (safe, read-only)
git log --oneline feat/clan-bot-control..main
git merge-tree --write-tree feat/clan-bot-control main

# 4. Merge (--no-ff), resolve conflicts, run node --check and tests
git merge main --no-ff -m "Merge upstream X.Y.Z into feat/clan-bot-control"

# 5. Restore ONLY the 2 local name files and push both branches to fork
git checkout 'stash@{0}' -- data/clan-names.json src/GameServer/Bot/Population/BotNameGenerator.js
git reset HEAD -- data/clan-names.json src/GameServer/Bot/Population/BotNameGenerator.js
git stash drop 'stash@{0}'
git push origin main
git push origin feat/clan-bot-control
```

---

## 2. Owned "Thick Modules" (Upstream Should Never Touch These)

- **Clan Bot Control (Stages 1–3):**
  - `src/GameServer/Clan/ClanBotControlPolicy.js`
  - `src/GameServer/Clan/ClanBotControlService.js`
- **Auxiliary Squads (Stage 4):**
  - `src/GameServer/Clan/Auxiliary/ClanSquadPolicy.js`
  - `src/GameServer/Clan/Auxiliary/ClanSquadRepository.js` (lazy SQLite table `clan_auxiliary_squads`)
  - `src/GameServer/Clan/Auxiliary/ClanSquadService.js`
  - `src/WorldObserver/ClanAuxiliarySquadRoutes.js`
  - `src/WorldObserver/public/clanAuxiliaries.js`, `clanAuxiliaries.css`
- **Autopilot Alts & Personas (Stage 4.5):**
  - `src/GameServer/PlayerAutopilot/Companion/AutopilotAltProfileRepository.js` (lazy SQLite table `player_autopilot_profiles`)
  - `src/GameServer/PlayerAutopilot/Companion/AutopilotAltPersonaService.js`
  - `src/GameServer/PlayerAutopilot/Companion/AutopilotCompanionBridge.js`
  - `src/WorldObserver/public/autopilotProfile.js`, `autopilotProfile.css`
- **Fork Docs:** `FORK_FEATURES.md`, `UPSTREAM_SYNC.md`.

---

## 3. Critical "Thin Hooks" & Invariants to Verify After Every Merge

### A. Persistence & Cold Worker Safety
- `src/Database.js`: `preserveClanControlSql`, `COLD_COMMIT_RETURNING ... AS clanControl`, `updateClanBotControl` (`player_managed` + `target_not_bot` gates), `ClanSquadRepository` registration, `delete stats.clanControl` on clan removal.
- `src/GameServer/Bot/Population/ColdSimulationOwner.js`: `withClanControlLeaf`.
- `src/GameServer/Clan/ClanService.js`: `clearSessionClanControl` + `ClanSquadService.onMemberRemoved` / `onClanDisbanded` on leave/kick/disband.
- **Check new upstream migrations:** make sure no new raw `UPDATE bot_life_state SET statsJson = ...` bypasses `preserveClanControlSql`.

### B. Priority & AI Hooks (Stages 1–3)
- `ClanBotControlPolicy.hasHigherPriorityDuty`: castle sieges (`botSiegeParty`, `botSiegeCastleId`, `playerSiegeCastle`, `siegeSupply`, `stats.siegeSupplyPreparation`), player party, clan ops, and survival must always outrank personal directives.
- `HotBotPolicyOverlay.js`: reads `(session?.playerAutopilot && session.autopilotCombatPolicy) || clanCombatPolicy(session)`.
- `PartyBuffLoadout.js` & `BotSupportPlanner.js`: keep BOTH upstream `canTarget` (shield check for Advanced Block) + `equipmentRevision` cache key AND our `allowedByBuffMode` + `buffMode` cache key.
- `BotAI.js` (`trySpoil`): keep BOTH upstream `session.playerAutopilot` spoil support AND our `SPOIL_FIRST_MAX_ATTEMPTS` / `spoilFirst` mode.
- `RestingState.js`: `standby_town` hold/leave uses upstream `Posture` (`posture(session, bot, true/false)`), never legacy `sitDown`/`standUp`.

### C. Auxiliary Squads Hooks (Stage 4)
- `PopulationService.js`: background job `clan_squads` (30s), `clanSquads` facade, return ticket support for squad `bag_full` trips (up to 9 members).
- `ColdSimulationKernel.js` & `ColdSimulationWorker.js`: `partyStay` holds squad members (`outleveled`, `bridgeReason`, `soloSooner` suppressed; `duty = clanDuty || squad` routes `bag_full` to `trip`).
- `ClanPartyCapacity.js` / `ClanPartyService.js`: auxiliary squads are not elective/reclaimable capacity.
- `HotPartyLifecycle.js`: preserves `party.spotId` on hot activation (`withHeldSpot`).
- `BotRoute.js` / `SpotSearch.js` / `SpotEconomics.js`: squad `earn_adena` weighting.

### D. Autopilot Multi-Alt & Companion Hooks (Stage 4.5)
- **Hard isolation invariant:** autopilot alts NEVER write to `bot_life_state` and NEVER join cold `PopulationService`; `ClanBotControl` still rejects them with `target_not_bot`.
- `PlayerAutopilot/Runtime.js`: `runs` keyed by `characterId` (not `account`), multi-alt coexistence on one offline account, `onAuthenticated`/`enterGame` close ALL runs for that account, `parseGoal` supports `kind: 'companion'` (`lootPolicy: 'keep'` only), `overview()` includes `profile`, `archetypes`, and upstream fields (`clanLeader`, etc.).
- `PlayerAutopilot/Hunt.js`: `AutopilotCompanionBridge.tick(run)` runs at top of `tick(run)` so `companion` never runs solo `Hunt`/`Progression`/`Party.search`, while `progression` + `Join bot parties` still works cleanly (`enterGroup` calls `Party.leave(run)` if `hotBackgroundPartyId` was set).
- `PartyCompanionService.js` (`botSessions()` union), `BotManager.js` (`findSessionByName` / `findSessionById` fallback), `World.js` (`insertUser` multi-alt coexistence), `BotSession.js` (`dataSendToOthers` `user !== this`), `BotPersona.js` (`forget` cache invalidation).

### E. WorldObserver & UI Hooks
- `WorldObserverServer.js`: `GET /observer/api/clans/assignable-spots`, `POST /observer/api/clan/:id/bots/:botId/settings`, 2-line delegation to `ClanAuxiliarySquadRoutes`, `invalidateClanBotCaches`.
- `PlayerAutopilotRoutes.js`: `POST /observer/api/autopilot/profile` (loopback-only).
- `index.html` / `app.js` / `uiLanguage.js` / `styles.css`: bot controls, `clanAuxiliaries` mount + `isEditing()` polling guard, `spotName` display.
- `autopilot.html` / `autopilot.js` / `autopilot.css`: `Party companion` option (locks `lootPolicy = 'keep'`, hides `permissions` incl. `joinParty`/`recruitClan`, takes precedence over `maxLevel`), `otherActive` does NOT disable `Start`, `#profilePanel` mounted outside `<fieldset id="settings">` with `type="button"` save.

### F. Adaptations After the 0.3.3 Merge
- `AutopilotCompanionBridge.tick(run)`: a dead alt outside every group returns `{ handled: false }`, so the pilot's solo death path restarts it in town instead of parking it forever in `holdPosition`. A dead alt still inside a group (`partyCompanion` + `followPlayerSession`, clan command party, siege party) keeps its group handling — the 12 s solo restart would cancel the party resurrection and reset `session.plan`.
- `BotManager.findSessionById(id)` normalizes "not found" to `undefined` (upstream convention); the bridge keeps `null` in `sessionById`, so both vocabularies stay explicit.
- `WorldObserver/public/uiLanguage.js`: the fork `LABELS` groups (`botControl`, `squad`, `combatStance`, `buffMode`, `directive`) read through `observerText(...)` like upstream groups. Missing catalog keys fall back to the English source string, so `messages.js` needs no fork entries.
- Fork tests that boot `autopilot.js` in a `vm` sandbox must provide `observerText` and `WorldObserverI18n`: 0.3.3 made the page localize its own labels.

---

## 4. Mandatory Verification Suite After Any Merge

```powershell
$env:L2NODE_CONFIG_FILE='config/default.ini'

# Syntax check all changed JS files in merge commit
git diff --name-only HEAD^1 HEAD -- "*.js" | ForEach-Object { node --check $_ }

# Core fork + key upstream regression tests
node scripts/run-tests.js --only=test_clan_bot_class_plan.js,test_clan_bot_stage2_control.js,test_clan_bot_stage3_directives.js,test_world_observer_clan_bot_control.js,test_clan_auxiliary_squads.js,test_world_observer_clan_auxiliary_squads.js,test_player_autopilot_companions.js,test_world_observer_autopilot_companions.js,test_player_autopilot.js,test_party_buff_loadout.js,test_hot_bot_policy_overlay.js,test_world_observer_route_pins.js,test_world_observer_ui_language.js,test_world_observer_application_routes.js,test_castle_siege.js
```

> **Note on `SpotTable is stale` warning:** Expected whenever hunting/economy inputs differ from `main`. Do a single full table rebuild (`tables.md` → Rebuild) only after finishing major feature milestones.

---

## 5. Pending Fork Roadmap (Post-0.3.1)

- **Stage 5 (Castle Sieges Extension):** Allow `BotSiege` to attack player/bot-owned castles (remove `if (owner) return` gate + multi-clan assaults), add defender command mode to `PlayerSiege` (`.siege`), add schedule/start-now/require-player-online controls to World Observer `Castle Sieges`, and optionally adjust castle tiers/readiness thresholds for mid-game (40–52+) sieges.
- **Stage 6 (Politics & Economy):** Diplomacy/coalitions, `AfkTrade` territorial tax & market migration, smart bot tax rates, spot racketeering/resistance clans, `PoliticalEvents` bus.
- **Stage 7 (Generational Turnover):** Veteran retirement without Adena inflation, newcomer waves, autonomous clan turnover.