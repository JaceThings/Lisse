// @vitest-environment happy-dom
//
// React can replace the DOM node behind the same ref on a later commit: `as`
// changes tag, a wrapper appears around the element, or a conditionally
// rendered element mounts after the hook already ran.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act, StrictMode, useRef, type CSSProperties, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  installHarness,
  uninstallHarness,
  type RuntimeHarness,
} from "../../core/__tests__/harness/runtime-harness.ts";
import { SmoothCorners } from "../src/smooth-corners.js";
import { useSmoothCorners } from "../src/use-smooth-corners.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let h: RuntimeHarness;

beforeEach(() => {
  h = installHarness();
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

const corners = { radius: 16, smoothing: 0.6 };
const sized: CSSProperties = { width: "200px", height: "80px", boxSizing: "border-box" };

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
    h.flushRaf();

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
    h.flushRaf();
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
    h.flushRaf();

    const inner = container.querySelector<HTMLElement>("#inner")!;
    const wrapper = inner.parentElement!;
    expect(wrapper).not.toBe(container);
    expect(inner.style.clipPath).not.toBe("");
    expect(wrapper.style.clipPath).toBe("");
    expect(wrapper.getAttribute("data-slot")).toBeNull();
    expect(wrapper.style.borderRadius).toBe("");
  });

  function LateElement({ show }: { show: boolean }) {
    const ref = useRef<HTMLDivElement | null>(null);
    useSmoothCorners(ref as RefObject<HTMLElement | null>, corners, { autoEffects: false });
    return show ? <div ref={ref} style={sized} /> : null;
  }

  it("attaches an element that mounts after the hook", () => {
    act(() => {
      root.render(<LateElement show={false} />);
    });
    expect(h.observerCount()).toBe(0);

    act(() => {
      root.render(<LateElement show />);
    });
    h.flushRaf();
    const el = container.querySelector<HTMLElement>("div")!;
    expect(el.getAttribute("data-slot")).toBe("smooth-corners");
    expect(el.style.clipPath).not.toBe("");

    act(() => {
      root.render(<LateElement show={false} />);
    });
    expect(h.observerCount()).toBe(0);
  });

  function SwapTarget({ active }: { active: "a" | "b" }) {
    const ref = useRef<HTMLDivElement | null>(null);
    useSmoothCorners(ref as RefObject<HTMLElement | null>, corners, { autoEffects: false });
    return (
      <div>
        <div id="a" ref={active === "a" ? ref : undefined} style={sized} />
        <div id="b" ref={active === "b" ? ref : undefined} style={sized} />
      </div>
    );
  }

  it("restores the old element when the ref moves to another live element", () => {
    act(() => {
      root.render(<SwapTarget active="a" />);
    });
    h.flushRaf();
    const a = container.querySelector<HTMLElement>("#a")!;
    const b = container.querySelector<HTMLElement>("#b")!;
    expect(a.getAttribute("data-slot")).toBe("smooth-corners");
    expect(a.style.clipPath).not.toBe("");
    expect(b.style.clipPath).toBe("");

    act(() => {
      root.render(<SwapTarget active="b" />);
    });
    h.flushRaf();
    expect(a.getAttribute("data-slot")).toBeNull();
    expect(a.style.clipPath).toBe("");
    expect(b.getAttribute("data-slot")).toBe("smooth-corners");
    expect(b.style.clipPath).not.toBe("");
  });

  it("ends attached exactly once under StrictMode", () => {
    const local = document.createElement("div");
    document.body.appendChild(local);
    const localRoot = createRoot(local);

    act(() => {
      localRoot.render(
        <StrictMode>
          <SmoothCorners
            as="div"
            autoEffects={false}
            corners={corners}
            innerBorder={{ width: 2, color: "#000", opacity: 1 }}
            style={sized}
          />
        </StrictMode>,
      );
    });
    h.flushRaf();

    const inner = local.querySelector<HTMLElement>("[data-slot='smooth-corners']")!;
    const wrapper = inner.parentElement!;
    expect(wrapper.querySelectorAll(":scope > svg")).toHaveLength(1);
    expect(inner.style.clipPath).not.toBe("");

    act(() => {
      localRoot.unmount();
    });
    expect(h.observerCount()).toBe(0);
    local.remove();
  });
});
