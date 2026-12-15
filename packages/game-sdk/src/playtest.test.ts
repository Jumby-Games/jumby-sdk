// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE_CHANNEL,
  PLAYTEST_CAPABILITY,
  PROTOCOL_VERSION,
  isGameToShellMessage,
  type PlaytestCommand,
  type PlaytestCommandResultMessage,
  type PlaytestStateMessage,
} from "@jumby/protocol";
import { Jumby } from "./index";

const origin = "https://playtest.example";
const envelope = { channel: BRIDGE_CHANNEL, protocolVersion: PROTOCOL_VERSION };
const session = { gameId: "game-pt", sessionId: "session-pt" };
const { sessionId } = session;

describe("Playtest bridge hooks", () => {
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

  function postedMessages() {
    return post.mock.calls.map(([msg]) => msg).filter(isGameToShellMessage);
  }

  function stateMessages(): PlaytestStateMessage[] {
    return postedMessages().filter((msg): msg is PlaytestStateMessage => msg.type === "sdk.playtest.state");
  }

  function lastState(): PlaytestStateMessage["state"] | undefined {
    const list = stateMessages();
    return list[list.length - 1]?.state;
  }

  function resultMessages(): PlaytestCommandResultMessage[] {
    return postedMessages().filter((msg): msg is PlaytestCommandResultMessage => msg.type === "sdk.playtest.result");
  }

  async function connect(capabilities: readonly string[] = [PLAYTEST_CAPABILITY, "analytics.track"]) {
    const promise = sdk.initialize({ gameId: session.gameId, shellOrigin: origin, timeoutMs: 1_000 });
    const init = postedMessages().find((msg) => msg.type === "sdk.initialize");
    if (!init || init.type !== "sdk.initialize") throw new Error("Missing sdk.initialize");
    receive({
      ...envelope,
      type: "shell.initialize.result",
      requestId: init.requestId,
      ok: true,
      session,
      capabilities,
    });
    return promise;
  }

  async function sendCommand(commandId: string, command: PlaytestCommand, overrides: { origin?: string; source?: Window; sessionId?: string } = {}) {
    receive(
      { ...envelope, type: "shell.playtest", commandId, sessionId: overrides.sessionId ?? sessionId, command },
      overrides.origin ?? origin,
      overrides.source ?? shell,
    );
  }

  async function runCommand(commandId: string, command: PlaytestCommand): Promise<PlaytestCommandResultMessage> {
    await sendCommand(commandId, command);
    await vi.waitFor(() => {
      expect(resultMessages().some((msg) => msg.commandId === commandId)).toBe(true);
    });
    return resultMessages().find((msg) => msg.commandId === commandId)!;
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
    localStorage.clear();
    iframe.remove();
  });

  it("stays completely inactive and ignores host playtest commands in live gameplay without playtest capability", async () => {
    sdk.levels.configure({ levels: [{ id: "lvl-1", name: "Intro" }, { id: "lvl-2", name: "Canyon" }] });
    const onJump = vi.fn();
    const onUnlockAll = vi.fn();
    const onReset = vi.fn();
    const onGrant = vi.fn();
    sdk.playtest.register({ onJumpToLevel: onJump, onUnlockAll, onResetProgress: onReset, onGrantCurrency: onGrant });

    await connect(["analytics.track"]);
    expect(sdk.playtest.active).toBe(false);

    await sdk.economy.changeCurrency("coins", 25);
    await sdk.levels.start("lvl-1");

    await sendCommand("cmd-1", { type: "playtest.jumpToLevel", levelId: "lvl-2" });
    await sendCommand("cmd-2", { type: "playtest.unlockAll" });
    await sendCommand("cmd-3", { type: "playtest.grantCurrency", currency: "coins", amount: 500 });
    await sendCommand("cmd-4", { type: "playtest.resetProgress" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(stateMessages()).toEqual([]);
    expect(resultMessages()).toEqual([]);
    expect(onJump).not.toHaveBeenCalled();
    expect(onUnlockAll).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    expect(onGrant).not.toHaveBeenCalled();
    await expect(sdk.levels.get("lvl-2")).resolves.toMatchObject({ status: "locked" });
    await expect(sdk.economy.getState()).resolves.toMatchObject({ currencies: { coins: 25 } });
  });

  it("fails open in standalone mode without posting messages", async () => {
    vi.unstubAllGlobals();
    const standalone = new Jumby();
    try {
      standalone.levels.configure({ levels: [{ id: "a", name: "Alpha" }] });
      const off = standalone.playtest.onJumpToLevel(() => {});
      await standalone.initialize({ gameId: "standalone-pt" });
      expect(standalone.playtest.active).toBe(false);
      await expect(standalone.playtest.reportState()).resolves.toBeUndefined();
      await expect(standalone.playtest.getState()).resolves.toEqual({
        levels: {
          mode: "sequential",
          procedural: false,
          currentLevelId: "a",
          activeLevelId: null,
          canJump: true,
          levels: [{ id: "a", name: "Alpha", status: "unlocked", attempts: 0 }],
        },
      });
      off();
      expect(post).not.toHaveBeenCalled();
    } finally {
      standalone.dispose();
    }
  });

  it("reports declared levels and economy state to the host shell when playtest capability is granted", async () => {
    sdk.levels.configure({
      mode: "chapter",
      levels: [
        { id: "c1-1", name: "Dock", chapter: "act-1" },
        { id: "c2-1", name: "Orbit", chapter: "act-2" },
      ],
    });
    await connect();
    expect(sdk.playtest.active).toBe(true);

    await vi.waitFor(() => expect(stateMessages().length).toBeGreaterThanOrEqual(1));
    expect(lastState()).toEqual({
      levels: {
        mode: "chapter",
        procedural: false,
        currentLevelId: "c1-1",
        activeLevelId: null,
        canJump: false,
        levels: [
          { id: "c1-1", name: "Dock", chapter: "act-1", status: "unlocked", attempts: 0 },
          { id: "c2-1", name: "Orbit", chapter: "act-2", status: "locked", attempts: 0 },
        ],
      },
    });

    const offJump = sdk.playtest.onJumpToLevel(() => {});
    await vi.waitFor(() => expect(lastState()?.levels?.canJump).toBe(true));

    await sdk.levels.start("c1-1");
    await sdk.economy.changeCurrency("gems", 10);
    await vi.waitFor(() => {
      const latest = lastState();
      expect(latest?.levels?.activeLevelId).toBe("c1-1");
      expect(latest?.levels?.levels[0]?.attempts).toBe(1);
      expect(latest?.economy).toEqual({ currencies: { gems: 10 }, items: {}, upgrades: {} });
    });

    offJump();
    await vi.waitFor(() => expect(lastState()?.levels?.canJump).toBe(false));
  });

  it("handles jump-to-level, unlock-all, grant-currency, and reset-progress commands", async () => {
    sdk.levels.configure({
      levels: [
        { id: "lvl-1", name: "Start" },
        { id: "lvl-2", name: "Mid" },
        { id: "lvl-3", name: "Boss" },
      ],
    });
    await connect();
    await sdk.save.set("custom_best", 999);

    // Without a registered jump handler, jump-to-level fails cleanly and keeps level locked.
    const missingHandler = await runCommand("jump-no-handler", { type: "playtest.jumpToLevel", levelId: "lvl-3" });
    expect(missingHandler).toMatchObject({ ok: false, command: "playtest.jumpToLevel", error: { code: "NOT_SUPPORTED" } });
    await expect(sdk.levels.get("lvl-3")).resolves.toMatchObject({ status: "locked" });

    const jumped: string[] = [];
    const unlockedAll = vi.fn();
    const granted: Array<{ currency: string; amount: number; balance: number }> = [];
    const resets: string[] = [];

    sdk.playtest.register({
      onJumpToLevel: async (levelId) => {
        jumped.push(levelId);
        await sdk.levels.start(levelId);
      },
      onUnlockAll: unlockedAll,
      onGrantCurrency: (grant) => {
        granted.push(grant);
      },
      onResetProgress: (scope) => {
        resets.push(scope);
      },
    });

    // Unknown level fails cleanly.
    const unknownLevel = await runCommand("jump-unknown", { type: "playtest.jumpToLevel", levelId: "does-not-exist" });
    expect(unknownLevel).toMatchObject({ ok: false, error: { code: "UNKNOWN_LEVEL" } });

    // Jump to locked level unlocks it, invokes handler, and allows starting/completing.
    const jumpOk = await runCommand("jump-3", { type: "playtest.jumpToLevel", levelId: "lvl-3" });
    expect(jumped).toEqual(["lvl-3"]);
    expect(jumpOk.ok).toBe(true);
    if (jumpOk.ok) {
      expect(jumpOk.state?.levels?.activeLevelId).toBe("lvl-3");
      expect(jumpOk.state?.levels?.levels.find((l) => l.id === "lvl-3")).toMatchObject({ status: "unlocked", attempts: 1 });
    }
    await expect(sdk.levels.complete("lvl-3")).resolves.toMatchObject({ status: "completed" });

    // Unlock all unlocks remaining locked levels without clobbering completed levels.
    const unlockOk = await runCommand("unlock-all", { type: "playtest.unlockAll" });
    expect(unlockedAll).toHaveBeenCalledOnce();
    expect(unlockOk.ok).toBe(true);
    if (unlockOk.ok) {
      expect(unlockOk.state?.levels?.levels.map((l) => [l.id, l.status])).toEqual([
        ["lvl-1", "unlocked"],
        ["lvl-2", "unlocked"],
        ["lvl-3", "completed"],
      ]);
    }

    // Grant currency updates balance without emitting production analytics.
    const analyticsBefore = postedMessages().filter((m) => m.type === "sdk.request" && m.method === "analytics.track").length;
    const grantOk = await runCommand("grant-coins", { type: "playtest.grantCurrency", currency: "coins", amount: 250 });
    const analyticsAfter = postedMessages().filter((m) => m.type === "sdk.request" && m.method === "analytics.track").length;
    expect(analyticsAfter).toBe(analyticsBefore);
    expect(granted).toEqual([{ currency: "coins", amount: 250, balance: 250 }]);
    expect(grantOk.ok).toBe(true);
    if (grantOk.ok) {
      expect(grantOk.state?.economy?.currencies).toEqual({ coins: 250 });
    }

    // Scoped reset (economy only) keeps levels and custom saves intact.
    const resetEconomy = await runCommand("reset-economy", { type: "playtest.resetProgress", scope: "economy" });
    expect(resetEconomy.ok).toBe(true);
    expect(resets).toEqual(["economy"]);
    await expect(sdk.economy.getState()).resolves.toEqual({ currencies: {}, items: {}, upgrades: {} });
    await expect(sdk.levels.get("lvl-3")).resolves.toMatchObject({ status: "completed" });
    await expect(sdk.save.get("custom_best")).resolves.toBe(999);

    // Full reset clears levels, overrides, economy, and custom saves.
    const resetAll = await runCommand("reset-all", { type: "playtest.resetProgress" });
    expect(resetAll.ok).toBe(true);
    expect(resets).toEqual(["economy", "all"]);
    await expect(sdk.levels.get("lvl-1")).resolves.toMatchObject({ status: "unlocked", attempts: 0 });
    await expect(sdk.levels.get("lvl-2")).resolves.toMatchObject({ status: "locked", attempts: 0 });
    await expect(sdk.levels.get("lvl-3")).resolves.toMatchObject({ status: "locked", attempts: 0 });
    await expect(sdk.save.get("custom_best")).resolves.toBeUndefined();

    // getState returns fresh snapshot on demand.
    const getState = await runCommand("get-state", { type: "playtest.getState" });
    expect(getState.ok).toBe(true);
    if (getState.ok) {
      expect(getState.state?.levels?.currentLevelId).toBe("lvl-1");
    }
  });

  it("reports handler failures cleanly and rejects untrusted playtest commands", async () => {
    sdk.levels.configure({ levels: [{ id: "lvl-1" }] });
    await connect();
    sdk.playtest.onJumpToLevel(() => {
      throw new Error("Scene load failed");
    });

    // Untrusted origin, source, or session are ignored.
    await sendCommand("bad-origin", { type: "playtest.jumpToLevel", levelId: "lvl-1" }, { origin: "https://evil.example" });
    await sendCommand("bad-source", { type: "playtest.jumpToLevel", levelId: "lvl-1" }, { source: frame });
    await sendCommand("bad-session", { type: "playtest.jumpToLevel", levelId: "lvl-1" }, { sessionId: "other-session" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resultMessages()).toEqual([]);

    // Throwing handler returns structured error instead of crashing.
    const failed = await runCommand("jump-throws", { type: "playtest.jumpToLevel", levelId: "lvl-1" });
    expect(failed).toMatchObject({
      ok: false,
      command: "playtest.jumpToLevel",
      error: { code: "PLAYTEST_COMMAND_FAILED", message: "Scene load failed" },
    });
  });

  it("supports procedural and daily level snapshots in playtest state", async () => {
    await connect();

    // Procedural mode
    sdk.levels.configure();
    await sdk.levels.complete("1");
    await sdk.levels.start("2");
    const procState = await sdk.playtest.getState();
    expect(procState.levels).toMatchObject({
      mode: "sequential",
      procedural: true,
      currentLevelId: "2",
      activeLevelId: "2",
      levels: [
        { id: "1", status: "completed", attempts: 0 },
        { id: "2", status: "unlocked", attempts: 1 },
      ],
    });

    // Daily mode
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    sdk.levels.configure({ mode: "daily" });
    await sdk.levels.complete("2026-06-14");
    const dailyState = await sdk.playtest.getState();
    expect(dailyState.levels).toMatchObject({
      mode: "daily",
      procedural: false,
      currentLevelId: "2026-06-15",
      levels: [
        { id: "2026-06-15", status: "unlocked", attempts: 0 },
        { id: "2026-06-14", status: "completed", attempts: 0 },
      ],
    });
  });
});
