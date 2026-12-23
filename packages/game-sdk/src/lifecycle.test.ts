// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { lockFrameScroll } from "./lifecycle";

function mockBox(element: HTMLElement, box: {
  clientHeight: number;
  scrollHeight: number;
  scrollTop?: number;
  clientWidth?: number;
  scrollWidth?: number;
  scrollLeft?: number;
}) {
  Object.defineProperties(element, {
    clientHeight: { configurable: true, value: box.clientHeight },
    scrollHeight: { configurable: true, value: box.scrollHeight },
    scrollTop: { configurable: true, writable: true, value: box.scrollTop ?? 0 },
    clientWidth: { configurable: true, value: box.clientWidth ?? box.clientHeight },
    scrollWidth: { configurable: true, value: box.scrollWidth ?? box.clientWidth ?? box.clientHeight },
    scrollLeft: { configurable: true, writable: true, value: box.scrollLeft ?? 0 },
  });
}

function wheelOn(target: EventTarget, init: WheelEventInit = {}) {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40, ...init });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("lockFrameScroll", () => {
  let unlock: (() => void) | undefined;

  afterEach(() => {
    unlock?.();
    unlock = undefined;
    document.body.replaceChildren();
    document.documentElement.style.overflow = "";
    document.body.style.overflow = "";
  });

  it("lets an inner overflow panel keep a wheel scroll and still locks the page otherwise", () => {
    document.documentElement.style.overflow = "auto";
    document.body.style.overflow = "auto";
    mockBox(document.documentElement, { clientHeight: 400, scrollHeight: 1200 });
    mockBox(document.body, { clientHeight: 400, scrollHeight: 1200 });

    const panel = document.createElement("div");
    panel.style.overflow = "auto";
    mockBox(panel, { clientHeight: 120, scrollHeight: 480 });
    const item = document.createElement("button");
    item.textContent = "Past ladder";
    panel.append(item);
    document.body.append(panel);

    unlock = lockFrameScroll(window);

    expect(wheelOn(item, { deltaY: 80 })).toBe(false);
    expect(wheelOn(panel, { deltaY: 80 })).toBe(false);

    panel.scrollTop = 360;
    expect(wheelOn(item, { deltaY: 80 })).toBe(true);
    expect(wheelOn(item, { deltaY: -80 })).toBe(false);

    expect(wheelOn(document.body, { deltaY: 80 })).toBe(true);
    expect(wheelOn(document.documentElement, { deltaY: 80 })).toBe(true);
    expect(wheelOn(item, { deltaY: 80, ctrlKey: true })).toBe(false);
  });

  it("keeps Space and arrow cancellation except on editable controls", () => {
    unlock = lockFrameScroll(window);
    const blocked = (target: EventTarget, key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const input = document.createElement("input");
    document.body.append(input);
    expect(blocked(document.body, " ")).toBe(true);
    expect(blocked(document.body, "ArrowDown")).toBe(true);
    expect(blocked(input, " ")).toBe(false);
  });
});
