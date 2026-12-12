# @jumby/game-sdk

Engine-agnostic SDK for browser games embedded in the Jumby player shell. It does not depend on a game engine or rendering framework.

## npm

```sh
npm install @jumby/game-sdk
```

```ts
import { Jumby } from "@jumby/game-sdk";

const jumby = new Jumby();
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
  const jumby = new window.JumbySDK.Jumby();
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

- `initialize({ gameId, shellOrigin?, timeoutMs? })` establishes a session or rejects. The default parent origin is `https://jumby.gg`; set `shellOrigin` to the exact trusted HTTP(S) origin for other deployments and local testing (including the port, with no trailing slash). The game must run inside the player shell; standalone launches reject with `RUNTIME_UNAVAILABLE`. The timeout defaults to 5,000 ms and applies to both the handshake and feature requests.
- `gameId`, `session`, `capabilities`, and `hasCapability(name)` expose negotiated context after initialization. Player and locale fields are optional; no credentials are part of the session contract.
- `ready()` reports `game.ready`. Use `report({ type: ... })` for `game.start`, `game.pause`, `game.resume`, `game.over`, and `game.restart`. Report errors with `report({ type: "game.error", error: { code, message } })`.
- `on(type, listener)` returns an unsubscribe function. Listeners receive local reports, shell pause/resume/error events, and initialization errors. Receiving a shell event does not echo it back.
- `request(method, params)` sends a typed feature request only when the shell grants that method as a capability. For example, `await jumby.request("save.get", { key: "high_score" })` returns `{ found: false }` or `{ found: true, value }`. The shell owns feature availability, authorization, and execution.
- `use({ create(sdk) { ... } })` constructs an optional module against the same SDK instance; no optional module is required or automatically loaded.
- `dispose()` removes the bridge listener, rejects pending work, and clears session state. Use a new instance to reconnect after disposal. A failed handshake may be retried on the same instance.
