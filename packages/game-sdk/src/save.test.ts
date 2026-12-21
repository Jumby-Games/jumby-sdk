// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { Jumby } from "./index";

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

it("times out a stalled save and expires queued work without running it", async () => {
  vi.useFakeTimers();
  const old = new Jumby();
  await old.initialize({ gameId: "save-deadline" });
  await old.save.set("old", "original");

  let resume!: (value: string) => void;
  const migration = new Promise<string>((resolve) => { resume = resolve; });
  const migrate = vi.fn(() => migration);
  const sdk = new Jumby();
  await sdk.initialize({ gameId: "save-deadline", save: { schemaVersion: 2, migrate } });
  const stalled = expect(sdk.save.get("old")).rejects.toMatchObject({ code: "TIMEOUT" });
  const expired = expect(sdk.save.set("queued", "must not write")).rejects.toMatchObject({ code: "TIMEOUT" });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(migrate).toHaveBeenCalledOnce();

  const checkpoints = Promise.all([
    expect(sdk.levels.saveCheckpoint("1", "first")).resolves.toBeUndefined(),
    expect(sdk.levels.saveCheckpoint("1", "latest")).resolves.toBeUndefined(),
  ]);
  const completed = sdk.levels.complete("1");
  await checkpoints;
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([stalled, expired]);
  await expect(completed).resolves.toMatchObject({ status: "completed" });
  await expect(sdk.levels.getCheckpoint("1")).resolves.toBeUndefined();
  await expect(sdk.save.get("queued")).resolves.toBeUndefined();

  await sdk.save.set("old", "new");
  resume("late migration");
  await vi.advanceTimersByTimeAsync(0);
  await expect(sdk.save.get("old")).resolves.toBe("new");
});
