// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, defineComponent, h, ref, nextTick, Transition, type App } from "vue";
import {
  installHarness,
  uninstallHarness,
  type RuntimeHarness,
} from "../../core/__tests__/harness/runtime-harness.ts";
import { SmoothCorners } from "../src/smooth-corners.js";
import { useSmoothCorners } from "../src/use-smooth-corners.js";

let container: HTMLDivElement;
let h_: RuntimeHarness;
const apps: App[] = [];

beforeEach(() => {
  h_ = installHarness();
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  while (apps.length > 0) apps.pop()?.unmount();
  container.remove();
  uninstallHarness();
});

function mount(render: () => unknown): App {
  const app = createApp({ render });
  app.mount(container);
  apps.push(app);
  return app;
}

function getInner(): HTMLElement {
  const el = container.querySelector<HTMLElement>("[data-slot='smooth-corners']");
  if (!el) throw new Error("inner data-slot element not found");
  return el;
}

function stubLayout(el: HTMLElement, width = 200, height = 100): void {
  Object.defineProperty(el, "offsetWidth", { value: width, configurable: true });
  Object.defineProperty(el, "offsetHeight", { value: height, configurable: true });
}

describe("Vue adapter — runtime harness", () => {
  it("batches multiple resize entries into one rAF flush", () => {
    mount(() => h(SmoothCorners, { as: "div", autoEffects: false, corners: { radius: 16 } }));
    const el = getInner();
    stubLayout(el);

    h_.deliverResize(el, 200, 100);
    h_.deliverResize(el, 250, 120);
    h_.deliverResize(el, 300, 140);

    expect(h_.pendingRafCount()).toBeLessThanOrEqual(1);
    h_.flushRaf();
    expect(h_.pendingRafCount()).toBe(0);
    expect(el.style.clipPath).not.toBe("");
  });

  it("updates the clip-path style when the radius prop changes", async () => {
    const radius = ref(8);
    mount(() => h(SmoothCorners, { as: "div", autoEffects: false, corners: { radius: radius.value } }));
    const el = getInner();
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();
    const dBefore = el.style.clipPath;

    radius.value = 32;
    // Vue flushes reactive updates in a microtask; flush rAF after.
    await Promise.resolve();
    h_.flushRaf();
    const dAfter = el.style.clipPath;

    expect(dBefore).not.toBe("");
    expect(dAfter).not.toBe("");
    expect(dAfter).not.toBe(dBefore);
  });

  it("handles effects prop changes without crashing", async () => {
    const withBorder = ref(false);
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        autoEffects: false,
        corners: { radius: 12 },
        innerBorder: withBorder.value ? { width: 2, color: "#000", opacity: 1 } : undefined,
      }),
    );
    const el = getInner();
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();
    expect(el.style.clipPath).not.toBe("");

    withBorder.value = true;
    await Promise.resolve();
    // Re-acquire and re-stub: enabling innerBorder may wrap in a fresh
    // DOM node, losing the offset stubs on the original element.
    const after = getInner();
    stubLayout(after);
    h_.deliverResize(after);
    h_.flushRaf();
    expect(after.style.clipPath).not.toBe("");
    expect(after.getAttribute("data-slot")).toBe("smooth-corners");
  });

  it("releases the observer when the last subscriber unmounts", () => {
    const app = mount(() =>
      h(SmoothCorners, { as: "div", autoEffects: false, corners: { radius: 12 } }),
    );
    const el = getInner();
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();
    expect(h_.isObserved(el)).toBe(true);

    app.unmount();
    apps.splice(apps.indexOf(app), 1);
    expect(h_.isObserved(el)).toBe(false);
  });

  it("does not double-subscribe on re-render", async () => {
    const radius = ref(12);
    mount(() => h(SmoothCorners, { as: "div", autoEffects: false, corners: { radius: radius.value } }));
    const el = getInner();
    const observersAfterMount = h_.observerCount();
    expect(observersAfterMount).toBeGreaterThanOrEqual(1);

    radius.value = 16;
    await Promise.resolve();
    radius.value = 20;
    await Promise.resolve();

    expect(h_.observerCount()).toBe(observersAfterMount);
    expect(h_.isObserved(el)).toBe(true);
  });

  it("keeps the clip-path across a re-render that never changed the element", async () => {
    const cls = ref("a");
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        autoEffects: false,
        corners: { radius: 16 },
        class: cls.value,
      }),
    );
    const el = getInner();
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();
    const clipped = el.style.clipPath;
    expect(clipped).not.toBe("");

    // Vue hands the vnode a freshly normalized `ref` every render, so the
    // template ref churns even though the element is the same. Re-attaching
    // there would strip the clip-path until the next observer tick.
    cls.value = "b";
    await nextTick();
    expect(el.getAttribute("class")).toBe("b");
    expect(el.style.clipPath).toBe(clipped);
    expect(el.getAttribute("data-state")).toBe("ready");
    expect(h_.isObserved(el)).toBe(true);
  });
});

