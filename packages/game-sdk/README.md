# @jumby/game-sdk

Engine-agnostic SDK for browser games embedded in the Jumby player shell. It does not depend on a game engine or rendering framework.

## npm

```sh
npm install @jumby/game-sdk
```

```ts
import { jumby } from "@jumby/game-sdk"; // Or import Jumby and use new Jumby().
jumby.on("game.pause", () => game.pause());
jumby.on("game.resume", () => game.resume());
jumby.on("game.error", ({ error }) => console.error(error.code, error.message));

const session = await jumby.initialize({ gameId: "game_123" });
// When the game has loaded and can be played:
jumby.ready();
// When the player starts:
jumby.report({ type: "game.start" });
```

The npm package supports both `import` and `require`. For a WebGL export or other project without a bundler, copy `dist/jumby-sdk.global.js` from the package alongside the game and use a classic script:

```html
<script src="./jumby-sdk.global.js"></script>
<script>
  const jumby = window.JumbySDK;
  const connected = jumby.initialize({ gameId: "game_123" });
  connected.catch((error) => console.error(error.code, error.message));

  // Invoke this from your engine's loading callback.
  async function onEngineReady() {
    await connected;
    jumby.ready();
  }
</script>
```

## Runtime API

- `initialize({ gameId, shellOrigin?, timeoutMs?, save? })` establishes a session. Top-level local games initialize without a shell (`mode === "standalone"`); an embedded game must complete the secure handshake (`mode === "shell"`). The default parent origin is `https://jumby.gg`; use an exact trusted origin (including port, with no trailing slash) for other deployments. The handshake and ordinary request timeout defaults to 5,000 ms.
- `gameId`, `session`, `capabilities`, and `hasCapability(name)` expose negotiated context after initialization. Player and locale fields are optional; no credentials are part of the session contract.
- Report lifecycle with `ready()`, `start()`, `pause()`, `resume()`, `over()`, `restart()`, and `error({ code, message })`, or with `report(event)`. After `ready` and `start`, pause/resume may alternate; `over` ends a run, and `restart` starts the next run. Invalid transitions and consecutive duplicate reports are rejected. An error report leaves the run state unchanged. Call `ready()` early to dismiss the shell splash immediately and render a custom in-game loader.
- Report loading phases independently of run state with `loadingStart()`, `loadingProgress(progress)` (finite number from `0` to `1`, repeatable while loading), and `loadingFinished()`. Load cycles may run before `ready()` (to drive the shell loading indicator), after `ready()` (alongside a custom loader), or between levels.
- `on(type, listener)` returns an unsubscribe function. Subscribe to `game.pause`, `game.resume`, and `game.audioMute` (event property `muted`) to apply shell overlay/audio controls in your engine. These controls are separate from game-reported lifecycle and aren't echoed; listeners also receive local lifecycle reports and errors. In the connected iframe the SDK prevents default Space, Arrow and wheel scrolling, but preserves editable-field key behavior and modifier zoom.
- `request(method, params)` sends a typed feature request only when the shell grants that method as a capability. For example, `await jumby.request("save.get", { key: "high_score" })` returns `{ found: false }` or `{ found: true, value }`. The shell owns feature availability, authorization, and execution.
- `use({ create(sdk) { ... } })` constructs an optional module against the same SDK instance; no optional module is required or automatically loaded.
- `dispose()` removes the bridge listener, rejects pending work, and clears session state. Use a new instance to reconnect after disposal. A failed handshake may be retried on the same instance.

## Optional features

| Module | Methods and unavailable behavior |
| --- | --- |
| `analytics` | `track(name, properties?)`, `levelStart(level)`, `levelComplete(level)`, `levelFail(level)`, `currencyChange(currency, delta)`, `itemUsed(itemId)`. No-op when unavailable. |
| `ads` | `isAvailable(kind?)`, `showCommercial({ onStart }?)`, `showRewarded({ placement, onStart }?)`. `onStart` runs only on shell acknowledgement; unavailable ads return `{ completed: false }`. |
| `player` | `login()` returns false when unavailable or cancelled, and reloads the game on successful sign-in. `getProfile()` returns only `{ playerId, displayName, avatarUrl }` or null. The shell must issue opaque per-game IDs. |
| `share` | `createUrl(params?)` and `getParam(name)` use the shell page, or the local page in standalone mode. If unavailable in an embed, they return null. |
| `leaderboards` | `submitScore(id, score, periodKey?)`, `getTopScores(id, { periodKey, limit }?)`, `getPlayerRank(id, periodKey?)`. Without a capability, these return false, an empty array, and null respectively. |
| `levels` | Headless progression, metrics, daily streaks, checkpoints and rewarded hints/skips. Uses the same storage and fallback as `save`. |
| `multiplayer` | `createRoom(options?)`, `joinRoom(codeOrRoomId)`, `quickMatch(options?)`, and `listRooms()`. When unavailable, the first three return null and `listRooms()` returns an empty array. |
| `playtest` | Optional Playtest bridge hooks (`active`, `register`, `onJumpToLevel`, `onUnlockAll`, `onResetProgress`, `onGrantCurrency`, `getState`, `reportState`). Strictly gated on the shell `"playtest"` capability so live gameplay is unaffected. |

