// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_CHANNEL, PROTOCOL_VERSION, isGameToShellMessage } from "@jumby/protocol";
import { DEFAULT_SHELL_ORIGIN, Jumby, SDK_VERSION, type InitializeOptions } from "./index";

const origin = "https://preview.example";
const envelope = { channel: BRIDGE_CHANNEL, protocolVersion: PROTOCOL_VERSION };
const session = { gameId: "game-1", sessionId: "session-1", locale: "en", player: { id: "player-1", displayName: "Pat" } };
const sessionId = session.sessionId;

describe("Jumby in an embedded game", () => {
  let iframe: HTMLIFrameElement;
  let frame: Window;
  let shell: Window;
  let sdk: Jumby;
  let post: ReturnType<typeof spyOnShell>;

  function spyOnShell(target: Window) {
    return vi.spyOn(target, "postMessage").mockImplementation(() => {});
  }

  function receive(data: unknown, from = origin, source = shell) {
    frame.dispatchEvent(new MessageEvent("message", { data, origin: from, source }));
  }

  function sent(type: "sdk.initialize" | "sdk.request") {
    const { calls } = post.mock;
    const message: unknown = calls[calls.length - 1]?.[0];
    if (!isGameToShellMessage(message) || message.type !== type) throw new Error(`Expected ${type}`);
    return message;
  }

  function begin(timeoutMs = 1_000, options: Partial<InitializeOptions> = {}) {
    const promise = sdk.initialize({ gameId: session.gameId, shellOrigin: origin, timeoutMs, ...options });
    const { requestId } = sent("sdk.initialize");
    return {
      promise,
      reply: {
        ...envelope,
        type: "shell.initialize.result",
        requestId,
        ok: true,
        session,
        capabilities: ["save.get", "future.extension", "save.get"],
      },
    };
  }

  async function connect(timeoutMs?: number) {
    const { promise, reply } = begin(timeoutMs);
    receive(reply);
    return promise;
  }

  beforeEach(() => {
    iframe = document.createElement("iframe");
    document.body.append(iframe);
    if (!iframe.contentWindow) throw new Error("Missing game iframe");
    frame = iframe.contentWindow;
    shell = frame.parent;
    post = spyOnShell(shell);
    vi.stubGlobal("window", frame);
    sdk = new Jumby();
  });

  afterEach(() => {
    sdk.dispose();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    iframe.remove();
  });

  it("requires an exact origin and supports a standalone runtime", async () => {
    await expect(sdk.initialize({ gameId: "g", shellOrigin: "*" })).rejects.toMatchObject({ code: "INVALID_ORIGIN" });
    await expect(sdk.initialize({ gameId: "g", shellOrigin: origin + "/play" })).rejects.toMatchObject({ code: "INVALID_ORIGIN" });
    vi.unstubAllGlobals();
    await expect(sdk.initialize({ gameId: "g" })).resolves.toEqual({ gameId: "g", sessionId: "local:g" });
    expect(sdk.mode).toBe("standalone");
    expect(post).not.toHaveBeenCalled();
  });

  it("uses the default shell origin if none is configured", async () => {
    expect(DEFAULT_SHELL_ORIGIN).toBe("https://jumby.games");
    const promise = sdk.initialize({ gameId: session.gameId });
    const { requestId } = sent("sdk.initialize");
    expect(post.mock.calls[0]?.[1]).toBe(DEFAULT_SHELL_ORIGIN);
    receive({ ...envelope, type: "shell.initialize.result", requestId, ok: true, session, capabilities: [] }, DEFAULT_SHELL_ORIGIN);
    await expect(promise).resolves.toEqual(session);
  });

  it("ignores untrusted handshake replies and exposes only approved session fields", async () => {
    const { promise, reply } = begin();
    expect(post).toHaveBeenCalledWith({
      ...envelope, type: "sdk.initialize", requestId: reply.requestId, gameId: session.gameId, sdkVersion: SDK_VERSION,
    }, origin);
    receive(reply, "https://another.example");
    receive(reply, origin, frame);
    receive({ ...reply, protocolVersion: 2 });
    receive({ ...reply, requestId: "wrong" });
    receive({ ...reply, session: { ...session, player: { id: 7 } } });
    expect(sdk.session).toBeUndefined();
    receive({ ...reply, session: { ...session, token: "omitted", player: { ...session.player, email: "omitted" } } });
    await expect(promise).resolves.toEqual(session);
    expect(sdk.gameId).toBe(session.gameId);
    expect(sdk.session).toEqual(session);
    expect(Object.isFrozen(sdk.session?.player)).toBe(true);
    expect(sdk.capabilities).toEqual(["save.get", "future.extension"]);
    expect(sdk.hasCapability("save.get")).toBe(true);
    expect(sdk.hasCapability("save.set")).toBe(false);
    await expect(sdk.initialize({ gameId: session.gameId })).rejects.toMatchObject({ code: "ALREADY_INITIALIZED" });
  });

  it("rejects game mismatch and explicit SDK incompatibility, then permits retry", async () => {
    const errorListener = vi.fn();
    sdk.on("game.error", errorListener);
    const { promise, reply } = begin();
    receive({ ...reply, session: { ...session, gameId: "other" } });
    await expect(promise).rejects.toMatchObject({ code: "GAME_MISMATCH" });
    expect(errorListener).toHaveBeenCalledWith({ type: "game.error", error: expect.objectContaining({ code: "GAME_MISMATCH" }) });
    const next = begin();
    receive({ ...next.reply, ok: false, error: { code: "SDK_INCOMPATIBLE", message: "Upgrade the SDK" } });
    await expect(next.promise).rejects.toMatchObject({ code: "SDK_INCOMPATIBLE", message: "Upgrade the SDK" });
    await expect(connect()).resolves.toEqual(session);
  });

  it("times out without a trusted handshake, discards a late reply, then permits retry", async () => {
    const { promise, reply } = begin(10);
    await expect(promise).rejects.toMatchObject({ code: "TIMEOUT" });
    receive(reply);
    expect(sdk.session).toBeUndefined();
    await expect(connect()).resolves.toEqual(session);
  });

  it("reports game lifecycle, receives shell control, and removes subscriptions", async () => {
    expect(() => sdk.ready()).toThrow(/Initialize/);
    await connect();
    const ready = vi.fn();
    const pause = vi.fn();
    const resume = vi.fn();
    const error = vi.fn();
    sdk.on("game.ready", ready);
    const unsubscribe = sdk.on("game.pause", pause);
    sdk.on("game.resume", resume);
    sdk.on("game.error", error);
    sdk.ready();
    expect(post).toHaveBeenLastCalledWith({ ...envelope, type: "sdk.lifecycle", sessionId, event: { type: "game.ready" } }, origin);
    expect(ready).toHaveBeenCalledWith({ type: "game.ready" });
    sdk.start();
    sdk.report({ type: "game.over" });
    expect(post).toHaveBeenLastCalledWith({ ...envelope, type: "sdk.lifecycle", sessionId, event: { type: "game.over" } }, origin);
    const control = { ...envelope, type: "shell.lifecycle", sessionId, event: { type: "game.pause" } };
    receive(control, "https://another.example");
    receive(control, origin, frame);
    receive({ ...control, sessionId: "other" });
    expect(pause).not.toHaveBeenCalled();
    receive(control);
    unsubscribe();
    receive(control);
    expect(pause).toHaveBeenCalledExactlyOnceWith({ type: "game.pause" });
    receive({ ...control, event: { type: "game.resume" } });
    expect(resume).toHaveBeenCalledExactlyOnceWith({ type: "game.resume" });
    const failure = { type: "game.error", error: { code: "RUNTIME_ERROR", message: "Oops" } };
    receive({ ...control, event: failure });
    expect(error).toHaveBeenCalledExactlyOnceWith(failure);
    expect(post).toHaveBeenCalledTimes(4);
  });

  it("reports loading lifecycle events before and after ready and rejects invalid progress", async () => {
    await connect();
    const loadingStart = vi.fn();
    const loadingProgress = vi.fn();
    const loadingFinished = vi.fn();
    sdk.on("game.loadingStart", loadingStart);
    sdk.on("game.loadingProgress", loadingProgress);
    sdk.on("game.loadingFinished", loadingFinished);

    sdk.loadingStart();
    expect(post).toHaveBeenLastCalledWith({ ...envelope, type: "sdk.lifecycle", sessionId, event: { type: "game.loadingStart" } }, origin);
    sdk.loadingProgress(0);
    sdk.loadingProgress(0.5);
    expect(post).toHaveBeenLastCalledWith({ ...envelope, type: "sdk.lifecycle", sessionId, event: { type: "game.loadingProgress", progress: 0.5 } }, origin);
    expect(() => sdk.loadingProgress(1.5)).toThrow(expect.objectContaining({ code: "INVALID_MESSAGE" }));
    expect(() => sdk.loadingProgress(-0.1)).toThrow(expect.objectContaining({ code: "INVALID_MESSAGE" }));
    expect(() => sdk.loadingProgress(Number.NaN)).toThrow(expect.objectContaining({ code: "INVALID_MESSAGE" }));
    sdk.loadingProgress(1);
    sdk.loadingFinished();
    expect(post).toHaveBeenLastCalledWith({ ...envelope, type: "sdk.lifecycle", sessionId, event: { type: "game.loadingFinished" } }, origin);

    // Instant handoff: ready() followed by a custom loader cycle before start()
    sdk.ready();
    sdk.loadingStart();
    sdk.loadingProgress(0.75);
    sdk.loadingFinished();
    sdk.start();

    expect(loadingStart).toHaveBeenCalledTimes(2);
    expect(loadingProgress).toHaveBeenNthCalledWith(1, { type: "game.loadingProgress", progress: 0 });
    expect(loadingProgress).toHaveBeenNthCalledWith(2, { type: "game.loadingProgress", progress: 0.5 });
    expect(loadingProgress).toHaveBeenNthCalledWith(3, { type: "game.loadingProgress", progress: 1 });
    expect(loadingProgress).toHaveBeenNthCalledWith(4, { type: "game.loadingProgress", progress: 0.75 });
    expect(loadingFinished).toHaveBeenCalledTimes(2);
  });

  it("gates feature requests and checks response request ID, session, method, and schema", async () => {
    await connect();
    await expect(sdk.request("save.set", { key: "score", value: 42 })).rejects.toMatchObject({ code: "UNSUPPORTED_CAPABILITY" });
    await expect(sdk.request("save.get", { key: "" })).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    expect(post).toHaveBeenCalledTimes(1);
    const save = sdk.use({ create: (bridge) => ({ read: (key: string) => bridge.request("save.get", { key }) }) });
    const promise = save.read("score");
    const { requestId } = sent("sdk.request");
    expect(post).toHaveBeenLastCalledWith({
      ...envelope, type: "sdk.request", requestId, sessionId, method: "save.get", params: { key: "score" },
    }, origin);
    const reply = { ...envelope, type: "shell.response", requestId, sessionId, method: "save.get", ok: true, result: { found: true, value: 42 } };
    receive({ ...reply, requestId: "wrong" });
    receive({ ...reply, sessionId: "wrong" });
    receive({ ...reply, method: "save.set", result: null });
    receive({ ...reply, result: { found: true } });
    receive(reply);
    await expect(promise).resolves.toEqual({ found: true, value: 42 });
  });

  it("times out a feature request and rejects ongoing work on disposal", async () => {
    await connect(10);
    await expect(sdk.request("save.get", { key: "score" })).rejects.toMatchObject({ code: "TIMEOUT" });
    const promise = sdk.request("save.get", { key: "score" });
    sdk.dispose();
    await expect(promise).rejects.toMatchObject({ code: "DISPOSED" });
    expect(sdk.session).toBeUndefined();
    expect(sdk.capabilities).toEqual([]);
    await expect(sdk.initialize({ gameId: session.gameId })).rejects.toMatchObject({ code: "DISPOSED" });
  });

  it("rejects a pending handshake on disposal", async () => {
    const { promise, reply } = begin();
    sdk.dispose();
    receive(reply);
    await expect(promise).rejects.toMatchObject({ code: "DISPOSED" });
    expect(sdk.session).toBeUndefined();
  });

  it("falls back consistently if the shell advertises saves but has not implemented them", async () => {
    const { promise, reply } = begin();
    receive({ ...reply, capabilities: ["save.get", "save.set", "save.delete", "save.getAll"] });
    await promise;
    const write = sdk.save.set("fallback", 9);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    const { requestId } = sent("sdk.request");
    receive({
      ...envelope, type: "shell.response", requestId, sessionId, method: "save.set", ok: false,
      error: { code: "NOT_IMPLEMENTED", message: "Saves unavailable" },
    });
    await expect(write).resolves.toBeUndefined();
    await expect(sdk.save.get("fallback")).resolves.toBe(9);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("handles unavailable shell calls with strict=%s", async (strict) => {
    const onDiagnostic = vi.fn();
    const { promise, reply } = begin(undefined, { strict, onDiagnostic });
    receive({ ...reply, capabilities: ["leaderboards.getTopScores"] });
    await promise;
    const unavailable = { code: "NOT_IMPLEMENTED", message: "Leaderboards unavailable" };
    const respond = (response: object) => receive({
      ...envelope, type: "shell.response", requestId: sent("sdk.request").requestId, sessionId,
      method: "leaderboards.getTopScores", ...response,
    });
    const empty = sdk.leaderboards.getTopScores("board");
    respond({ ok: true, result: [] });
    await expect(empty).resolves.toEqual([]);
    expect(onDiagnostic).not.toHaveBeenCalled();

    const scores = sdk.leaderboards.getTopScores("board");
    respond({ ok: false, error: unavailable });
    if (strict) {
      await expect(scores).rejects.toMatchObject(unavailable);
      expect(onDiagnostic).not.toHaveBeenCalled();
    } else {
      await expect(scores).resolves.toEqual([]);
      expect(onDiagnostic).toHaveBeenCalledExactlyOnceWith({
        method: "leaderboards.getTopScores", mode: "shell", ...unavailable,
      });
    }
  });

  it("does not fall back to local storage when an advertised cloud save fails in strict mode", async () => {
    const { promise, reply } = begin(undefined, { strict: true });
    receive({ ...reply, capabilities: ["save.get", "save.set", "save.delete", "save.getAll"] });
    await promise;
    const write = sdk.save.set("strict-save", 9);
    const unavailable = { code: "UNAVAILABLE", message: "Saves unavailable" };
    const failed = expect(write).rejects.toMatchObject(unavailable);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    receive({
      ...envelope, type: "shell.response", requestId: sent("sdk.request").requestId, sessionId,
      method: "save.set", ok: false, error: unavailable,
    });
    await failed;
    const read = sdk.save.get("strict-save");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    receive({
      ...envelope, type: "shell.response", requestId: sent("sdk.request").requestId, sessionId,
      method: "save.get", ok: true, result: { found: false },
    });
    await expect(read).resolves.toBeUndefined();
  });

  it("does not move a remote economy transaction to local storage after reading the cloud state", async () => {
    const { promise, reply } = begin();
    receive({ ...reply, capabilities: ["save.get", "save.set", "save.delete", "save.getAll"] });
    await promise;
    const purchase = sdk.economy.purchaseItem({ itemId: "a", currency: "gold", price: 3 });
    const failed = expect(purchase).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    receive({
      ...envelope, type: "shell.response", requestId: sent("sdk.request").requestId, sessionId, method: "save.get",
      ok: true, result: { found: true, value: { currencies: { gold: 5 }, items: {}, upgrades: {} } },
    });
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    receive({
      ...envelope, type: "shell.response", requestId: sent("sdk.request").requestId, sessionId, method: "save.set",
      ok: false, error: { code: "UNAVAILABLE", message: "Remote write unavailable" },
    });
    await failed;
  });

  it("still sends and receives completion IPC after over() and an unanswered checkpoint", async () => {
    vi.useFakeTimers();
    try {
      const { promise, reply } = begin();
      receive({ ...reply, capabilities: ["save.get", "save.set", "save.delete", "save.getAll"] });
      await promise;
      const respondToRead = () => {
        const message = sent("sdk.request");
        expect(message).toMatchObject({ method: "save.get" });
        receive({
          ...envelope, type: "shell.response", requestId: message.requestId, sessionId,
          method: "save.get", ok: true, result: { found: false },
        });
      };

      sdk.ready();
      sdk.start();
      const checkpoint = expect(sdk.levels.saveCheckpoint("1", "first")).rejects.toMatchObject({ code: "TIMEOUT" });
      await vi.advanceTimersByTimeAsync(0);
      respondToRead();
      await vi.advanceTimersByTimeAsync(0);
      const unanswered = sent("sdk.request");
      expect(unanswered).toMatchObject({ method: "save.set" });

      const pending = sdk.levels.saveCheckpoint("1", "drop");
      sdk.over();
      const completion = sdk.levels.complete("1");
      await expect(pending).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      await checkpoint;
      respondToRead();
      await vi.advanceTimersByTimeAsync(0);
      const write = sent("sdk.request");
      expect(write).toMatchObject({
        method: "save.set", params: { value: { levels: { "1": { status: "completed" } } } },
      });
      receive({ ...envelope, type: "shell.response", sessionId, requestId: write.requestId, method: "save.set", ok: true, result: null });
      await expect(completion).resolves.toMatchObject({ status: "completed" });
      expect(post.mock.calls.filter(([message]) => (message as { type?: string }).type === "sdk.request")).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits level analytics and only grants rewarded actions after the shell confirms completion", async () => {
    const { promise, reply } = begin();
    receive({ ...reply, capabilities: ["analytics.track", "ads.showRewarded"] });
    await promise;
    sdk.levels.configure({ levels: [{ id: "reward-start" }, { id: "reward-skip" }, { id: "reward-next" }] });

    function analytics(name: string, level: string, attempts: number) {
      const message = sent("sdk.request");
      expect(message).toMatchObject({
        method: "analytics.track", params: { name, properties: { level, mode: "sequential", attempts } },
      });
      receive({
        ...envelope, type: "shell.response", requestId: message.requestId, sessionId,
        method: "analytics.track", ok: true, result: null,
      });
    }

    await sdk.levels.start("reward-start");
    analytics("level_start", "reward-start", 1);
    await sdk.levels.fail("reward-start");
    analytics("level_fail", "reward-start", 1);
    await sdk.levels.complete("reward-start");
    analytics("level_complete", "reward-start", 1);
    await expect(sdk.levels.skip("reward-next")).rejects.toMatchObject({ code: "LEVEL_LOCKED" });

    async function answerAd(placement: string, completed: boolean, onStart: () => void) {
      await vi.waitFor(() => expect(sent("sdk.request")).toMatchObject({
        method: "ads.showRewarded", params: { placement },
      }));
      const { requestId } = sent("sdk.request");
      const response = { ...envelope, requestId, sessionId, method: "ads.showRewarded" };
      expect(onStart).not.toHaveBeenCalled();
      receive({ ...response, type: "shell.request.progress", stage: "started" });
      expect(onStart).toHaveBeenCalledOnce();
      receive({ ...response, type: "shell.response", ok: true, result: { completed } });
    }

    const onSkipCancelled = vi.fn();
    const cancelled = sdk.levels.skip("reward-skip", { placement: "skip-cancelled", onStart: onSkipCancelled });
    await answerAd("skip-cancelled", false, onSkipCancelled);
    await expect(cancelled).resolves.toBe(false);
    await expect(sdk.levels.current()).resolves.toBe("reward-skip");

    const onHintStart = vi.fn();
    const hint = sdk.levels.unlockHint("reward-skip", { placement: "hint", onStart: onHintStart });
    await answerAd("hint", true, onHintStart);
    await expect(hint).resolves.toBe(true);
    analytics("level_hint_unlocked", "reward-skip", 0);
    await expect(sdk.levels.current()).resolves.toBe("reward-skip");

    await sdk.levels.saveCheckpoint("reward-skip", { index: 2 });
    const onSkipStart = vi.fn();
    const skip = sdk.levels.skip("reward-skip", { placement: "skip", onStart: onSkipStart });
    await answerAd("skip", true, onSkipStart);
    await expect(skip).resolves.toBe(true);
    analytics("level_skip", "reward-skip", 0);
    await expect(sdk.levels.getCheckpoint("reward-skip")).resolves.toBeUndefined();
    await expect(sdk.levels.get("reward-skip")).resolves.toMatchObject({ status: "completed", attempts: 0 });
    await expect(sdk.levels.current()).resolves.toBe("reward-next");
  });
});
