# @jumby/protocol

Shared v1 protocol for the `postMessage` bridge between a Jumby game and its player shell. There are no runtime dependencies.

```sh
npm install @jumby/protocol
```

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

`BridgeOperations` defines parameter and result contracts for analytics, both ad requests, all four save operations, player login/profile, share URLs/parameters, and leaderboard submission/query. Each granted capability is named after the allowed method. Analytics properties and save values use finite JSON data (no cycles, sparse arrays, or more than 64 nested containers). `save.set` and found `save.get` results can carry a positive `schemaVersion` (defaults to 1); `save.getAll` returns keyed `SaveEntry` records with explicit versions.

Return an opaque per-game identifier via `PlayerProfile.playerId`, not a global user identifier. After successful login, the SDK reloads the game and will handshake again. Return `UNAVAILABLE` or `NOT_IMPLEMENTED` for optional operations the shell cannot service, and use distinct errors for rejected or invalid requests.

### Multiplayer bridge and WebSocket

Grant `multiplayer.createRoom`, `multiplayer.joinRoom`, `multiplayer.quickMatch`, and `multiplayer.listRooms` as separate capabilities. Create accepts `{ maxPlayers?, isPublic?, metadata? }`, join accepts `{ codeOrRoomId }`, and quick match accepts `{ maxPlayers?, metadata? }`. Each returns a `MultiplayerRoomTicket`: `{ roomId, code, wsUrl, token, shareUrl, playerId }`. List takes `null` and returns `{ rooms: MultiplayerRoomListing[] }`.

The SDK connects directly to the ticket's `wsUrl` with `token` as a query parameter. `MultiplayerClientFrame` and `MultiplayerServerFrame` describe the direct JSON frames; `isMultiplayerClientFrame` and `isMultiplayerServerFrame` validate them at runtime. These frames do not use a bridge envelope. The service authorizes each ticket and enforces game isolation, presence, and room limits.

## Shell integration

1. Configure the exact trusted **game** origin and bind the embed to the expected iframe window and game ID. Reject a message unless `event.origin` matches the configured origin and `event.source === iframe.contentWindow` before validating its data. Send with the exact origin, never `"*"`. The game SDK independently checks the parent **shell** origin and sender.
2. On a validated `sdk.initialize`, check the game ID against the embed and call `isSdkCompatible(message.sdkVersion)`. If incompatible, return `ok: false` with an error (for example, `SDK_INCOMPATIBLE`) on the supported wire version. On success, issue a session scoped to the iframe and game; return only approved player fields and feature capabilities.
3. Check that each later message belongs to that iframe's active game session. For feature requests, enforce the granted capability, server-side authorization, and applicable rate/data limits before executing the operation. Treat game messages as untrusted even after initialization.

This bridge requires a verifiable, non-opaque iframe origin. Keep untrusted game code on a separate origin from the shell and its credentials, and do not relax origin or sandbox checks to make a deployment work.