### Multiplayer

```ts
const invite = await jumby.share.getParam("room");
const room = invite
  ? await jumby.multiplayer.joinRoom(invite)
  : await jumby.multiplayer.createRoom({ maxPlayers: 2, metadata: { mode: "duel" } });

if (room) {
  console.log(room.shareUrl); // Share this invite or give the other player room.code.
  room.onMessage((event, payload, fromPlayerId) => console.log(event, payload, fromPlayerId));
  room.onHostChange((hostId, amIHost) => console.log(hostId, amIHost));
  room.setPlayerState({ ready: true });
  if (room.isHost) room.setState({ phase: "waiting" });
}
```

Rooms are private by default, with four seats by default and at most 16. Pass `isPublic: true` to make a room discoverable while it still has space. `quickMatch({ maxPlayers?, metadata? })` joins an open public room or creates one; `mode` is shorthand for `metadata.mode`. `listRooms()` returns an array of open public rooms with their IDs, codes, occupancy, capacity, and metadata (an empty object when none was set).

Room properties include `id`, `code`, `shareUrl`, `selfId`, `isHost`, `players`, and `state`. Use `send(event, payload)` to broadcast to other players, `sendTo(playerId, event, payload)` to target one, and `setState(patch)` / `setPlayerState(patch)` for shallow JSON updates. `lock()` stops new players from joining. `onMessage`, `onStateChange`, `onPlayersChange`, `onHostChange`, and `onDisconnect` return unsubscribe functions. Allow for host changes when running authoritative gameplay.

In the shell, room entry resolves after the direct WebSocket's welcome. The SDK pings the connection and retries temporary disconnects with backoff using the same ticket for up to ten seconds. `onDisconnect(reason)` reports the start of an outage; actions during an outage throw rather than queue. After reconnect, the room refreshes its snapshots and notifies state and player subscribers. Server errors on an open room and terminal reconnect failures emit `game.error`. Call `room.leave()` or `jumby.dispose()` to stop reconnecting and release resources.

For local development, open two top-level browser tabs on the same localhost origin and initialize both with the same game ID. Create in one and join by code or invite in the other. The browser's `BroadcastChannel` provides local rooms and host handoff on leave or navigation, without a backend. It is a development mock, not a production transport.

### Saves and economy

`jumby.save.get(key)`, `set(key, value)`, `delete(key)`, and `getAll()` explicitly access JSON saves; the SDK never patches your existing storage. The cap is 1,000,000 gzip bytes per serialized value. If the shell doesn't offer the full save capability set or reports that saves are unavailable on the first operation, saves use game/player-scoped localStorage, falling back to in-memory storage if blocked or full. Once remote storage is active, an operation failure is reported instead of silently changing stores. Absent keys return undefined. Storage is not synced between browsers in local mode.

In TypeScript, use `await jumby.save.get<number>("best")` to read a save as `number | undefined`. The type argument describes the expected value; it does not validate the stored value at runtime. Without a type argument, the result is `JsonValue | undefined`.

Pass `save: { schemaVersion: 2, migrate(value, from, to) { ... } }` to initialization to migrate older entries when read. Migrations are persisted before returning, and should not call the save API recursively.

`jumby.economy` exposes `getState()`, `setState(state)`, `changeCurrency(currency, delta)`, and `purchaseItem({ itemId, currency, price, quantity? })`. It preserves extra JSON state alongside `currencies`, `items`, and `upgrades` in the reserved `_jumby_economy` key. Purchases return false on insufficient funds; a successful purchase writes the debit and item grant together and then emits analytics. Operations serialize within the same page; this helper is not an authoritative economy or a transaction across tabs/devices.

### Level progression

