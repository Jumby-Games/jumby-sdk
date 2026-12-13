import { describe, expect, it } from "vitest";
import {
  BRIDGE_CHANNEL,
  PROTOCOL_VERSION,
  isGameToShellMessage,
  isProtocolCompatible,
  isSdkCompatible,
  isShellToGameMessage,
} from "./index";

const envelope = { channel: BRIDGE_CHANNEL, protocolVersion: PROTOCOL_VERSION };
const initialize = { ...envelope, type: "sdk.initialize", requestId: "init", gameId: "g", sdkVersion: "1.0.0" };
const session = { gameId: "g", sessionId: "s", player: { id: "p" } };
const initialized = { ...envelope, type: "shell.initialize.result", requestId: "init", ok: true, session, capabilities: ["save.get"] };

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
