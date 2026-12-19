# Jumby SDK

The browser SDK for games running in the Jumby player. It connects your game to the player shell for lifecycle events, saves, ads, and other platform features without tying you to a game engine.

- [`@jumby/game-sdk`](packages/game-sdk/README.md): initialization, lifecycle, and feature reference for game developers.
- [`@jumby/protocol`](packages/protocol/README.md): wire messages, types, and runtime validators for shell integrators. Games using the SDK don't need to handle these messages directly.

## Quickstart: HTML and JavaScript

Load the hosted classic script; it exposes `window.JumbySDK`. Save this as `index.html` and serve it over HTTP to try it. For a real game, replace `example-game` with the game ID assigned by Jumby and connect the lifecycle calls to your engine.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Jumby SDK example</title>
<button id="play" disabled>Play</button>
<p id="status" aria-live="polite">Loading…</p>
<script src="https://runtime.jumby.app/sdk/v1/jumby-sdk.global.js"></script>
<script type="module">
  const jumby = window.JumbySDK;
  const play = document.querySelector("#play");
  const status = document.querySelector("#status");

  try {
    await jumby.initialize({ gameId: "example-game", shellOrigin: "https://jumby.games" });
    jumby.ready();
    status.textContent = `Ready (${jumby.mode})`;
    play.disabled = false;
    play.addEventListener("click", () => {
      jumby.start();
      play.disabled = true;
      status.textContent = "Playing";
    }, { once: true });
  } catch (error) {
    status.textContent = `Couldn't start: ${error.message}`;
  }
</script>
</html>
```

Call `ready()` when you can dismiss the shell splash (either to show a playable game or your own loader), and `start()` when the player starts a run. In a real game, register `game.pause`, `game.resume`, and `game.audioMute` handlers to pause the engine or mute audio when the shell asks. See the [lifecycle reference](packages/game-sdk/README.md#lifecycle) for the rest of the run flow.

## TypeScript or a bundler

The packages are not currently published to the public npm registry. The hosted script above requires no SDK clone. For a Vite/TypeScript project, install the [Jumby CLI](https://docs.jumby.games/cli/) and use Node.js 24 with pnpm 9.15.0. Build the SDK from source and pass the checkout to the CLI:

```sh
git clone https://github.com/Jumby-Games/jumby-sdk.git
pnpm --dir jumby-sdk install --frozen-lockfile
pnpm --dir jumby-sdk build
jumby init my-game --template minimal --sdk-path "$PWD/jumby-sdk" --package-manager npm
```

The CLI sets up the local SDK and protocol dependencies for the template. In your game, use `import jumby from "@jumby/game-sdk"` in place of `window.JumbySDK`. If you need the standalone script from the same build, copy `packages/game-sdk/dist/jumby-sdk.global.js` next to your game and load it as a classic script.

## Standalone, Playtest, and live play

| Where you run the game | What to expect |
| --- | --- |
| Open the game directly in a browser tab | `jumby.mode` is `"standalone"`. Use this to develop without a shell. Saves are local; some features return fallback values. |
| Playtest via `jumby dev` or a hosted draft | `jumby.mode` is `"shell"`. Use the exact origin of the Playtest shell. Playtest can simulate feature responses and grants a capability for inspecting level/economy state and driving debug actions. |
| Live Jumby player | `jumby.mode` is `"shell"`. Pass `shellOrigin: "https://jumby.games"` explicitly. The shell grants capabilities for that session; don't assume every service is available. |

An iframe must complete the handshake; it does not silently fall back to standalone mode. For hands-on integration guides, see [Player integration](https://docs.jumby.games/player-integration/), [Game SDK reference](https://docs.jumby.games/game-sdk/), and the [plain HTML game recipe](https://docs.jumby.games/llms.txt).

## Development

Use Node.js 24 LTS and pnpm `9.15.0` (pinned in `package.json`). Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:dist
pnpm exec playwright install chromium
pnpm test:e2e
```

`pnpm test` runs the Vitest unit suites. `pnpm test:dist` checks the ESM, CommonJS, and classic-script outputs; `pnpm test:e2e` runs Chromium tests for the cross-origin iframe bridge, Playtest, and standalone multiplayer. Build before running the distribution or end-to-end suites. [CI](.github/workflows/ci.yml) runs the same checks and installs Chromium with `--with-deps` on Ubuntu.

[MIT licensed](LICENSE).