describe("Vue adapter — leave transition teardown", () => {
  it("keeps the clip until a leave transition ends", async () => {
    const show = ref(true);
    let finish: (() => void) | undefined;
    mount(() =>
      h(
        Transition,
        { css: false, onLeave: (_el, done) => { finish = done; } },
        () =>
          show.value
            ? h(SmoothCorners, {
                as: "div",
                autoEffects: false,
                corners: { radius: 16 },
                outerBorder: { width: 3, color: "rgb(255, 0, 0)", opacity: 1 },
              })
            : null,
      ),
    );
    const el = getInner();
    stubLayout(el, 200, 100);
    h_.deliverResize(el, 200, 100);
    h_.flushRaf();
    expect(el.style.clipPath).not.toBe("");

    show.value = false;
    await nextTick();
    expect(el.isConnected).toBe(true);
    expect(el.style.clipPath).not.toBe("");
    expect(container.querySelector("svg")).not.toBeNull();

    finish?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(el.isConnected).toBe(false);
  });

  it("releases an outside element as soon as the component unmounts", () => {
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    stubLayout(outside, 200, 100);
    const Outside = defineComponent({
      setup() {
        const el = ref<HTMLElement | null>(null);
        el.value = outside;
        useSmoothCorners(el, { radius: 16 }, { autoEffects: false });
        return () => null;
      },
    });
    const app = createApp({ render: () => h(Outside) });
    app.mount(container);
    h_.deliverResize(outside, 200, 100);
    h_.flushRaf();
    expect(outside.style.clipPath).not.toBe("");

    app.unmount();
    expect(outside.style.clipPath).toBe("");
    outside.remove();
  });
});

describe("Vue adapter — inline style rewrites", () => {
  const sized = { width: "100px", height: "50px", boxSizing: "border-box" as const };

  it("keeps an inline border stripped across a re-render", async () => {
    const cls = ref("a");
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        corners: { radius: 16 },
        class: cls.value,
        style: {
          ...sized,
          border: "4px solid rgb(255, 0, 0)",
          padding: "10px",
          boxShadow: "0 2px 4px rgb(0,0,0)",
        },
      }),
    );
    const el = getInner();
    stubLayout(el, 100, 50);
    h_.deliverResize(el, 100, 50);
    h_.flushRaf();

    expect(parseFloat(el.style.borderTopWidth)).toBe(0);
    expect(el.style.boxShadow).toBe("none");
    expect(el.style.paddingTop).toBe("14px");
    const strippedBorder = el.style.border;

    cls.value = "b";
    await nextTick();
    expect(el.getAttribute("class")).toBe("b");
    expect(parseFloat(el.style.borderTopWidth)).toBe(0);
    expect(el.style.boxShadow).toBe("none");
    expect(el.style.paddingTop).toBe("14px");
    expect(el.style.border).toBe(strippedBorder);

    cls.value = "c";
    await nextTick();
    expect(el.style.border).toBe(strippedBorder);
    expect(el.style.boxShadow).toBe("none");
    expect(el.style.paddingTop).toBe("14px");
  });

  it("follows an inline padding change without losing the border's share", async () => {
    const padding = ref("10px");
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        corners: { radius: 16 },
        style: { ...sized, border: "4px solid rgb(255, 0, 0)", padding: padding.value },
      }),
    );
    const el = getInner();
    stubLayout(el, 100, 50);
    h_.deliverResize(el, 100, 50);
    h_.flushRaf();
    expect(el.style.paddingTop).toBe("14px");

    padding.value = "20px";
    await nextTick();
    expect(parseFloat(el.style.borderTopWidth)).toBe(0);
    expect(el.style.paddingTop).toBe("24px");
  });

  it("strips the border when autoEffects turns on", async () => {
    const auto = ref(false);
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        autoEffects: auto.value,
        corners: { radius: 16 },
        innerShadow: { offsetX: 0, offsetY: 2, blur: 4, spread: 0, color: "#000", opacity: 1 },
        style: {
          ...sized,
          border: "2px solid rgb(255, 0, 0)",
          padding: "5px",
        },
      }),
    );
    const el = getInner();
    stubLayout(el, 100, 50);
    h_.deliverResize(el, 100, 50);
    h_.flushRaf();

    auto.value = true;
    await nextTick();

    expect(parseFloat(el.style.borderTopWidth)).toBe(0);
    expect(el.style.paddingTop).toBe("7px");
  });

  it("keeps the clip-path when a string style is rewritten", async () => {
    const color = ref("red");
    const Plain = defineComponent({
      setup() {
        const el = ref<HTMLElement | null>(null);
        useSmoothCorners(el, { radius: 16 });
        return () =>
          h("div", {
            ref: el,
            style: "width:100px;height:50px;box-sizing:border-box;color:" + color.value,
          });
      },
    });
    mount(() => h(Plain));
    const el = getInner();
    stubLayout(el, 100, 50);
    h_.deliverResize(el, 100, 50);
    h_.flushRaf();
    expect(el.style.clipPath).not.toBe("");

    color.value = "blue";
    await nextTick();
    expect(el.style.color).toBe("blue");
    expect(el.style.clipPath).not.toBe("");
  });
});

