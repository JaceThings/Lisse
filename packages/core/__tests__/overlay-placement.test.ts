// @vitest-environment happy-dom
//
// Placement arithmetic against stubbed geometry — happy-dom does no layout.
// Painted pixels are covered by tests/browser-smoke/outer-border-direct.
import { describe, it, expect, beforeEach } from "vitest";
import { createSvgEffects } from "../src/svg-effects.js";
import { createDropShadow } from "../src/drop-shadow.js";
import { observeResize } from "../src/observe-resize.js";
import { installHarness, uninstallHarness } from "./harness/runtime-harness.ts";
import type { SmoothCornerOptions, EffectsConfig, ShadowConfig } from "../src/types.js";

const opts: SmoothCornerOptions = { radius: 16 };
const OUTER: EffectsConfig = { outerBorder: { width: 3, color: "#f00", opacity: 1 } };
const SHADOW: ShadowConfig = { offsetX: 0, offsetY: 0, blur: 4, spread: 0, color: "#000", opacity: 1 };

let anchor: HTMLElement;
let target: HTMLElement;

function stubRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }) {
  const full = {
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
  } as DOMRect;
  el.getBoundingClientRect = () => full;
}

/** getLayoutSize reads computed px, so the anchor needs a resolvable size. */
function sizeAnchor(el: HTMLElement, width: number, height: number) {
  el.style.boxSizing = "border-box";
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
}

beforeEach(() => {
  anchor = document.createElement("div");
  target = document.createElement("button");
  anchor.appendChild(target);
  document.body.appendChild(anchor);
  sizeAnchor(anchor, 400, 200);
});

describe("overlay placement", () => {
  it("sizes the overlay to the target, not the anchor", () => {
    stubRect(anchor, { left: 0, top: 0, width: 400, height: 200 });
    stubRect(target, { left: 0, top: 0, width: 72, height: 72 });

    const handle = createSvgEffects(anchor, target);
    handle.update(opts, OUTER, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("72");
    expect(svg.getAttribute("height")).toBe("72");
    expect(svg.getAttribute("viewBox")).toBe("0 0 72 72");
  });

  it("offsets the overlay to the target's position inside the anchor", () => {
    // Target sits in the second column / second row of its parent.
    stubRect(anchor, { left: 10, top: 20, width: 400, height: 200 });
    stubRect(target, { left: 108, top: 118, width: 72, height: 72 });

    const handle = createSvgEffects(anchor, target);
    handle.update(opts, OUTER, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.style.left).toBe("98px");
    expect(svg.style.top).toBe("98px");
  });

  it("measures from the anchor's padding edge, not its border edge", () => {
    anchor.style.borderLeft = "7px solid #000";
    anchor.style.borderTop = "11px solid #000";
    stubRect(anchor, { left: 0, top: 0, width: 400, height: 200 });
    stubRect(target, { left: 47, top: 51, width: 72, height: 72 });

    const handle = createSvgEffects(anchor, target);
    handle.update(opts, OUTER, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.style.left).toBe("40px");
    expect(svg.style.top).toBe("40px");
  });

  it("adds the anchor's scroll offset back", () => {
    stubRect(anchor, { left: 0, top: 0, width: 400, height: 200 });
    stubRect(target, { left: 30, top: 10, width: 72, height: 72 });
    Object.defineProperty(anchor, "scrollLeft", { value: 15, configurable: true });
    Object.defineProperty(anchor, "scrollTop", { value: 40, configurable: true });

    const handle = createSvgEffects(anchor, target);
    handle.update(opts, OUTER, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.style.left).toBe("45px");
    expect(svg.style.top).toBe("50px");
  });

  it("un-scales the rect delta under an ancestor transform", () => {
    // Rendered 800x400 vs getLayoutSize's untransformed 400x200 => scale(2).
    stubRect(anchor, { left: 0, top: 0, width: 800, height: 400 });
    stubRect(target, { left: 200, top: 100, width: 144, height: 144 });

    const handle = createSvgEffects(anchor, target);
    handle.update(opts, OUTER, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.style.left).toBe("100px");
    expect(svg.style.top).toBe("50px");
  });

  it("places at the origin when the anchor is the target (dedicated wrapper)", () => {
    stubRect(anchor, { left: 33, top: 44, width: 72, height: 72 });

    const handle = createSvgEffects(anchor);
    handle.update(opts, OUTER, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.style.left).toBe("0px");
    expect(svg.style.top).toBe("0px");
  });

  it("positions the drop-shadow overlay the same way", () => {
    stubRect(anchor, { left: 0, top: 0, width: 400, height: 200 });
    stubRect(target, { left: 98, top: 98, width: 72, height: 72 });

    const handle = createDropShadow(anchor, target);
    handle.update(opts, { offsetX: 0, offsetY: 0, blur: 4, spread: 0, color: "#000", opacity: 1 }, 72, 72);

    const svg = anchor.querySelector("svg")!;
    expect(svg.style.left).toBe("98px");
    expect(svg.style.top).toBe("98px");
    expect(svg.getAttribute("width")).toBe("72");
  });

  it("two targets sharing one anchor get their own positions", () => {
    const second = document.createElement("button");
    anchor.appendChild(second);
    stubRect(anchor, { left: 0, top: 0, width: 400, height: 200 });
    stubRect(target, { left: 0, top: 0, width: 72, height: 72 });
    stubRect(second, { left: 98, top: 0, width: 72, height: 72 });

    createSvgEffects(anchor, target).update(opts, OUTER, 72, 72);
    createSvgEffects(anchor, second).update(opts, OUTER, 72, 72);

    const [svgA, svgB] = [...anchor.querySelectorAll("svg")];
    expect(svgA.style.left).toBe("0px");
    expect(svgB.style.left).toBe("98px");
  });

  it("takes the offset parent from the flush's read pass", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    let reads = 0;
    Object.defineProperty(localTarget, "offsetParent", {
      configurable: true,
      get() {
        reads++;
        return localAnchor;
      },
    });

    const unsub = observeResize(localTarget, () => {
      createSvgEffects(localAnchor, localTarget).update(opts, {}, 72, 72);
      createDropShadow(localAnchor, localTarget).update(
        opts,
        { offsetX: 0, offsetY: 0, blur: 4, spread: 0, color: "#000", opacity: 1 },
        72,
        72,
      );
    });

    try {
      harness.flushRaf();
      expect(reads).toBe(1);
    } finally {
      unsub();
      uninstallHarness();
    }
  });
});

