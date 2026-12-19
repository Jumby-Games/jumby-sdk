# @jumby/protocol

Shared v1 protocol for the `postMessage` bridge between a Jumby game and its player shell. There are no runtime dependencies.

The package is not on the public npm registry. [Build the workspace from source](../../README.md#development); this package emits ESM, CommonJS, and TypeScript declarations in `packages/protocol/dist/`. The SDK's standalone browser bundle already includes the protocol.

Use `isGameToShellMessage(event.data)` in the shell and `isShellToGameMessage(event.data)` in the game. These are runtime guards that narrow unknown input to the corresponding discriminated message union; they do not verify browser origins or authorize requests.

## Wire messages

Every message has `channel: BRIDGE_CHANNEL` (`"jumby"`) and `protocolVersion: PROTOCOL_VERSION` (`1`). Use `isProtocolCompatible` to check the wire version and `isSdkCompatible` to check a game SDK's version. SDK release versions in the supported major (starting at `1.0.0`) are compatible; a breaking wire change requires a new protocol version.

| Direction | Type | Purpose |
| --- | --- | --- |
| Game → shell | `sdk.initialize` | Send a request ID, game ID, and installed SDK version. |
| Shell → game | `shell.initialize.result` | Echo the request ID and return the authorized session and capability names, or an error. |
| Game → shell | `sdk.lifecycle` | Report loading (`loadingStart`, `loadingProgress` in `0..1`, `loadingFinished`), ready, start, pause, resume, over, restart, or error for the session. |
| Shell → game | `shell.lifecycle` | Send pause, resume, error, or `game.audioMute` with a boolean `muted`. |
| Game → shell | `sdk.request` | Invoke a feature method with a request ID and session ID. |
| Shell → game | `shell.response` | Echo request ID, session ID, and method; return a typed result or error. |
| Shell → game | `shell.request.progress` | Echo the ad request ID, session ID, and method with `stage: "started"` when playback begins. |
| Game → shell | `sdk.playtest.state` | Report declared levels and economy snapshots when the shell grants `PLAYTEST_CAPABILITY` (`"playtest"`). |
| Shell → game | `shell.playtest` | Send a playtest command (`playtest.getState`, `playtest.jumpToLevel`, `playtest.unlockAll`, `playtest.resetProgress`, `playtest.grantCurrency`) with a `commandId`. |
| Game → shell | `sdk.playtest.result` | Acknowledge a playtest command with `{ ok: true, state? }` or `{ ok: false, error }`. |

### Correlating messages

- The shell echoes the initialization `requestId` in `shell.initialize.result`. On success it returns `{ ok: true, session, capabilities }`; the game checks that `session.gameId` matches what it requested. On rejection the shell returns `{ ok: false, error }`, where `error` is `{ code, message }`.
- After initialization, every bridge message carries the active `sessionId`. For a feature request, echo the exact `requestId`, `sessionId`, and `method` on both progress and final response. Progress is an optional ad-start notification; it does not complete the request. Only the final `{ ok: true, result }` or `{ ok: false, error }` does.
- Playtest is separate from feature requests. After granting `"playtest"`, send commands with a `commandId` and a typed `command` object. The result echoes `commandId`, `sessionId`, and the command's **type string** in `command`. An unsolicited `sdk.playtest.state` snapshot has no command ID.

### Playtest command payloads

| `command.type` | Additional fields |
| --- | --- |
| `playtest.getState` | None. Reads the snapshot, whose `levels` and `economy` sections are optional. |
| `playtest.jumpToLevel` | `levelId: string`. Requires a game callback. |
| `playtest.unlockAll` | None. Enables the SDK's Playtest unlock override. |
| `playtest.resetProgress` | `scope?: "all" \| "levels" \| "economy"`. Defaults to `"all"`. |
| `playtest.grantCurrency` | `currency: string` and `amount: number` (a positive safe integer). |

Limit this capability to Playtest shells. Use `isPlaytestCommand` and `isPlaytestState` when validating the command or snapshot by itself.

## Bridge operations

`BridgeOperations` maps each method to its request `params` and successful response `result`. The method name is the capability name. Errors use a failed response rather than an alternate success type.

| Method | Params | Result |
| --- | --- | --- |
| `analytics.track` | `{ name, properties?: Record<string, JsonValue> }` | `null` |
| `ads.showCommercial` | `null` | `{ completed: boolean }` |
| `ads.showRewarded` | `null` or `{ placement?: string }` | `{ completed: boolean }` |
| `save.get` | `{ key }` | `{ found: false }` or `{ found: true, value: JsonValue, schemaVersion? }` |
| `save.set` | `{ key, value: JsonValue, schemaVersion? }` | `null` |
| `save.delete` | `{ key }` | `null` |
| `save.getAll` | `null` | `Record<string, SaveEntry>` |
| `player.login` | `null` | `{ signedIn: boolean }` |
| `player.getProfile` | `null` | `PlayerProfile` or `null` |
| `share.createUrl` | `{ params: Record<string, string> }` | `{ url: string }` |
| `share.getParam` | `{ name }` | `{ value: string \| null }` |
| `leaderboards.submitScore` | `{ leaderboardId, periodKey?, score: number }` | `null` |
| `leaderboards.getTopScores` | `{ leaderboardId, periodKey?, limit?: number }` | `LeaderboardEntry[]` |
| `leaderboards.getPlayerRank` | `{ leaderboardId, periodKey? }` | `LeaderboardEntry` or `null` |
| `multiplayer.createRoom` | `{ maxPlayers?, isPublic?, metadata? }` | `MultiplayerRoomTicket` |
| `multiplayer.joinRoom` | `{ codeOrRoomId }` | `MultiplayerRoomTicket` |
| `multiplayer.quickMatch` | `{ maxPlayers?, metadata? }` | `MultiplayerRoomTicket` |
| `multiplayer.listRooms` | `null` | `{ rooms: MultiplayerRoomListing[] }` |

Identifiers, keys, names, and period keys in the table are strings. `isJsonValue` accepts finite JSON data (no cycles, sparse arrays, or more than 64 nested containers). `SaveEntry` is `{ value: JsonValue, schemaVersion: number }`. Save schema versions are positive integers; the SDK treats a missing version on a found `save.get` result as `1`. `LeaderboardEntry` is `{ rank: number, score: number, player: PlayerProfile }`; `PlayerProfile` contains `playerId`, `displayName`, and a nullable `avatarUrl`.

Return an opaque per-game identifier via `PlayerProfile.playerId`, not a global user identifier. After successful login, the SDK reloads the game and will handshake again. Return `UNAVAILABLE` or `NOT_IMPLEMENTED` for optional operations the shell cannot service, and use distinct errors for rejected or invalid requests.

## Multiplayer bridge and WebSocket

Create, join, and quick match return a `MultiplayerRoomTicket`: `{ roomId, code, wsUrl, token, shareUrl, playerId }`. Room metadata is a `Record<string, JsonValue>`. Room listings include `id`, `code`, `playerCount`, `maxPlayers`, and `metadata`.

The SDK connects directly to the ticket's `wsUrl` with `token` as a query parameter. `MultiplayerClientFrame` and `MultiplayerServerFrame` describe the direct JSON frames; `isMultiplayerClientFrame` and `isMultiplayerServerFrame` validate them at runtime. These frames do not use a bridge envelope. The service authorizes each ticket and enforces game isolation, presence, and room limits.

| Direction | Frame types |
| --- | --- |
| Game → service | `send` (optionally targeted), `set_state`, `set_player_state`, `lock`, `ping` |
| Service → game | `welcome` (initial room snapshot), `message`, `state_changed`, `players_changed`, `host_changed`, `error`, `pong` |

## Shell integration

1. Configure the exact trusted **game** origin and bind the embed to the expected iframe window and game ID. Reject a message unless `event.origin` matches the configured origin and `event.source === iframe.contentWindow` before validating its data. Send with the exact origin, never `"*"`. The game SDK independently checks the parent **shell** origin and sender.
2. On a validated `sdk.initialize`, check the game ID against the embed and call `isSdkCompatible(message.sdkVersion)`. If incompatible, return `ok: false` with an error (for example, `SDK_INCOMPATIBLE`) on the supported wire version. On success, issue a session scoped to the iframe and game; return only approved player fields and feature capabilities.
3. Check that each later message belongs to that iframe's active game session. For feature requests, enforce the granted capability, server-side authorization, and applicable rate/data limits before executing the operation. Treat game messages as untrusted even after initialization.

This bridge requires a verifiable, non-opaque iframe origin. Keep untrusted game code on a separate origin from the shell and its credentials, and do not relax origin or sandbox checks to make a deployment work.

See [Iframe bridge](https://docs.jumby.games/iframe-bridge/) for platform integration notes and the [SDK reference](../game-sdk/README.md) for the public game-facing API.
