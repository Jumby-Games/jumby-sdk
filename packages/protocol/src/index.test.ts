import { describe, expect, it } from "vitest";
import {
  BRIDGE_CHANNEL,
  PLAYTEST_CAPABILITY,
  PROTOCOL_VERSION,
  isGameToShellMessage,
  isMultiplayerClientFrame,
  isMultiplayerServerFrame,
  isPlaytestCommand,
  isPlaytestState,
  isProtocolCompatible,
  isSdkCompatible,
  isShellToGameMessage,
} from "./index";

const envelope = { channel: BRIDGE_CHANNEL, protocolVersion: PROTOCOL_VERSION };
const initialize = { ...envelope, type: "sdk.initialize", requestId: "init", gameId: "g", sdkVersion: "1.0.0" };
const session = { gameId: "g", sessionId: "s", player: { id: "p" } };
const initialized = { ...envelope, type: "shell.initialize.result", requestId: "init", ok: true, session, capabilities: ["save.get"] };

describe("multiplayer protocol", () => {
  it("validates room requests and the corresponding bridge results", () => {
    const request = { ...envelope, type: "sdk.request", requestId: "r", sessionId: "s" };
    const response = { ...request, type: "shell.response", ok: true };
    const ticket = {
      roomId: "room-id", code: "K7M4XP", wsUrl: "wss://multiplayer.example/room?version=1",
      token: "ticket", shareUrl: "https://jumby.gg/play/game?room=K7M4XP", playerId: "p",
    };
    const params = { maxPlayers: 16, metadata: { mode: "duel" } };
    for (const [method, entry] of [
      ["multiplayer.createRoom", { ...params, isPublic: true }],
      ["multiplayer.joinRoom", { codeOrRoomId: ticket.code }],
      ["multiplayer.quickMatch", params],
    ]) {
      expect(isGameToShellMessage({ ...request, method, params: entry })).toBe(true);
      expect(isShellToGameMessage({ ...response, method, result: ticket })).toBe(true);
      for (const invalid of [
        { wsUrl: "https://multiplayer.example" }, { wsUrl: "wss://user:pass@multiplayer.example" },
        { wsUrl: "wss://multiplayer.example#fragment" }, { token: "" }, { shareUrl: "javascript:void(0)" }, { playerId: 1 },
      ]) expect(isShellToGameMessage({ ...response, method, result: { ...ticket, ...invalid } })).toBe(false);
    }
    for (const invalid of [{ maxPlayers: 0 }, { maxPlayers: 17 }, { maxPlayers: 1.5 }, { isPublic: "yes" }, { metadata: [] }]) {
      expect(isGameToShellMessage({ ...request, method: "multiplayer.createRoom", params: invalid })).toBe(false);
    }
    expect(isGameToShellMessage({ ...request, method: "multiplayer.joinRoom", params: { codeOrRoomId: " " } })).toBe(false);
    expect(isGameToShellMessage({ ...request, method: "multiplayer.quickMatch", params: { metadata: { score: NaN } } })).toBe(false);
    expect(isGameToShellMessage({ ...request, method: "multiplayer.listRooms", params: null })).toBe(true);
    expect(isGameToShellMessage({ ...request, method: "multiplayer.listRooms", params: {} })).toBe(false);
    const listing = { id: "room-id", code: ticket.code, playerCount: 1, maxPlayers: 2, metadata: {} };
    const list = (rooms: unknown) => isShellToGameMessage({ ...response, method: "multiplayer.listRooms", result: { rooms } });
    expect(list([listing])).toBe(true);
    expect(list([{ ...listing, playerCount: 3 }])).toBe(false);
    expect(list([{ ...listing, metadata: undefined }])).toBe(false);
    expect(list(new Array(1))).toBe(false);
    expect(list([ticket])).toBe(false);
  });

  it("validates direct frames in each direction", () => {
    const player = { id: "p", displayName: "Pat", avatarUrl: null, isHost: true, state: { ready: true } };
    const welcome = { type: "welcome", roomId: "r", code: "K7M4XP", hostId: "p", selfId: "p", players: [player], state: {} };
    for (const frame of [
      { type: "send", event: "move", payload: [1, null] },
      { type: "send", event: "move", payload: true, targetId: "p" },
      { type: "set_state", patch: { phase: "playing" } },
      { type: "set_player_state", patch: { ready: true } },
      { type: "lock" },
      { type: "ping" },
    ]) {
      expect(isMultiplayerClientFrame(frame)).toBe(true);
      expect(isMultiplayerServerFrame(frame)).toBe(false);
    }
    for (const frame of [
      welcome, { type: "message", event: "hit", payload: null, fromId: "p" },
      { type: "state_changed", state: {}, patch: {} }, { type: "players_changed", players: [player] },
      { type: "host_changed", hostId: "p" }, { type: "error", code: "DENIED", message: "Denied" }, { type: "pong" },
    ]) {
      expect(isMultiplayerServerFrame(frame)).toBe(true);
      expect(isMultiplayerClientFrame(frame)).toBe(false);
    }
    for (const invalid of [
      { type: "send", event: "move" }, { type: "send", event: "", payload: {} },
      { type: "send", event: "move", targetId: null, payload: {} }, { type: "set_state", patch: [] },
    ]) expect(isMultiplayerClientFrame(invalid)).toBe(false);
    for (const invalid of [
      { ...welcome, selfId: 1 }, { ...welcome, players: [{ ...player, isHost: 1 }] },
      { ...welcome, players: new Array(1) }, { ...welcome, state: { phase: Infinity } },
      { type: "state_changed", state: {}, patch: null }, { type: "host_changed" }, { type: "error", code: "DENIED" },
    ]) expect(isMultiplayerServerFrame(invalid)).toBe(false);
  });
});