describe("Vue adapter — SSR border-radius fallback teardown", () => {
  it("clears the fallback once the clip-path lands, but not before", () => {
    mount(() => h(SmoothCorners, { as: "div", autoEffects: false, corners: { radius: 16 } }));
    const el = getInner();

    // Pre-clip: fallback present so corners look rounded.
    expect(el.style.borderRadius).toBe("16px");

    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();

    expect(el.style.clipPath).not.toBe("");
    expect(el.style.borderRadius).toBe("");
  });

  it("keeps the fallback cleared across an unrelated re-render", async () => {
    const cls = ref("a");
    mount(() =>
      h(SmoothCorners, { as: "div", autoEffects: false, corners: { radius: 16 }, class: cls.value }),
    );
    const el = getInner();
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();
    expect(el.style.borderRadius).toBe("");

    // Vue re-patches every inline style key on re-render; the fallback must not
    // come back (the component drops the binding once the clip-path is applied).
    cls.value = "b";
    await nextTick();
    expect(el.getAttribute("class")).toBe("b");
    expect(el.style.borderRadius).toBe("");
  });

  it("leaves a user-supplied border-radius untouched", () => {
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        autoEffects: false,
        corners: { radius: 16 },
        style: { borderRadius: "4px" },
      }),
    );
    const el = getInner();
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();

    expect(el.style.clipPath).not.toBe("");
    expect(el.style.borderRadius).toBe("4px");
  });

  it("leaves a user-supplied per-corner radius untouched", () => {
    mount(() =>
      h(SmoothCorners, {
        as: "div",
        autoEffects: false,
        corners: { radius: 16 },
        style: { borderTopLeftRadius: "8px" },
      }),
    );
    const el = getInner();
    // Clearing the shorthand would erase the longhand too, so the fallback must
    // never arm when only a per-corner radius is set.
    expect(el.style.borderRadius).toBe("");
    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();

    expect(el.style.clipPath).not.toBe("");
    expect(el.style.borderTopLeftRadius).toBe("8px");
  });

  it("leaves an asChild child's border-radius untouched", async () => {
    mount(() =>
      h(
        SmoothCorners,
        { asChild: true, autoEffects: false, corners: { radius: 16 } },
        () => h("div", { style: { borderRadius: "4px" } }),
      ),
    );
    const el = getInner();
    // The child's radius is what paints pre-clip; the fallback must not
    // override it (Slot merges the parent's style last).
    expect(el.style.borderRadius).toBe("4px");

    stubLayout(el);
    h_.deliverResize(el);
    h_.flushRaf();
    await nextTick();

    expect(el.style.borderRadius).toBe("4px");
  });
});
