// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { Jumby, jumby, type Levels, type LevelsOptions } from "./index";

async function local(gameId: string, options?: LevelsOptions) {
  const sdk = new Jumby();
  sdk.levels.configure(options);
  await sdk.initialize({ gameId });
  return sdk;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("levels", () => {
  it("exposes levels on the singleton and serializes attempts across instances for a procedural game", async () => {
    const singleton: Levels = jumby.levels;
    expect(typeof singleton.current).toBe("function");
    const { levels } = await local("procedural");
    const other = (await local("procedural")).levels;
    await expect(levels.current()).resolves.toBe("1");
    await expect(levels.get("2")).resolves.toEqual({ status: "locked", attempts: 0, completedAt: null });
    await expect(levels.complete("2")).rejects.toMatchObject({ code: "LEVEL_LOCKED" });
    await expect(levels.get("01")).rejects.toMatchObject({ code: "UNKNOWN_LEVEL" });
    const attempts = await Promise.all([levels.start("1"), other.start("1")]);
    expect(attempts.map(({ attempts }) => attempts)).toEqual([1, 2]);
    await expect(levels.fail("1")).resolves.toBeUndefined();
    await expect(levels.current()).resolves.toBe("1");
    await expect(levels.complete("1")).resolves.toMatchObject({ status: "completed", attempts: 2 });
    await expect(other.current()).resolves.toBe("2");
    await other.complete("2");
    await expect(levels.current()).resolves.toBe("3");
  });

  it("keeps stable level IDs and preserves completed progress after additions, removals and reordering", async () => {
    vi.setSystemTime(new Date("2026-03-04T23:30:00Z"));
    const { levels, save } = await local("fixed", { levels: [{ id: "tutorial" }, { id: "__proto__" }] });
    await expect(levels.start("__proto__")).rejects.toMatchObject({ code: "LEVEL_LOCKED" });
    await levels.start("tutorial");
    await levels.complete("tutorial", { cleanRun: true });
    await expect(levels.current()).resolves.toBe("__proto__");
    await levels.complete("__proto__");
    await expect(levels.current()).resolves.toBeUndefined();
    levels.configure({ levels: [{ id: "__proto__" }, { id: "new" }] });
    await expect(levels.get("tutorial")).rejects.toMatchObject({ code: "UNKNOWN_LEVEL" });
    await expect(levels.current()).resolves.toBe("new");
    const next = (await local("fixed", { levels: [{ id: "new" }, { id: "tutorial" }, { id: "__proto__" }] })).levels;
    await expect(next.get("tutorial")).resolves.toEqual({
      status: "completed", attempts: 1, metrics: { cleanRun: true }, completedAt: "2026-03-04T23:30:00.000Z",
    });
    await expect(next.get("__proto__")).resolves.toMatchObject({ status: "completed" });
    await expect(save.get("_jumby_levels")).resolves.toMatchObject({ version: 1 });
    await expect((await local("other-game", { levels: [{ id: "tutorial" }] })).levels.get("tutorial"))
      .resolves.toMatchObject({ status: "unlocked", attempts: 0 });
  });

  it("requires the previous chapter and the explicit prerequisites before play", async () => {
    const { levels } = await local("chapters", { mode: "chapter", levels: [
      { id: "north", chapter: "intro" },
      { id: "final", chapter: "next", requires: ["side"] },
      { id: "south", chapter: "intro" },
      { id: "side", chapter: "next" },
    ] });
    await expect(levels.get("south")).resolves.toMatchObject({ status: "unlocked" });
    await levels.complete("north");
    await expect(levels.start("side")).rejects.toMatchObject({ code: "LEVEL_LOCKED" });
    await levels.complete("south");
    await expect(levels.current()).resolves.toBe("side");
    await expect(levels.complete("final")).rejects.toMatchObject({ code: "LEVEL_LOCKED" });
    await levels.complete("side");
    await expect(levels.current()).resolves.toBe("final");
  });

  it("supports branching open maps and requires explicit persistent grants in manual mode", async () => {
    const manifest = [{ id: "boss", requires: ["left", "right"] }, { id: "left" }, { id: "right" }];
    const { levels } = await local("branch", { mode: "open", levels: manifest });
    await expect(levels.current()).resolves.toBe("left");
    await expect(levels.unlock("boss")).rejects.toMatchObject({ code: "INVALID_LEVEL_MODE" });
    await levels.complete("right");
    await expect(levels.start("boss")).rejects.toMatchObject({ code: "LEVEL_LOCKED" });
    await levels.complete("left");
    await expect(levels.current()).resolves.toBe("boss");

    const options: LevelsOptions = { mode: "manual", levels: manifest };
    const manual = (await local("manual", options)).levels;
    await expect(manual.current()).resolves.toBeUndefined();
    await expect(manual.unlock("boss")).resolves.toBe(false);
    await expect(manual.unlock("left")).resolves.toBe(true);
    await expect(manual.unlock("left")).resolves.toBe(false);
    await manual.start("left");
    await manual.saveCheckpoint("left", "resume");
    const reload = (await local("manual", options)).levels;
    await expect(reload.current()).resolves.toBe("left");
    await reload.complete("left");
    await reload.unlock("right");
    await reload.complete("right");
    await expect(reload.get("boss")).resolves.toMatchObject({ status: "locked" });
    await expect(reload.unlock("boss")).resolves.toBe(true);
    await expect(reload.current()).resolves.toBe("boss");
  });

  it("stores the best directed numeric metrics and the latest other JSON metrics", async () => {
    vi.setSystemTime(new Date("2026-03-04T01:00:00Z"));
    const { levels } = await local("metrics", { metrics: { score: "higher", duration: "lower" } });
    await expect(levels.complete("1", { score: "high" })).rejects.toMatchObject({ code: "INVALID_LEVEL_METRICS" });
    await expect(levels.complete("1", { score: Infinity })).rejects.toMatchObject({ code: "INVALID_LEVEL_METRICS" });
    const first = await levels.complete("1", { score: 7, duration: 5, badges: ["clean"], optional: true });
    vi.setSystemTime(new Date("2026-03-05T01:00:00Z"));
    const replay = await levels.complete("1", { score: 6, duration: 3, badges: [] });
    expect(replay.completedAt).toBe(first.completedAt);
    expect(replay.metrics).toEqual({ score: 7, duration: 3, badges: [], optional: true });
    await expect(levels.complete("1", { score: 8, duration: 4 })).resolves.toMatchObject({
      metrics: { score: 8, duration: 3 },
    });
  });

  it("persists and clears checkpoints without exposing them in the level record", async () => {
    const { levels } = await local("checkpoints");
    await expect(levels.saveCheckpoint("2", null)).rejects.toMatchObject({ code: "LEVEL_LOCKED" });
    await expect(levels.saveCheckpoint("1", NaN)).rejects.toMatchObject({ code: "INVALID_LEVEL_CHECKPOINT" });
    const checkpoint = { cursor: [2, 3] };
    const write = levels.saveCheckpoint("1", checkpoint);
    checkpoint.cursor.push(4);
    await write;
    const reload = (await local("checkpoints")).levels;
    await reload.start("1");
    await reload.fail("1");
    await expect(reload.getCheckpoint("1")).resolves.toEqual({ cursor: [2, 3] });
    await expect(reload.get("1")).resolves.toEqual({ status: "unlocked", completedAt: null, attempts: 1 });
    await reload.clearCheckpoint("1");
    await expect(reload.getCheckpoint("1")).resolves.toBeUndefined();
    await reload.saveCheckpoint("1", null);
    await expect(reload.getCheckpoint("1")).resolves.toBeNull();
    await reload.complete("1");
    await expect(reload.getCheckpoint("1")).resolves.toBeUndefined();
  });

  it("uses UTC days, expires missed streaks, and keeps archives out of live streaks", async () => {
    const { levels } = await local("daily", { mode: "daily" });
    vi.setSystemTime(new Date("2024-02-29T23:59:59Z"));
    await expect(levels.current()).resolves.toBe("2024-02-29");
    await expect(levels.start("2024-03-01")).rejects.toMatchObject({ code: "UNKNOWN_LEVEL" });
    await expect(levels.get("2024-02-30")).rejects.toMatchObject({ code: "UNKNOWN_LEVEL" });
    await expect(levels.getStreak()).resolves.toEqual({ currentStreak: 0, bestStreak: 0 });
    await levels.complete("2024-02-28");
    await expect(levels.getStreak()).resolves.toEqual({ currentStreak: 0, bestStreak: 0 });
    await levels.complete("2024-02-29");
    await levels.complete("2024-02-29");
    await expect(levels.getStreak()).resolves.toEqual({ currentStreak: 1, bestStreak: 1 });
    vi.setSystemTime(new Date("2024-03-01T00:00:00Z"));
    const reload = (await local("daily", { mode: "daily" })).levels;
    await expect(reload.current()).resolves.toBe("2024-03-01");
    await expect(reload.getStreak()).resolves.toEqual({ currentStreak: 1, bestStreak: 1 });
    await reload.complete("2024-03-01");
    await expect(reload.getStreak()).resolves.toEqual({ currentStreak: 2, bestStreak: 2 });
    vi.setSystemTime(new Date("2024-03-03T00:00:00Z"));
    await expect(reload.getStreak()).resolves.toEqual({ currentStreak: 0, bestStreak: 2 });
    await reload.complete("2024-03-02");
    await reload.complete("2024-03-03");
    await expect(reload.getStreak()).resolves.toEqual({ currentStreak: 1, bestStreak: 2 });
  });

  it("does not grant rewarded actions in standalone mode and does not rewrite unrecognized saves", async () => {
    const { levels, save } = await local("no-rewards");
    await expect(levels.unlockHint("1")).resolves.toBe(false);
    await expect(levels.skip("1")).resolves.toBe(false);
    await expect(levels.current()).resolves.toBe("1");
    await save.set("_jumby_levels", { version: 2, levels: {} });
    await expect(levels.complete("1")).rejects.toMatchObject({ code: "INVALID_LEVELS_STATE" });
    await expect(save.get("_jumby_levels")).resolves.toEqual({ version: 2, levels: {} });
  });
});
