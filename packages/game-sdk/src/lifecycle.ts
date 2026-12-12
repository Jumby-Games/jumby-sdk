import type { GameLifecycleEvent } from "@jumby/protocol";
import { JumbyError } from "./error";

type State = "loading" | "ready" | "running" | "paused" | "over";
type Signal = Exclude<GameLifecycleEvent["type"], "game.error">;

const transitions: Record<Signal, Partial<Record<State, State>>> = {
  "game.ready": { loading: "ready" },
  "game.start": { ready: "running" },
  "game.pause": { running: "paused" },
  "game.resume": { paused: "running" },
  "game.over": { running: "over", paused: "over" },
  "game.restart": { over: "running" },
};

export class Lifecycle {
  #state: State = "loading";
  #last?: GameLifecycleEvent["type"];

  advance(event: GameLifecycleEvent, send: () => void): void {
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
