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
| Game → shell | `sdk.lifecycle` | Report ready, start, pause, resume, over, restart, or error for the session. |
| Shell → game | `shell.lifecycle` | Send pause, resume, or error for the session. |
| Game → shell | `sdk.request` | Invoke a feature method with a request ID and session ID. |
| Shell → game | `shell.response` | Echo request ID, session ID, and method; return a typed result or error. |

`BridgeOperations` defines the parameter and result contracts for `analytics.track`, `ads.showRewarded`, `save.get`, and `save.set`. Share these definitions with the shell; they do not implement any backend service. Analytics properties and save values use finite JSON data (no cycles, sparse arrays, or more than 64 nested containers).

## Shell integration

1. Configure the exact trusted **game** origin and bind the embed to the expected iframe window and game ID. Reject a message unless `event.origin` matches the configured origin and `event.source === iframe.contentWindow` before validating its data. Send with the exact origin, never `"*"`. The game SDK independently checks the parent **shell** origin and sender.
2. On a validated `sdk.initialize`, check the game ID against the embed and call `isSdkCompatible(message.sdkVersion)`. If incompatible, return `ok: false` with an error (for example, `SDK_INCOMPATIBLE`) on the supported wire version. On success, issue a session scoped to the iframe and game; return only approved player fields and feature capabilities.
3. Check that each later message belongs to that iframe's active game session. For feature requests, enforce the granted capability, server-side authorization, and applicable rate/data limits before executing the operation. Treat game messages as untrusted even after initialization.

This bridge requires a verifiable, non-opaque iframe origin. Keep untrusted game code on a separate origin from the shell and its credentials, and do not relax origin or sandbox checks to make a deployment work.
