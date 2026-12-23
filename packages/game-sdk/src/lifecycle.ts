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
const scrollableOverflow = new Set(["auto", "scroll", "overlay"]);

function canScrollBy(offset: number, clientSize: number, scrollSize: number, delta: number): boolean {
  if (delta === 0 || scrollSize - clientSize <= 1) return false;
  if (delta < 0) return offset > 0;
  return offset + clientSize < scrollSize - 1;
}

function elementCanScroll(element: Element, deltaX: number, deltaY: number): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const style = view.getComputedStyle(element);
  const overflowX = style.overflowX || style.overflow;
  const overflowY = style.overflowY || style.overflow;
  const vertical = deltaY !== 0 && scrollableOverflow.has(overflowY)
    && canScrollBy(element.scrollTop, element.clientHeight, element.scrollHeight, deltaY);
  const horizontal = deltaX !== 0 && scrollableOverflow.has(overflowX)
    && canScrollBy(element.scrollLeft, element.clientWidth, element.scrollWidth, deltaX);
  return vertical || horizontal;
}

function innerTargetCanScroll(event: WheelEvent, frame: Window): boolean {
  const doc = frame.document;
  const path = event.composedPath();
  const nodes = path.length > 0 ? path : [event.target];
  for (const node of nodes) {
    if (node === doc || node === doc.documentElement || node === doc.body || node === frame) break;
    if (node instanceof Element && elementCanScroll(node, event.deltaX, event.deltaY)) return true;
  }
  return false;
}

export function lockFrameScroll(frame: Window): () => void {
  const cancelWheel = (event: WheelEvent) => {
    if (event.ctrlKey || innerTargetCanScroll(event, frame)) return;
    event.preventDefault();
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