describe("bridge versioning", () => {
  it("accepts only wire v1 and SDK releases in the supported major", () => {
    expect(isProtocolCompatible(1)).toBe(true);
    for (const version of [0, 2, "1", undefined]) expect(isProtocolCompatible(version)).toBe(false);
    for (const version of ["1.0.0", "1.42.3"]) expect(isSdkCompatible(version)).toBe(true);
    for (const version of ["0.0.1", "2.0.0", "1.0", "1.0.0-dev", "01.0.0"]) {
      expect(isSdkCompatible(version)).toBe(false);
    }
    expect(isGameToShellMessage({ ...initialize, sdkVersion: "2.0.0" })).toBe(true);
  });
});

describe("directional runtime validators", () => {
  it("validates handshake envelopes and sessions without treating directions as interchangeable", () => {
    expect(isGameToShellMessage(initialize)).toBe(true);
    expect(isShellToGameMessage(initialized)).toBe(true);
    expect(isGameToShellMessage(initialized)).toBe(false);
    expect(isShellToGameMessage(initialize)).toBe(false);
    expect(isGameToShellMessage({ ...initialize, protocolVersion: 2 })).toBe(false);
    expect(isGameToShellMessage({ ...initialize, channel: "different" })).toBe(false);
    expect(isGameToShellMessage({ ...initialize, gameId: " " })).toBe(false);
    expect(isShellToGameMessage({ ...initialized, session: { ...session, player: { id: 7 } } })).toBe(false);
    expect(isShellToGameMessage({ ...initialized, capabilities: ["save.get", 7] })).toBe(false);
    const error = { code: "SDK_INCOMPATIBLE", message: "Unsupported SDK" };
    expect(isShellToGameMessage({ ...initialized, ok: false, error })).toBe(true);
    expect(isShellToGameMessage({ ...initialized, ok: false, error: "Unsupported SDK" })).toBe(false);
  });

  it("accepts all game lifecycle events and restricts shell lifecycle messages", () => {
    const outgoing = { ...envelope, type: "sdk.lifecycle", sessionId: "s" };
    for (const type of [
      "game.loadingStart", "game.loadingFinished", "game.ready", "game.start", "game.pause", "game.resume", "game.over", "game.restart",
    ]) {
      expect(isGameToShellMessage({ ...outgoing, event: { type } })).toBe(true);
    }
    for (const progress of [0, 0.25, 1]) {
      expect(isGameToShellMessage({ ...outgoing, event: { type: "game.loadingProgress", progress } })).toBe(true);
    }
    for (const progress of [-0.01, 1.01, NaN, Infinity, -Infinity, "0.5", null, undefined]) {
      expect(isGameToShellMessage({ ...outgoing, event: { type: "game.loadingProgress", progress } })).toBe(false);
    }
    const incoming = { ...outgoing, type: "shell.lifecycle" };
    for (const event of [
      { type: "game.loadingStart" },
      { type: "game.loadingProgress", progress: 0.5 },
      { type: "game.loadingFinished" },
      { type: "game.ready" },
    ]) {
      expect(isShellToGameMessage({ ...incoming, event })).toBe(false);
    }
    expect(isShellToGameMessage({ ...incoming, event: { type: "game.pause" } })).toBe(true);
    expect(isShellToGameMessage({ ...incoming, event: { type: "game.resume" } })).toBe(true);
    const error = { type: "game.error", error: { code: "FAILED", message: "The runtime failed" } };
    expect(isGameToShellMessage({ ...outgoing, event: error })).toBe(true);
    expect(isShellToGameMessage({ ...incoming, event: error })).toBe(true);
    expect(isShellToGameMessage({ ...incoming, event: { type: "game.error" } })).toBe(false);
  });

  it("validates each feature request and correlates result shapes to the operation", () => {
    const request = { ...envelope, type: "sdk.request", requestId: "r", sessionId: "s" };
    const response = { ...request, type: "shell.response", ok: true };
    expect(isGameToShellMessage({ ...request, method: "analytics.track", params: { name: "level", properties: { score: 12 } } })).toBe(true);
    expect(isGameToShellMessage({ ...request, method: "ads.showRewarded", params: null })).toBe(true);
    expect(isGameToShellMessage({ ...request, method: "save.get", params: { key: "score" } })).toBe(true);
    expect(isGameToShellMessage({ ...request, method: "save.set", params: { key: "score", value: [12, null] } })).toBe(true);
    expect(isGameToShellMessage({ ...request, method: "save.set", params: { key: "score" } })).toBe(false);
    expect(isGameToShellMessage({ ...request, method: "multiplayer.join", params: null })).toBe(false);
    expect(isShellToGameMessage({ ...response, method: "analytics.track", result: null })).toBe(true);
    expect(isShellToGameMessage({ ...response, method: "ads.showRewarded", result: { completed: true } })).toBe(true);
    expect(isShellToGameMessage({ ...response, method: "ads.showRewarded", result: { completed: 1 } })).toBe(false);
    expect(isShellToGameMessage({ ...response, method: "save.get", result: { found: true, value: null } })).toBe(true);
    expect(isShellToGameMessage({ ...response, method: "save.get", result: { found: true } })).toBe(false);
    expect(isShellToGameMessage({ ...response, method: "save.get", result: { found: false } })).toBe(true);
    expect(isShellToGameMessage({ ...response, method: "save.set", result: null })).toBe(true);
  });

  it("rejects non-JSON, cyclic, sparse and overly deep feature values", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.loop = cyclic;
    let deep: unknown = 0;
    for (let i = 0; i < 65; i++) deep = { deep };
    const accepts = (value: unknown) => isGameToShellMessage({
      ...envelope, type: "sdk.request", requestId: "r", sessionId: "s", method: "save.set", params: { key: "k", value },
    });
    for (const value of [cyclic, deep, new Array(1), new Date(), NaN, Infinity, undefined]) {
      expect(accepts(value)).toBe(false);
    }
    const shared = { score: 12 };
    expect(accepts([shared, shared])).toBe(true);
  });
});

