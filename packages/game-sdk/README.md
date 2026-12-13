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

### Saves and economy

`jumby.save.get(key)`, `set(key, value)`, `delete(key)`, and `getAll()` explicitly access JSON saves; the SDK never patches your existing storage. The cap is 1,000,000 gzip bytes per serialized value. If the shell doesn't offer the full save capability set or reports that saves are unavailable on the first operation, saves use game/player-scoped localStorage, falling back to in-memory storage if blocked or full. Once remote storage is active, an operation failure is reported instead of silently changing stores. Absent keys return undefined. Storage is not synced between browsers in local mode.

Pass `save: { schemaVersion: 2, migrate(value, from, to) { ... } }` to initialization to migrate older entries when read. Migrations are persisted before returning, and should not call the save API recursively.

`jumby.economy` exposes `getState()`, `setState(state)`, `changeCurrency(currency, delta)`, and `purchaseItem({ itemId, currency, price, quantity? })`. It preserves extra JSON state alongside `currencies`, `items`, and `upgrades` in the reserved `_jumby_economy` key. Purchases return false on insufficient funds; a successful purchase writes the debit and item grant together and then emits analytics. Operations serialize within the same page; this helper is not an authoritative economy or a transaction across tabs/devices.
