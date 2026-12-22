// @vitest-environment happy-dom
//
// A commit must batch the every-commit re-sync across mounted instances:
// measure every element first, then write every clip-path. Interleaving a
// read with the previous instance's clip-path write forces a style
// recalculation per element when a parent resize touches a long list.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { generatePath } from "@lisse/core";
import {
  installHarness,
  uninstallHarness,
} from "../../core/__tests__/harness/runtime-harness.ts";
import { SmoothCorners } from "../src/smooth-corners.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flushCommit = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installHarness();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  uninstallHarness();
});

function stubLayout(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, "offsetWidth", { value: width, configurable: true });
  Object.defineProperty(el, "offsetHeight", { value: height, configurable: true });
}

function instrument(elements: HTMLElement[]): { events: string[]; restore: () => void } {
  const events: string[] = [];
  const realComputedStyle = window.getComputedStyle.bind(window);
  const gcsSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
    const index = elements.indexOf(el as HTMLElement);
    if (index >= 0) events.push(`read:${index}`);
    return realComputedStyle(el, pseudo);
  });

  const restorers: Array<() => void> = [];
  elements.forEach((el, index) => {
    const style = el.style;
    const proto = Object.getPrototypeOf(style) as CSSStyleDeclaration;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "clipPath")!;
    Object.defineProperty(style, "clipPath", {
      configurable: true,
      get() {
        return descriptor.get!.call(style);
      },
      set(value: string) {
        events.push(`write:${index}`);
        descriptor.set!.call(style, value);
      },
    });
    restorers.push(() => {
      delete (style as unknown as Record<string, unknown>).clipPath;
    });
  });

  return {
    events,
    restore: () => {
      gcsSpy.mockRestore();
      for (const restore of restorers) restore();
    },
  };
}

describe("commit-time re-clip — batched reads", () => {
  it("reads every queued element before writing any clip-path", async () => {
    const corners = { radius: 12, smoothing: 0.6 };
    const items = [0, 1];

    const renderGrid = (tick: number) => (
      <div>
        {items.map((item) => (
          <SmoothCorners
            key={item}
            as="div"
            data-item={item}
            data-tick={tick}
            autoEffects={false}
            corners={corners}
          />
        ))}
      </div>
    );

    act(() => {
      root.render(renderGrid(0));
    });
    await flushCommit();

    const squares = [...container.querySelectorAll<HTMLElement>("[data-slot='smooth-corners']")];
    expect(squares).toHaveLength(2);
    squares.forEach((el) => stubLayout(el, 160, 48));

    // Establish the first clip at the original size.
    act(() => {
      root.render(renderGrid(1));
    });
    await flushCommit();
    expect(squares.every((el) => el.style.clipPath !== "")).toBe(true);

    // Change every element's size in one commit. All measurements must happen
    // before the first clip-path write so the browser computes style once.
    squares.forEach((el) => stubLayout(el, 240, 48));
    const { events, restore } = instrument(squares);
    try {
      act(() => {
        root.render(renderGrid(2));
      });
      await flushCommit();
    } finally {
      restore();
    }

    expect(events).toEqual(["read:0", "read:1", "write:0", "write:1"]);
    expect(squares.map((el) => el.style.clipPath)).toEqual([
      `path("${generatePath(240, 48, corners)}")`,
      `path("${generatePath(240, 48, corners)}")`,
    ]);
  });
});