`jumby.levels` is available on the singleton and on every `new Jumby()`. The SDK manages progress, not maps, layouts, scoring, or screens. Integrate it as your game's entry and completion path: call `start(id)` before opening a level and advance only after `complete(id)` succeeds. The module rejects play and progression for locked IDs, but cannot prevent game code from bypassing the API; it is not an authoritative game server.

```ts
await jumby.initialize({ gameId: "my-game" });
jumby.levels.configure({
  levels: [{ id: "intro" }, { id: "canyon" }],
  metrics: { score: "higher", seconds: "lower" },
});

const id = await jumby.levels.current();
if (id !== undefined) {
  await jumby.levels.start(id);
  // Run the game-owned level, then report the outcome.
  await jumby.levels.complete(id, { score: 240, seconds: 22.5, perfectRun: true });
}
```

`configure(options?)` sets the mode, manifest, and optional per-metric directions. The manifest is a list of `{ id, chapter?, requires? }` with stable string IDs. `requires` adds a prerequisite in any manifest mode; every listed ID must be completed. Ensure the prerequisites and mode ordering allow every level to be reached.

| Mode | Unlock behavior |
| --- | --- |
| `sequential` (default) | In a manifest, the first level is eligible immediately and each later level waits for its immediate predecessor. Without a manifest, IDs are `"1"`, `"2"`, and so on, with no fixed end. |
| `chapter` | Set a `chapter` string on each level. Chapters follow their first appearance in the manifest; the next chapter becomes eligible when every level of the preceding chapter is completed. |
| `open` | All manifest levels are eligible immediately, subject to `requires`. |
| `manual` | Levels start locked. Call `unlock(id)` to grant access once prerequisites are met; it returns true only for a new grant. |
| `daily` | No manifest. `current()` returns today's UTC `YYYY-MM-DD` ID. Pass an earlier date to play the archive; future dates are rejected. `getStreak()` returns `{ currentStreak, bestStreak }`. Only first-time completions (including skips) on the live UTC day count; archive play does not repair a missed streak. |

- `current()` returns the first playable unfinished ID in progression order, or `undefined` if none is available (daily mode always returns today).
- `get(id)` returns `{ status, attempts, completedAt, metrics? }`. Status is `locked`, `unlocked`, or `completed`; `completedAt` is the first completion's UTC ISO timestamp or `null`. Completed levels can be replayed.
- `start(id)` increments attempts, `complete(id, metrics?)` records completion, and both return the updated record. `fail(id)` reports failure without changing attempts or unlocking the next level. Metrics with a direction keep the best finite number; other JSON metrics keep the latest supplied value. Unchanged metrics are kept.
- `saveCheckpoint(id, json)`, `getCheckpoint(id)`, and `clearCheckpoint(id)` manage an optional JSON checkpoint. Absent checkpoints return `undefined`; completion and skipping clear the checkpoint, while failures and restarts leave it intact.
- `unlockHint(id, { placement?, onStart? }?)` and `skip(id, { placement?, onStart? }?)` wrap `ads.showRewarded()`. If the ad doesn't complete, they return false without granting a reward. A successful hint returns true so the game can reveal its own hint; a successful skip marks the level completed for progression without recording a new attempt or metrics. A completed level cannot be skipped.

Records are stored by stable ID in the versioned, reserved `_jumby_levels` save value. Reordering, adding, or temporarily removing levels does not erase their records; access to incomplete levels follows the current manifest. Don't write to the key directly or transform it in a game save migration. Save operations serialize within a page but are not transactions across devices. The module automatically emits `level_start`, `level_complete`, `level_fail`, `level_unlock` (manual), `level_hint_unlocked`, and `level_skip` with `{ level, mode, attempts }`; unavailable analytics don't block play.

### Playtest bridge hooks

When a Playtest host shell grants `PLAYTEST_CAPABILITY` (`"playtest"`), `jumby.levels` and `jumby.economy` automatically report declared levels and current state to the host shell and handle host playtest commands (`jump-to-level`, `unlock-all`, `reset-progress`, `grant-currency`). In live gameplay or standalone mode (where `"playtest"` is not granted), `jumby.playtest.active` is `false`, nothing is sent to the host, and incoming playtest commands are ignored.

```ts
const off = jumby.playtest.register({
  onJumpToLevel: (levelId) => loadLevel(levelId),
  onUnlockAll: () => refreshLevelSelect(),
  onResetProgress: () => resetUi(),
  onGrantCurrency: ({ currency, balance }) => updateHud(currency, balance),
});
```
