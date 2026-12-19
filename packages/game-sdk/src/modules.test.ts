// @vitest-environment jsdom

import type { JsonValue } from "@jumby/protocol";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import defaultJumby, { Jumby, JumbyError, isJumbyError, jumby, type JumbyErrorCode } from "./index";

const instances: Jumby[] = [];

async function local(gameId: string, options?: Parameters<Jumby["initialize"]>[0]["save"]) {
  const sdk = new Jumby();
  instances.push(sdk);
  await sdk.initialize({ gameId, save: options });
  return sdk;
}

afterEach(() => {
  for (const instance of instances.splice(0)) instance.dispose();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("standalone SDK", () => {
  it("exports a singleton and checks all lifecycle transitions", async () => {
    expect(defaultJumby).toBe(jumby);
    const sdk = await local("lifecycle");
    expect(() => sdk.start()).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));
    for (const type of ["ready", "start", "pause", "resume", "over", "restart"] as const) {
      sdk[type]();
      expect(() => sdk[type]()).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));
    }
    sdk.error({ code: "GAME", message: "Game recovered" });
    expect(() => sdk.error({ code: "GAME", message: "Duplicate" })).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));
    sdk.pause();
    sdk.error({ code: "GAME", message: "New error" });
    sdk.resume();
  });

  it("tracks loading lifecycle independently of run state and enforces load-state transitions", async () => {
    const sdk = await local("loading-lifecycle");
    expect(() => sdk.loadingProgress(0.5)).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));
    expect(() => sdk.loadingFinished()).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));

    sdk.loadingStart();
    expect(() => sdk.loadingStart()).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));
    sdk.loadingProgress(0);
    sdk.loadingProgress(0.4);
    sdk.loadingProgress(0.4);
    sdk.loadingProgress(1);
    expect(() => sdk.loadingProgress(1.1)).toThrow(expect.objectContaining({ code: "INVALID_MESSAGE" }));
    sdk.loadingFinished();
    expect(() => sdk.loadingFinished()).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));
    expect(() => sdk.loadingProgress(0.5)).toThrow(expect.objectContaining({ code: "INVALID_LIFECYCLE" }));

    // Early ready() for custom loader, plus mid-game level load after start()
    sdk.ready();
    sdk.loadingStart();
    sdk.loadingProgress(0.5);
    sdk.loadingFinished();
    sdk.start();
    sdk.loadingStart();
    sdk.loadingProgress(1);
    sdk.loadingFinished();
    sdk.pause();
    sdk.loadingStart();
    sdk.loadingFinished();
    sdk.resume();
  });

  it("fails open without optional shell features", async () => {
    const sdk = await local("features");
    await expect(sdk.analytics.track("anything")).resolves.toBeUndefined();
    expect(sdk.ads.isAvailable()).toBe(false);
    const onStart = vi.fn();
    await expect(sdk.ads.showCommercial({ onStart })).resolves.toEqual({ completed: false });
    await expect(sdk.ads.showRewarded({ placement: "bonus", onStart })).resolves.toEqual({ completed: false });
    expect(onStart).not.toHaveBeenCalled();
    await expect(sdk.player.login()).resolves.toBe(false);
    await expect(sdk.player.getProfile()).resolves.toBeNull();
    await expect(sdk.leaderboards.submitScore("weekly", 10)).resolves.toBe(false);
    await expect(sdk.leaderboards.getTopScores("weekly")).resolves.toEqual([]);
    await expect(sdk.leaderboards.getPlayerRank("weekly")).resolves.toBeNull();
    await expect(sdk.share.getParam("invite")).resolves.toBeNull();
    expect(new URL((await sdk.share.createUrl({ invite: "one two" }))!).searchParams.get("invite")).toBe("one two");
  });

  it("offers strict typed errors for unavailable features without disabling standalone saves", async () => {
    const sdk = new Jumby();
    instances.push(sdk);
    expect(sdk.strict).toBe(false);
    const onDiagnostic = vi.fn();
    await sdk.initialize({ gameId: "strict", strict: true, onDiagnostic });
    expect(sdk.strict).toBe(true);
    const error: unknown = await sdk.player.login().catch((failure: unknown) => failure);
    expect(JumbyError.is(error)).toBe(true);
    expect(isJumbyError(error, "UNSUPPORTED_CAPABILITY")).toBe(true);
    expect(isJumbyError(error, "TIMEOUT")).toBe(false);
    expect(isJumbyError({ code: "UNSUPPORTED_CAPABILITY" })).toBe(false);
    expectTypeOf<JumbyError["code"]>().toEqualTypeOf<JumbyErrorCode>();
    expect(isJumbyError(new JumbyError("FUTURE_CODE", "New backend error"), "FUTURE_CODE")).toBe(true);
    expect(onDiagnostic).not.toHaveBeenCalled();
    await sdk.save.set("standalone", true);
    await expect(sdk.save.get("standalone")).resolves.toBe(true);
  });

  it("reports diagnostics only when opted in and prefers a callback over console output", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const quiet = await local("quiet");
    await expect(quiet.player.login()).resolves.toBe(false);
    expect(warn).not.toHaveBeenCalled();

    const logging = new Jumby();
    const observing = new Jumby();
    instances.push(logging, observing);
    const onDiagnostic = vi.fn(() => { throw new Error("diagnostic callback failed"); });
    await logging.initialize({ gameId: "logging", diagnostics: true });
    await observing.initialize({ gameId: "observing", diagnostics: true, onDiagnostic });
    const diagnostic = {
      method: "leaderboards.getTopScores", code: "UNSUPPORTED_CAPABILITY", mode: "standalone",
      message: "The Jumby shell has not granted leaderboards.getTopScores.",
    };
    await expect(logging.leaderboards.getTopScores("board")).resolves.toEqual([]);
    await expect(observing.leaderboards.getTopScores("board")).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledExactlyOnceWith("[Jumby]", diagnostic);
    expect(onDiagnostic).toHaveBeenCalledExactlyOnceWith(diagnostic);
  });

  it("persists explicitly, isolates games, migrates on read and supports deletion", async () => {
    const before = await local("migration");
    await before.save.set("progress", 7);
    await before.save.set("__proto__", "safe key");
    const migrate = vi.fn((value) => ({ level: value }));
    const after = await local("migration", { schemaVersion: 2, migrate });
    await expect(after.save.get("progress")).resolves.toEqual({ level: 7 });
    expect(migrate).toHaveBeenCalledExactlyOnceWith(7, 1, 2);
    await expect(after.save.get("progress")).resolves.toEqual({ level: 7 });
    expect(migrate).toHaveBeenCalledTimes(1);
    await after.save.delete("progress");
    expect(Object.entries(await after.save.getAll())).toEqual([["__proto__", { level: "safe key" }]]);
    await expect((await local("other")).save.get("progress")).resolves.toBeUndefined();
  });

  it("rejects invalid analytics, leaderboard, and save inputs before applying standalone fallbacks", async () => {
    const sdk = await local("validation");
    await expect(sdk.analytics.track("")).rejects.toMatchObject({ code: "INVALID_EVENT" });
    await expect(sdk.analytics.track("valid", { text: "x".repeat(8_192) })).rejects.toMatchObject({ code: "INVALID_EVENT" });
    await expect(sdk.leaderboards.submitScore("bad board", 0)).rejects.toMatchObject({ code: "INVALID_BOARD" });
    await expect(sdk.leaderboards.submitScore("board", 1e12 + 1)).rejects.toMatchObject({ code: "INVALID_SCORE" });
    await expect(sdk.leaderboards.getTopScores("board", { limit: 101 })).rejects.toMatchObject({ code: "INVALID_LIMIT" });
    await expect(sdk.leaderboards.getPlayerRank("board", "weekly:2024-03-05")).rejects.toMatchObject({ code: "INVALID_PERIOD" });
    await expect(sdk.leaderboards.getTopScores("board", { limit: 100, periodKey: "daily:2024-02-29" })).resolves.toEqual([]);
    await expect(sdk.save.get("bad key")).rejects.toMatchObject({ code: "INVALID_SAVE_KEY" });
    await expect(sdk.save.set("_save-1.0", null)).resolves.toBeUndefined();
    await expect(sdk.save.delete("a".repeat(81))).rejects.toMatchObject({ code: "INVALID_SAVE_KEY" });
    await expect(local("bad-schema", { schemaVersion: 2_147_483_648 })).rejects.toMatchObject({ code: "INVALID_SAVE_VERSION" });
  });

  it("returns typed saves and preserves the default JSON type", async () => {
    const sdk = await local("typed-saves");
    await sdk.save.set("best", 42);
    const typed = sdk.save.get<number>("best");
    const untyped = sdk.save.get("best");
    expectTypeOf(typed).toEqualTypeOf<Promise<number | undefined>>();
    expectTypeOf(untyped).toEqualTypeOf<Promise<JsonValue | undefined>>();
    await expect(typed).resolves.toBe(42);
    await expect(untyped).resolves.toBe(42);
    await expect(sdk.save.get<number>("missing")).resolves.toBeUndefined();
  });

  it("falls back to memory on inaccessible or full storage", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const blocked = await local("blocked");
    await blocked.save.set("score", 12);
    await expect(blocked.save.get("score")).resolves.toBe(12);
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const full = await local("full");
    await full.save.set("score", 13);
    await expect(full.save.get("score")).resolves.toBe(13);
  });

  it("limits compressed bytes, not source string length", async () => {
    const sdk = await local("size");
    await expect(sdk.save.set("compressible", "a".repeat(1_100_000))).resolves.toBeUndefined();
    let seed = 1;
    const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/";
    const incompressible = Array.from({ length: 1_500_000 }, () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return alphabet[seed & 63];
    }).join("");
    await expect(sdk.save.set("large", incompressible)).rejects.toMatchObject({ code: "SAVE_TOO_LARGE" });
    await expect(sdk.save.get("large")).resolves.toBeUndefined();
  });

  it("atomically debits currency and grants an item under concurrent purchases", async () => {
    const sdk = await local("economy");
    const other = await local("economy");
    await sdk.economy.setState({ currencies: { gold: 10 }, items: {}, upgrades: { speed: 2 }, extension: "kept" });
    const options = { currency: "gold", itemId: "shield", price: 7 };
    const outcome = await Promise.all([sdk.economy.purchaseItem(options), other.economy.purchaseItem(options)]);
    expect(outcome).toEqual([true, false]);
    await expect(sdk.save.get("_jumby_economy")).resolves.toEqual({
      currencies: { gold: 3 }, items: { shield: 1 }, upgrades: { speed: 2 }, extension: "kept",
    });
  });
});