describe("playtest protocol", () => {
  it("validates playtest commands, state snapshots, and command results in their respective directions", () => {
    expect(PLAYTEST_CAPABILITY).toBe("playtest");

    const validCommands = [
      { type: "playtest.getState" },
      { type: "playtest.jumpToLevel", levelId: "lvl-2" },
      { type: "playtest.unlockAll" },
      { type: "playtest.resetProgress" },
      { type: "playtest.resetProgress", scope: "all" },
      { type: "playtest.resetProgress", scope: "levels" },
      { type: "playtest.resetProgress", scope: "economy" },
      { type: "playtest.grantCurrency", currency: "coins", amount: 100 },
    ];
    for (const command of validCommands) {
      expect(isPlaytestCommand(command)).toBe(true);
      const msg = { ...envelope, type: "shell.playtest", commandId: "c1", sessionId: "s", command };
      expect(isShellToGameMessage(msg)).toBe(true);
      expect(isGameToShellMessage(msg)).toBe(false);
    }

    const invalidCommands = [
      { type: "playtest.jumpToLevel", levelId: " " },
      { type: "playtest.jumpToLevel" },
      { type: "playtest.resetProgress", scope: "saves" },
      { type: "playtest.grantCurrency", currency: "", amount: 10 },
      { type: "playtest.grantCurrency", currency: "coins", amount: 0 },
      { type: "playtest.grantCurrency", currency: "coins", amount: -5 },
      { type: "playtest.grantCurrency", currency: "coins", amount: 1.5 },
      { type: "playtest.unknown" },
    ];
    for (const command of invalidCommands) {
      expect(isPlaytestCommand(command)).toBe(false);
      expect(isShellToGameMessage({ ...envelope, type: "shell.playtest", commandId: "c1", sessionId: "s", command })).toBe(false);
    }

    const validState = {
      levels: {
        mode: "chapter",
        procedural: false,
        currentLevelId: "lvl-1",
        activeLevelId: null,
        canJump: true,
        levels: [
          { id: "lvl-1", name: "Intro", chapter: "act-1", status: "unlocked", attempts: 0 },
          { id: "lvl-2", status: "locked", attempts: 0 },
        ],
      },
      economy: { currencies: { coins: 50 }, items: { sword: 1 }, upgrades: { speed: 2 } },
    };
    expect(isPlaytestState({})).toBe(true);
    expect(isPlaytestState(validState)).toBe(true);
    const stateMsg = { ...envelope, type: "sdk.playtest.state", sessionId: "s", state: validState };
    expect(isGameToShellMessage(stateMsg)).toBe(true);
    expect(isShellToGameMessage(stateMsg)).toBe(false);

    for (const invalidState of [
      { levels: { ...validState.levels, mode: "endless" } },
      { levels: { ...validState.levels, levels: [{ id: "lvl-1", status: "unknown", attempts: 0 }] } },
      { levels: { ...validState.levels, levels: [{ id: "lvl-1", status: "unlocked", attempts: -1 }] } },
      { levels: { ...validState.levels, levels: new Array(1) } },
      { economy: { currencies: { coins: -1 }, items: {}, upgrades: {} } },
      { economy: { currencies: { coins: 1.5 }, items: {}, upgrades: {} } },
    ]) {
      expect(isPlaytestState(invalidState)).toBe(false);
      expect(isGameToShellMessage({ ...envelope, type: "sdk.playtest.state", sessionId: "s", state: invalidState })).toBe(false);
    }

    const okResult = { ...envelope, type: "sdk.playtest.result", commandId: "c1", sessionId: "s", command: "playtest.unlockAll", ok: true, state: validState };
    const okNoState = { ...envelope, type: "sdk.playtest.result", commandId: "c1", sessionId: "s", command: "playtest.unlockAll", ok: true };
    const errResult = { ...envelope, type: "sdk.playtest.result", commandId: "c1", sessionId: "s", command: "playtest.jumpToLevel", ok: false, error: { code: "NOT_SUPPORTED", message: "No handler" } };
    expect(isGameToShellMessage(okResult)).toBe(true);
    expect(isGameToShellMessage(okNoState)).toBe(true);
    expect(isGameToShellMessage(errResult)).toBe(true);
    expect(isShellToGameMessage(okResult)).toBe(false);
    expect(isGameToShellMessage({ ...errResult, error: "bad" })).toBe(false);
    expect(isGameToShellMessage({ ...okResult, command: "playtest.nope" })).toBe(false);
  });
});
