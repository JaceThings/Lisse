/** @jsx createElement */
// @vitest-environment happy-dom
//
// A later commit can put a new DOM node behind the same ref: `as` changes tag,
// a wrapper appears around the element, or a conditionally rendered element
// mounts after the hook already ran.
import { act, createElement, createRoot, useRef, type Root } from "octane";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installHarness,
  uninstallHarness,
  type RuntimeHarness,
} from "../../core/__tests__/harness/runtime-harness.ts";
import { SmoothCorners } from "../src/smooth-corners.js";
import { useSmoothCorners } from "../src/use-smooth-corners.js";

type RefObject<T> = { current: T };

const corners = { radius: 16, smoothing: 0.6 };
const sized = { width: "200px", height: "80px", boxSizing: "border-box" } as const;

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

function stubLayout(el: HTMLElement, width: number, height: number): void {
  Object.defineProperty(el, "offsetWidth", { value: width, configurable: true });
  Object.defineProperty(el, "offsetHeight", { value: height, configurable: true });
}

describe("element swap", () => {
  it("clips the new element when `as` changes", () => {
    act(() => {
      root.render(<SmoothCorners as="div" autoEffects={false} corners={corners} />);
    });
    const div = container.querySelector("div")!;
    stubLayout(div, 200, 80);

    act(() => {
      root.render(
        <SmoothCorners as="section" autoEffects={false} corners={corners} style={sized} />,
      );
    });
    harness.flushRaf();

    const section = container.querySelector("section")!;
    expect(section.getAttribute("data-slot")).toBe("smooth-corners");
    expect(section.style.clipPath).not.toBe("");
  });

  it("moves to the new inner element when a wrapper appears", () => {
    act(() => {
      root.render(
        <SmoothCorners as="div" autoEffects={false} corners={corners} id="inner" style={sized} />,
      );
    });
    harness.flushRaf();
    const before = container.querySelector<HTMLElement>("#inner")!;
    expect(before.style.clipPath).not.toBe("");

    act(() => {
      root.render(
        <SmoothCorners
          as="div"
          autoEffects={false}
          corners={corners}
          id="inner"
          style={sized}
          innerBorder={{ width: 2, color: "#000", opacity: 1 }}
        />,
      );
    });
    harness.flushRaf();

    const inner = container.querySelector<HTMLElement>("#inner")!;
    const wrapper = inner.parentElement!;
    expect(wrapper).not.toBe(container);
    expect(inner.style.clipPath).not.toBe("");
    expect(wrapper.style.clipPath).toBe("");
    expect(wrapper.getAttribute("data-slot")).toBeNull();
    expect(wrapper.style.borderRadius).toBe("");
  });

  const HOOK_SLOT = Symbol.for("@lisse/octane:test:element-swap:hook");
  const REF_SLOT = Symbol.for("@lisse/octane:test:element-swap:ref");
  const SWAP_REF_SLOT = Symbol.for("@lisse/octane:test:element-swap:swap-ref");

  function LateElement(props: { show: boolean }) {
    const ref = useRef<HTMLDivElement | null>(null, REF_SLOT);
    useSmoothCorners(ref as RefObject<HTMLElement | null>, corners, { autoEffects: false }, HOOK_SLOT);
    return props.show ? <div ref={ref} style={sized} /> : null;
  }

  it("attaches an element that mounts after the hook", () => {
    act(() => root.render(<LateElement show={false} />));
    expect(harness.observerCount()).toBe(0);

    act(() => root.render(<LateElement show />));
    harness.flushRaf();
    const el = container.querySelector<HTMLElement>("div")!;
    expect(el.getAttribute("data-slot")).toBe("smooth-corners");
    expect(el.style.clipPath).not.toBe("");

    act(() => root.render(<LateElement show={false} />));
    expect(harness.observerCount()).toBe(0);
  });

  function SwapTarget(props: { active: "a" | "b" }) {
    const ref = useRef<HTMLDivElement | null>(null, SWAP_REF_SLOT);
    useSmoothCorners(ref as RefObject<HTMLElement | null>, corners, { autoEffects: false }, HOOK_SLOT);
    return (
      <div>
        <div id="a" ref={props.active === "a" ? ref : undefined} style={sized} />
        <div id="b" ref={props.active === "b" ? ref : undefined} style={sized} />
      </div>
    );
  }

  it("restores the old element when the ref moves to another live element", () => {
    act(() => root.render(<SwapTarget active="a" />));
    harness.flushRaf();
    const a = container.querySelector<HTMLElement>("#a")!;
    const b = container.querySelector<HTMLElement>("#b")!;
    expect(a.getAttribute("data-slot")).toBe("smooth-corners");
    expect(a.style.clipPath).not.toBe("");
    expect(b.style.clipPath).toBe("");

    act(() => root.render(<SwapTarget active="b" />));
    harness.flushRaf();
    expect(a.getAttribute("data-slot")).toBeNull();
    expect(a.style.clipPath).toBe("");
    expect(b.getAttribute("data-slot")).toBe("smooth-corners");
    expect(b.style.clipPath).not.toBe("");
  });
});
