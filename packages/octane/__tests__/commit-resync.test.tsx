/** @jsx createElement */
// @vitest-environment happy-dom
//
// A size change must re-clip at commit time, without waiting for the resize
// observer's next frame.
import { act, createElement, createRoot, useRef, type Root } from "octane";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generatePath } from "@lisse/core";
import {
  installHarness,
  uninstallHarness,
  type RuntimeHarness,
} from "../../core/__tests__/harness/runtime-harness.ts";
import { SmoothCorners } from "../src/smooth-corners.js";
import { useSmoothCorners } from "../src/use-smooth-corners.js";
import { readClipPathD, stubLayout } from "./helpers.js";

let container: HTMLDivElement;
let root: Root;
let harness: RuntimeHarness;

beforeEach(() => {
  harness = installHarness();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  uninstallHarness();
});

describe("commit-time re-clip (no resize observer involved)", () => {
  it("tracks a size change across re-renders without a resize delivery", () => {
    const corners = { radius: 16, smoothing: 0.6 };

    act(() => {
      root.render(<SmoothCorners as="div" autoEffects={false} corners={corners} />);
    });
    const el = container.querySelector<HTMLElement>("[data-slot='smooth-corners']")!;

    stubLayout(el, 200, 80);
    act(() => {
      root.render(
        <SmoothCorners as="div" autoEffects={false} corners={corners} data-tick="1" />,
      );
    });
    expect(readClipPathD(container)).toBe(generatePath(200, 80, corners));

    stubLayout(el, 300, 80);
    act(() => {
      root.render(
        <SmoothCorners as="div" autoEffects={false} corners={corners} data-tick="2" />,
      );
    });
    expect(readClipPathD(container)).toBe(generatePath(300, 80, corners));
  });

  const STYLE_REF_SLOT = Symbol.for("@lisse/octane:test:style-replace:ref");
  const STYLE_HOOK_SLOT = Symbol.for("@lisse/octane:test:style-replace:hook");

  function StyleTarget(props: { color: string }) {
    const ref = useRef<HTMLDivElement | null>(null, STYLE_REF_SLOT);
    useSmoothCorners(
      ref as { current: HTMLElement | null },
      { radius: 16 },
      { autoEffects: true },
      STYLE_HOOK_SLOT,
    );
    return (
      <div
        ref={ref}
        style={`width:200px;height:80px;box-sizing:border-box;border:4px solid rgb(255,0,0);color:${props.color}`}
      />
    );
  }

  it("re-clips after a style string is replaced", () => {
    act(() => root.render(<StyleTarget color="red" />));
    const el = container.querySelector<HTMLElement>("div")!;
    expect(el.style.clipPath).not.toBe("");
    expect(parseFloat(el.style.borderTopWidth)).toBe(0);

    act(() => root.render(<StyleTarget color="blue" />));
    expect(el.style.color).toBe("blue");
    expect(el.style.clipPath).not.toBe("");
    expect(parseFloat(el.style.borderTopWidth)).toBe(0);
  });
});
