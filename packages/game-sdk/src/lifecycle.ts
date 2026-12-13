import type { GameLifecycleEvent } from "@jumby/protocol";
import { JumbyError } from "./error";

type State = "loading" | "ready" | "running" | "paused" | "over";
type LoadState = "idle" | "loading";
type RunSignal = "game.ready" | "game.start" | "game.pause" | "game.resume" | "game.over" | "game.restart";

const transitions: Record<RunSignal, Partial<Record<State, State>>> = {
  "game.ready": { loading: "ready" },
  "game.start": { ready: "running" },
  "game.pause": { running: "paused" },
  "game.resume": { paused: "running" },
  "game.over": { running: "over", paused: "over" },
  "game.restart": { over: "running" },
};

export class Lifecycle {
  #state: State = "loading";
  #loadState: LoadState = "idle";
  #last?: GameLifecycleEvent["type"];

  advance(event: GameLifecycleEvent, send: () => void): void {
    if (event.type === "game.loadingStart") {
      if (this.#loadState !== "idle") {
        throw new JumbyError("INVALID_LIFECYCLE", "Cannot report game.loadingStart while already loading.");
      }
      send();
      this.#loadState = "loading";
      this.#last = event.type;
      return;
    }
    if (event.type === "game.loadingProgress") {
      if (this.#loadState !== "loading") {
        throw new JumbyError("INVALID_LIFECYCLE", "Cannot report game.loadingProgress when not loading.");
      }
      send();
      this.#last = event.type;
      return;
    }
    if (event.type === "game.loadingFinished") {
      if (this.#loadState !== "loading") {
        throw new JumbyError("INVALID_LIFECYCLE", "Cannot report game.loadingFinished when not loading.");
      }
      send();
      this.#loadState = "idle";
      this.#last = event.type;
      return;
    }
    const next = event.type === "game.error" ? this.#state : transitions[event.type][this.#state];
    if (!next || this.#last === event.type) {
      throw new JumbyError("INVALID_LIFECYCLE", `Cannot report ${event.type} in the ${this.#state} state.`);
    }
    send();
    this.#state = next;
    this.#last = event.type;
  }
}

const scrollKeys = new Set([" ", "Spacebar", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

export function lockFrameScroll(frame: Window): () => void {
  const cancelWheel = (event: WheelEvent) => {
    if (!event.ctrlKey) event.preventDefault();
  };
  const cancelKey = (event: KeyboardEvent) => {
    if (!scrollKeys.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, select, button, [contenteditable]:not([contenteditable='false'])")) return;
    event.preventDefault();
  };
  frame.addEventListener("wheel", cancelWheel, { passive: false });
  frame.addEventListener("keydown", cancelKey);
  return () => {
    frame.removeEventListener("wheel", cancelWheel);
    frame.removeEventListener("keydown", cancelKey);
  };
}
