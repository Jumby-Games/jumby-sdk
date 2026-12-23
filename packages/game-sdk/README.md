# @jumby/game-sdk

Engine-agnostic SDK for browser games embedded in the Jumby player shell. It does not depend on a game engine or rendering framework.

## Load the SDK

- **Plain HTML/JavaScript or WebGL export:** load the [hosted classic script](https://runtime.jumby.app/sdk/v1/jumby-sdk.global.js), or copy `dist/jumby-sdk.global.js` from a source build into your game. The script exposes the singleton as `window.JumbySDK` and the constructor as `window.JumbySDK.Jumby`. See the [runnable HTML quickstart](../../README.md#quickstart-html-and-javascript).
- **TypeScript or a bundler:** [build the SDK from source and scaffold with the CLI](../../README.md#typescript-or-a-bundler). The package isn't on the public npm registry. The built package supports ESM (`import jumby from "@jumby/game-sdk"`) and CommonJS (`const { jumby } = require("@jumby/game-sdk")`).

## Initialize

```ts
import jumby from "@jumby/game-sdk";

jumby.on("game.error", ({ error }) => console.error(error.code, error.message));

const session = await jumby.initialize({
  gameId: "your-assigned-game-id",
  shellOrigin: "https://jumby.games",
});
```

The default and named `jumby` exports are the same singleton. Import `Jumby` and call `new Jumby()` for a separate instance.

| API | Behavior |
| --- | --- |
| `initialize({ gameId, shellOrigin?, timeoutMs?, save?, strict?, diagnostics?, onDiagnostic? })` | Returns `Promise<SessionContext>`. Supply a nonblank `gameId`; use your assigned ID in Jumby. The default shell origin is `https://jumby.games`. Pass the actual trusted shell origin for Playtest or other embeds. It must be an HTTP(S) origin with any nondefault port and no path or trailing slash. `timeoutMs` defaults to 5,000 ms for the handshake and ordinary requests. `save` configures [save migrations](#saves-and-economy). |
| `mode`, `gameId`, `session` | `mode` is `"standalone"` in a top-level tab or `"shell"` after the iframe handshake. All three properties are `undefined` before initialization. A session has a `gameId` and `sessionId` and may include `locale`, `player`, and `profile`. No credentials are exposed. |
| `capabilities`, `hasCapability(name)` | Read-only granted capability names, empty before initialization and in standalone mode. Feature capabilities use wire method names such as `ads.showRewarded`. |
| `use({ create(sdk) { … } })` | Invokes your module factory with the current `Jumby` instance and returns what it creates. The built-in modules below are already present. |
| `dispose()` | Disconnects the bridge, clears the session, closes multiplayer rooms, and rejects pending bridge work. A disposed instance cannot reconnect; use `new Jumby()`. A failed handshake can be retried on the same instance. |

An iframe must handshake with its actual parent; a wrong origin or a parent that doesn't respond will not fall back to standalone mode.

## Lifecycle

- Report lifecycle with `ready()`, `start()`, `pause()`, `resume()`, `over()`, `restart()`, and `error({ code, message })`, or with `report(event)`. After `ready` and `start`, pause/resume may alternate; `over` ends a run, and `restart` starts the next run. Invalid transitions and consecutive duplicate reports are rejected. An error report leaves the run state unchanged. Call `ready()` early to dismiss the shell splash immediately and render a custom in-game loader.
- Report loading phases independently of run state with `loadingStart()`, `loadingProgress(progress)` (finite number from `0` to `1`, repeatable while loading), and `loadingFinished()`. Load cycles may run before `ready()` (to drive the shell loading indicator), after `ready()` (alongside a custom loader), or between levels.
- `on(type, listener)` returns an unsubscribe function. Subscribe to `game.pause`, `game.resume`, and `game.audioMute` (event property `muted`) to apply shell overlay/audio controls in your engine. These controls are separate from game-reported lifecycle and aren't echoed; listeners also receive local lifecycle reports and errors. In the connected iframe the SDK prevents default Space and Arrow scrolling, and prevents wheel scrolling unless an inner element under the pointer can still scroll in that direction. Editable-field key behavior and modifier zoom stay available.

```ts
const off = [
  jumby.on("game.pause", () => engine.pause()),
  jumby.on("game.resume", () => engine.resume()),
  jumby.on("game.audioMute", ({ muted }) => engine.setMuted(muted)),
];
// When tearing down this engine integration:
off.forEach((unsubscribe) => unsubscribe());
```

Call `ready()` once, before `start()`. After `over()`, report a new run with `restart()`, not another `ready()` or `start()`. Apply incoming controls to the engine; don't report them back with `jumby.pause()` or `jumby.resume()`. Shell controls do not advance the SDK's outgoing run state.

Lifecycle reports such as `over()` are synchronous notifications, not persistence acknowledgments. The SDK does not pause the iframe or stop processing save replies when you call `over()`. Render end-of-run feedback independently of persistence and handle failures from the separate level and save calls.

## Requests and errors

Prefer the feature modules below for built-in fallbacks. `request(method, params, options?)` calls a typed [wire operation](../protocol/README.md#bridge-operations) directly and rejects with `UNSUPPORTED_CAPABILITY` when the method was not granted. `options.timeoutMs` can extend the session's request timeout; `options.onStart` is used only for ad progress acknowledgments.

The SDK throws or rejects with `JumbyError` (typed `code` and `message`) for bridge and SDK validation failures. Use `isJumbyError(error, code?)` or `JumbyError.is(error, code?)` to narrow a caught value. Catch rejected promises even when listening for `game.error`: that event covers initialization failures, shell error notifications, reported game errors, and certain callback or multiplayer failures, not every rejected operation.

| Code | What to check |
| --- | --- |
| `INVALID_ORIGIN`, `INVALID_GAME_ID`, `INVALID_TIMEOUT` | Check initialization or request options. |
| `TIMEOUT`, `GAME_MISMATCH` | Check the actual iframe parent origin, the configured game ID, and whether the shell answered the handshake or request. |
| `NOT_INITIALIZED`, `ALREADY_INITIALIZED`, `DISPOSED` | Await initialization before reporting events; initialize only once per connected instance. |
| `INVALID_LIFECYCLE`, `INVALID_MESSAGE` | Check event order and validate the payload. |

## Optional features

The defaults below are fail-open for unavailable capabilities. To surface those failures during local development or Playtest, initialize with `strict: true`; optional shell calls reject instead of returning a fallback, and an unavailable cloud save request does not switch to local storage. An unadvertised cloud save store still uses local storage. Read `jumby.strict` for the current setting.

To keep optional fallbacks but see when they happen, pass `onDiagnostic` to receive `{ method, code, message, mode }`, or use `diagnostics: true` to log them with `console.warn` when no callback is provided.

| Module | Methods and unavailable behavior |
| --- | --- |
| `analytics` | `track(name, properties?)`, `levelStart(level, properties?)`, `levelComplete(level, properties?)`, `levelFail(level, properties?)`, `currencyChange(currency, delta, properties?)`, `itemUsed(itemId, properties?)`. All return `Promise<void>`; no-op when unavailable. |
| `ads` | `isAvailable(kind?)`, `showCommercial({ onStart }?)`, `showRewarded({ placement, onStart }?)`. `onStart` runs only on shell acknowledgement; unavailable ads return `{ completed: false }`. |
| `player` | `login()` returns false when unavailable or cancelled, and reloads the game on successful sign-in. `getProfile()` returns only `{ playerId, displayName, avatarUrl }` or null. The shell must issue opaque per-game IDs. |
| `share` | `createUrl(params?)` and `getParam(name)` use the shell page, or the local page in standalone mode. If unavailable in an embed, they return null. |
| `leaderboards` | `submitScore(id, score, periodKey?)`, `getTopScores(id, { periodKey, limit }?)`, `getPlayerRank(id, periodKey?)`. Without a capability, these return false, an empty array, and null respectively. |
| `save` | `get<T>(key)`, `set(key, value)`, `delete(key)`, `getAll()`. [Versioned JSON persistence](#saves-and-economy), with local storage fallback when cloud saves are unavailable. |
| `economy` | `getState()`, `setState(state)`, `changeCurrency(currency, delta)`, `purchaseItem(options)`. [Save-backed balances and inventory](#saves-and-economy). |
| `levels` | Headless progression, metrics, daily streaks, checkpoints and rewarded hints/skips. Uses the same storage and fallback as `save`. |
| `multiplayer` | `createRoom(options?)`, `joinRoom(codeOrRoomId)`, `quickMatch(options?)`, and `listRooms()`. When unavailable, the first three return null and `listRooms()` returns an empty array. |
| `playtest` | [Playtest bridge hooks](#playtest-bridge-hooks). Host commands and outgoing snapshots require the `"playtest"` capability. |

Optional shell calls generally fall back when a capability is missing or the bridge returns `TIMEOUT`, `SEND_FAILED`, `UNAVAILABLE`, `UNSUPPORTED_CAPABILITY`, or `NOT_IMPLEMENTED`. Other errors can still reject. Saves have a [separate store selection rule](#saves-and-economy).

### Analytics and ads

Analytics properties are JSON key/value pairs. The convenience calls track `level_start`, `level_complete`, `level_fail`, `currency_change`, and `item_used`, respectively, and add the relevant level, currency/delta, or item ID.

For ads, `isAvailable("commercial")` or `isAvailable("rewarded")` checks the capability; calling it without an argument checks either. Availability does not guarantee playback. Each ad request allows at least 120 seconds; `onStart` fires only if the shell reports that playback started. Resume gameplay on completion or failure, and grant a reward only when `completed` is true:

```ts
let pausedForAd = false;
try {
  const { completed } = await jumby.ads.showRewarded({
    placement: "continue",
    onStart() {
      engine.pause();
      pausedForAd = true;
    },
  });
  if (completed) grantContinue();
} finally {
  if (pausedForAd) engine.resume();
}
```

### Player, sharing, and leaderboards

- `player.login()` returns `Promise<boolean>`. It returns true without reloading when the session already has a profile; a successful shell sign-in reloads the game so it can handshake again. `player.getProfile()` returns `Promise<PlayerProfile | null>` and uses the session profile if the request is unavailable. Treat player IDs as opaque.
- `share.createUrl(params?)` takes a string-to-string map; `share.getParam(name)` reads a single parameter. Both return `Promise<string | null>`. In standalone mode, the SDK uses the current page URL; in an embed, use these helpers instead of the iframe's own URL.
- `leaderboards.submitScore()` returns `Promise<boolean>`; the query methods return `Promise<LeaderboardEntry[]>` and `Promise<LeaderboardEntry | null>`, respectively. Each entry has `rank`, `score`, and a public `player` profile. Pass the board's period key where applicable. Your game renders the leaderboard UI.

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

Rooms are private by default, with four seats by default and at most 16. Pass `isPublic: true` to make a room discoverable while it still has space. `quickMatch({ maxPlayers?, metadata?, mode? })` joins an open public room or creates one; `mode` is shorthand for `metadata.mode`, which takes precedence if both are set. `createRoom`, `joinRoom`, and `quickMatch` return `Promise<MultiplayerRoom | null>`. `listRooms()` returns `Promise<MultiplayerRoomListing[]>`: open public rooms with their IDs, codes, occupancy, capacity, and metadata (an empty object when none was set).

Room properties include `id`, `code`, `shareUrl`, `selfId`, `isHost`, `players`, and `state`. Use `send(event, payload)` to broadcast to other players, `sendTo(playerId, event, payload)` to target one, and `setState(patch)` / `setPlayerState(patch)` for shallow JSON updates. `lock()` stops new players from joining. Allow for host changes when running host-controlled gameplay.

| Subscription | Listener arguments |
| --- | --- |
| `onMessage(listener)` | `event, payload, fromPlayerId` |
| `onStateChange(listener)` | `state, patch` |
| `onPlayersChange(listener)` | `players` |
| `onHostChange(listener)` | `newHostId, amIHost` |
| `onDisconnect(listener)` | `reason` |

Every room subscription returns an unsubscribe function.

In the shell, room entry resolves after the direct WebSocket's welcome. The SDK pings the connection and retries temporary disconnects with backoff for up to ten seconds, refreshing the room ticket before reconnecting. `onDisconnect(reason)` reports the start of an outage; actions during an outage throw rather than queue. After reconnect, the room refreshes its snapshots and notifies state and player subscribers. Server errors on an open room and terminal reconnect failures emit `game.error`. Call `room.leave()` or `jumby.dispose()` to stop reconnecting and release resources.

For local development, open two top-level browser tabs on the same localhost origin and initialize both with the same game ID. Create in one and join by code or invite in the other. The browser's `BroadcastChannel` provides local rooms and host handoff on leave or navigation, without a backend. It is a development mock, not a production transport.

### Saves and economy

`jumby.save` explicitly accesses JSON saves; the SDK never patches your existing storage. The cap is 1,000,000 gzip bytes per serialized value.

| Method | Return value |
| --- | --- |
| `get<T = JsonValue>(key)` | `Promise<T \| undefined>`; missing keys return `undefined`. |
| `set(key, value)` | `Promise<void>`; writes a JSON value with the configured schema version. |
| `delete(key)` | `Promise<void>`; removes the entry. |
| `getAll()` | `Promise<Record<string, JsonValue>>`; reads all saved values. |

The SDK uses shell saves only if all four save capabilities are granted. If one is missing or a request returns `UNAVAILABLE`, `NOT_IMPLEMENTED`, or `UNSUPPORTED_CAPABILITY` before any remote save operation succeeds, saves use game/player-scoped `localStorage`, falling back to memory if blocked or full. A timeout does not switch stores. Once remote storage is active, failures are reported instead of silently changing stores. Local saves don't sync between browsers.

Every queued save operation, including persistence for level progression, has a 10-second deadline that includes queue wait and execution. On expiry it rejects with `JumbyError` code `TIMEOUT`. An expired queued operation won't start, but a shell write that was already sent may still commit even if the SDK doesn't get its acknowledgment in time.

In TypeScript, use `await jumby.save.get<number>("best")` to read a save as `number | undefined`. The type argument describes the expected value; it does not validate the stored value at runtime. Without a type argument, the result is `JsonValue | undefined`.

Pass `save: { schemaVersion: 2, migrate(value, from, to) { ... } }` to initialization to migrate older entries when read, including via `getAll()`. The default schema version is `1`. The migration may return a value or a promise; the SDK persists the migrated value before returning. Don't call the save API recursively or transform reserved SDK keys in a game migration.

`jumby.economy` exposes `getState()`, `setState(state)`, `changeCurrency(currency, delta)`, and `purchaseItem({ itemId, currency, price, quantity? })`. It preserves extra JSON state alongside `currencies`, `items`, and `upgrades` in the reserved `_jumby_economy` key. Purchases return false on insufficient funds; a successful purchase writes the debit and item grant together and then emits analytics. Operations serialize within the same page; this helper is not an authoritative economy or a transaction across tabs/devices.

`getState()` resolves to an `EconomyState` (empty counts if not yet saved); `setState(state)` replaces it and resolves to `void`. Counts, prices, and balances are nonnegative safe integers. `changeCurrency()` resolves to the new balance and rejects if the change would produce an invalid balance. `purchaseItem()` resolves to a boolean and defaults `quantity` to `1`. Economy state uses the same store and fallback as saves.

### Level progression

`jumby.levels` is available on the singleton and on every `new Jumby()`. The SDK manages progress, not maps, layouts, scoring, or screens. Integrate it as your game's entry and completion path: call `start(id)` before opening a level and advance only after `complete(id)` succeeds. The module rejects play and progression for locked IDs, but cannot prevent game code from bypassing the API; it is not an authoritative game server.

```ts
await jumby.initialize({ gameId: "your-assigned-game-id", shellOrigin: "https://jumby.games" });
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

`configure(options?)` sets the mode, manifest, and optional per-metric directions. The manifest is a list of `{ id, name?, chapter?, requires? }` with stable string IDs. Use `name` to label levels in Playtest. `requires` adds prerequisites in any manifest mode; every listed ID must be completed. Ensure the prerequisites and mode ordering allow every level to be reached.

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
- `saveCheckpoint(id, json)`, `getCheckpoint(id)`, and `clearCheckpoint(id)` manage an optional JSON checkpoint. Rapid queued saves for the same level are combined into one write of the latest value. Completing, skipping, or clearing that level drops its queued checkpoint save; those calls to `saveCheckpoint` resolve without writing. Successful completion or skipping also clears any saved checkpoint. Absent checkpoints return `undefined`; failures and restarts leave existing checkpoints intact.
- `unlockHint(id, { placement?, onStart? }?)` and `skip(id, { placement?, onStart? }?)` wrap `ads.showRewarded()`. If the ad doesn't complete, they return false without granting a reward. A successful hint returns true so the game can reveal its own hint; a successful skip marks the level completed for progression without recording a new attempt or metrics. A completed level cannot be skipped.

Records are stored by stable ID in the versioned, reserved `_jumby_levels` save value. Reordering, adding, or temporarily removing levels does not erase their records; access to incomplete levels follows the current manifest. Don't write to the key directly or transform it in a game save migration. Save operations serialize within a page but are not transactions across devices. The module automatically emits `level_start`, `level_complete`, `level_fail`, `level_unlock` (manual), `level_hint_unlocked`, and `level_skip` with `{ level, mode, attempts }`; unavailable analytics don't block play.

## Playtest bridge hooks

Use `jumby dev` or a hosted draft to test with a shell. When it grants `PLAYTEST_CAPABILITY` (`"playtest"`), the SDK reports level and economy snapshots and handles host commands. Without that capability (including in standalone mode), `active` is false, no snapshots are sent, and host commands are ignored.

| API | Behavior |
| --- | --- |
| `active` | Whether the shell granted the Playtest capability. |
| `register(handlers)` | Registers any of the callbacks below and returns one function to unsubscribe them all. |
| `onJumpToLevel(handler)` | Receives `levelId`. Register this handler to let the shell jump to a game-owned level. |
| `onUnlockAll(handler)` | Called after the SDK enables its Playtest unlock override. Refresh your level UI here. |
| `onResetProgress(handler)` | Receives `"all"`, `"levels"`, or `"economy"` after the requested saves are cleared. `"all"` clears game saves as well as SDK progression. |
| `onGrantCurrency(handler)` | Receives `{ currency, amount, balance }` after the SDK updates the balance. |
| `getState()` | Returns `Promise<PlaytestState>`, a local snapshot with optional levels and economy sections. Requires initialization but not the capability. |
| `reportState()` | Returns `Promise<void>`. Sends a snapshot only in an active Playtest session; SDK level/economy updates normally trigger reports automatically. |

Individual callback registrations return unsubscribe functions. Handlers can be async.

```ts
const off = jumby.playtest.register({
  onJumpToLevel: (levelId) => loadLevel(levelId),
  onUnlockAll: () => refreshLevelSelect(),
  onResetProgress: () => resetUi(),
  onGrantCurrency: ({ currency, balance }) => updateHud(currency, balance),
});
```

For more examples, see [Player integration](https://docs.jumby.games/player-integration/) and the [Game SDK reference](https://docs.jumby.games/game-sdk/).