/** Inline border-box size so getLayoutSize reads a real px box under happy-dom. */
function sizeTarget(el: HTMLElement, width = 72, height = 72) {
  el.style.boxSizing = "border-box";
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
}

describe("hidden overlays", () => {
  it("hides the overlays while the target has no box", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    sizeAnchor(localAnchor, 400, 200);
    sizeTarget(localTarget);

    const effects = createSvgEffects(localAnchor, localTarget);
    const shadow = createDropShadow(localAnchor, localTarget);
    const [effectsSvg, shadowSvg] = [...localAnchor.querySelectorAll("svg")];
    const unsub = observeResize(localTarget, (measured) => {
      effects.update(opts, OUTER, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
      shadow.update(opts, SHADOW, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
    });

    try {
      harness.flushRaf();
      expect(effectsSvg.style.display).toBe("");
      expect(shadowSvg.style.display).toBe("");

      localTarget.getClientRects = () => [] as unknown as DOMRectList;
      harness.deliverResize(localTarget, 0, 0);
      harness.flushRaf();
      expect(effectsSvg.style.display).toBe("none");
      expect(shadowSvg.style.display).toBe("none");

      delete (localTarget as Partial<HTMLElement>).getClientRects;
      harness.deliverResize(localTarget, 72, 72);
      harness.flushRaf();
      expect(effectsSvg.style.display).toBe("");
      expect(shadowSvg.style.display).toBe("");
    } finally {
      unsub();
      uninstallHarness();
    }
  });

  it("keeps a hidden overlay hidden through an update", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    sizeAnchor(localAnchor, 400, 200);
    sizeTarget(localTarget);

    const effects = createSvgEffects(localAnchor, localTarget);
    const shadow = createDropShadow(localAnchor, localTarget);
    const [effectsSvg, shadowSvg] = [...localAnchor.querySelectorAll("svg")];
    const unsub = observeResize(localTarget, (measured) => {
      effects.update(opts, OUTER, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
      shadow.update(opts, SHADOW, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
    });

    try {
      localTarget.getClientRects = () => [] as unknown as DOMRectList;
      harness.flushRaf();
      expect(effectsSvg.style.display).toBe("none");
      expect(shadowSvg.style.display).toBe("none");

      effects.update(opts, OUTER, 72, 72);
      shadow.update(opts, SHADOW, 72, 72);
      expect(effectsSvg.style.display).toBe("none");
      expect(shadowSvg.style.display).toBe("none");
    } finally {
      unsub();
      uninstallHarness();
    }
  });

  it("keeps an empty drop shadow hidden when the target is shown again", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    sizeAnchor(localAnchor, 400, 200);
    sizeTarget(localTarget);

    const shadow = createDropShadow(localAnchor, localTarget);
    const shadowSvg = localAnchor.querySelector("svg")!;
    const empty = { ...SHADOW, opacity: 0 };
    const unsub = observeResize(localTarget, (measured) => {
      shadow.update(opts, empty, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
    });

    try {
      localTarget.getClientRects = () => [] as unknown as DOMRectList;
      harness.flushRaf();
      expect(shadowSvg.style.display).toBe("none");

      delete (localTarget as Partial<HTMLElement>).getClientRects;
      harness.deliverResize(localTarget, 72, 72);
      harness.flushRaf();
      expect(shadowSvg.style.display).toBe("none");
    } finally {
      unsub();
      uninstallHarness();
    }
  });

  it("places the overlay when a target mounted hidden is shown", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    sizeAnchor(localAnchor, 400, 200);
    sizeTarget(localTarget);
    stubRect(localAnchor, { left: 20, top: 20, width: 400, height: 200 });
    stubRect(localTarget, { left: 0, top: 0, width: 72, height: 72 });

    let offsetParent: Element | null = null;
    Object.defineProperty(localTarget, "offsetParent", {
      configurable: true,
      get: () => offsetParent,
    });
    Object.defineProperty(localTarget, "offsetLeft", { configurable: true, get: () => 0 });
    Object.defineProperty(localTarget, "offsetTop", { configurable: true, get: () => 0 });

    const effects = createSvgEffects(localAnchor, localTarget);
    const shadow = createDropShadow(localAnchor, localTarget);
    const [effectsSvg, shadowSvg] = [...localAnchor.querySelectorAll("svg")];
    const unsub = observeResize(localTarget, (measured) => {
      effects.update(opts, OUTER, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
      shadow.update(opts, SHADOW, measured!.width, measured!.height, {
        x: measured!.offsetLeft,
        y: measured!.offsetTop,
      });
    });

    try {
      localTarget.getClientRects = () => [] as unknown as DOMRectList;
      harness.flushRaf();
      expect(effectsSvg.style.left).toBe("0px");
      expect(effectsSvg.style.top).toBe("0px");

      offsetParent = localAnchor;
      delete (localTarget as Partial<HTMLElement>).getClientRects;
      harness.deliverResize(localTarget, 72, 72);
      harness.flushRaf();
      for (const svg of [effectsSvg, shadowSvg]) {
        expect(svg.style.left).toBe("0px");
        expect(svg.style.top).toBe("0px");
      }
    } finally {
      unsub();
      uninstallHarness();
    }
  });

  it("treats the resize notification after a hide as news", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    sizeAnchor(localAnchor, 400, 200);
    sizeTarget(localTarget);

    const unsub = observeResize(localTarget, () => {});
    try {
      harness.flushRaf();
      localTarget.getClientRects = () => [] as unknown as DOMRectList;
      harness.deliverResize(localTarget, 0, 0);
      expect(harness.pendingRafCount()).toBe(1);
      harness.flushRaf();

      delete (localTarget as Partial<HTMLElement>).getClientRects;
      harness.deliverResize(localTarget, 72, 72);
      expect(harness.pendingRafCount()).toBe(1);
    } finally {
      unsub();
      uninstallHarness();
    }
  });

  it("asks for client rects only on the first measurement of a visible element", () => {
    const harness = installHarness();
    const localAnchor = document.createElement("div");
    const localTarget = document.createElement("button");
    localAnchor.appendChild(localTarget);
    document.body.appendChild(localAnchor);
    sizeAnchor(localAnchor, 400, 200);
    sizeTarget(localTarget);

    const rects = localTarget.getClientRects.bind(localTarget);
    let reads = 0;
    localTarget.getClientRects = () => {
      reads++;
      return rects();
    };

    const unsub = observeResize(localTarget, () => {});
    try {
      harness.flushRaf();
      expect(reads).toBe(1);

      harness.deliverResize(localTarget, 100, 80);
      harness.flushRaf();
      harness.deliverResize(localTarget, 120, 90);
      harness.flushRaf();
      expect(reads).toBe(1);
    } finally {
      unsub();
      uninstallHarness();
    }
  });
});
