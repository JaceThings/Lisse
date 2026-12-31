import { describe, it, expect, afterEach, vi } from "vitest";
import { createEngine } from "../src/engine.js";

/** A few frames, so re-queued work lands too. */
async function settle(frames = 3): Promise<void> {
  for (let i = 0; i < frames; i++) {
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  }
}

/**
 * `outline`/`box-shadow` are explicit because happy-dom computes them as `""`
 * rather than `none`, which the engine reads as a visible outline.
 */
function candidate(): HTMLElement {
  const el = document.createElement("div");
  el.style.width = "120px";
  el.style.height = "60px";
  el.style.backgroundColor = "rgb(0, 0, 0)";
  el.style.borderRadius = "20px";
  el.style.outlineStyle = "none";
  el.style.boxShadow = "none";
  document.body.appendChild(el);
  return el;
}

/** Engines observe `document`, so a leaked one keeps styling the next test. */
const engines: ReturnType<typeof createEngine>[] = [];
const sheets: HTMLStyleElement[] = [];
function engine(): ReturnType<typeof createEngine> {
  const e = createEngine({ enabled: true });
  engines.push(e);
  return e;
}

function sheet(css: string): void {
  const el = document.createElement("style");
  el.textContent = css;
  document.head.appendChild(el);
  sheets.push(el);
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const e of engines.splice(0)) e.setEnabled(false);
  for (const s of sheets.splice(0)) s.remove();
  document.body.innerHTML = "";
});

describe("engine — Lisse-owned pages", () => {
  it("smooths a normal page", async () => {
    const el = candidate();
    engine();
    await settle();
    expect(el.style.clipPath).toMatch(/^path\("/);
  });

  it("stands down when the page ships Lisse", async () => {
    const el = candidate();
    const own = candidate();
    own.setAttribute("data-slot", "smooth-corners");
    engine();
    await settle();
    expect(el.style.clipPath).toBe("");
  });

  it("restores what it already wrote when Lisse mounts late", async () => {
    const el = candidate();
    engine();
    await settle();
    expect(el.style.clipPath).toMatch(/^path\("/);

    // Framework mounts and marks its own element — a later flush must undo ours.
    candidate().setAttribute("data-slot", "smooth-corners");
    await settle();
    expect(el.style.clipPath).toBe("");
  });

  it("stays stood down across a disable/enable toggle", async () => {
    const el = candidate();
    candidate().setAttribute("data-slot", "smooth-corners");
    const e = engine();
    await settle();

    e.setEnabled(false);
    e.setEnabled(true);
    await settle();
    expect(el.style.clipPath).toBe("");
  });
});

describe("engine — the site's filter", () => {
  it("does not replay an entrance blur it happened to sample", async () => {
    const el = candidate();
    el.style.filter = "blur(8px)";
    engine();
    await settle();

    // Entrance animation ends and a later transition resizes the box.
    el.style.filter = "";
    el.style.height = "90px";
    await settle();
    expect(el.style.filter).toBe("");
  });

  it("leaves a filter the site sets after we land alone", async () => {
    const el = candidate();
    engine();
    await settle();

    el.style.filter = "blur(4px)";
    el.style.height = "90px";
    await settle();
    expect(el.style.filter).toBe("blur(4px)");
  });

  it("never touches the site's filter or outer shadow", async () => {
    const el = candidate();
    el.style.boxShadow = "rgb(0, 0, 0) 0px 2px 4px 0px";
    el.style.filter = "grayscale(1)";
    engine();
    await settle();
    expect(el.style.clipPath).toMatch(/^path\(evenodd/);
    expect(el.style.filter).toBe("grayscale(1)");
    expect(el.style.boxShadow).toBe("rgb(0, 0, 0) 0px 2px 4px 0px");

    el.style.boxShadow = "none";
    el.style.filter = "";
    await settle();
    expect(el.style.clipPath).toMatch(/^path\("/);
  });
});

describe("engine — copies of styled elements", () => {
  /** An inner shadow, so the engine takes over `box-shadow` as well as the clip. */
  async function styled() {
    const el = candidate();
    el.style.boxShadow = "rgba(1, 4, 9, 0.24) 0px 1px 0px 0px inset";
    const { boxShadow } = el.style;
    const e = engine();
    await settle();
    expect(el.style.clipPath).toMatch(/^path\(/);
    expect(el.style.boxShadow).toBe("none");
    return { el, boxShadow, engine: e };
  }

  it("hands a swapped-in copy back the site's styles, not the ones it copied from us", async () => {
    const { el, boxShadow, engine: e } = await styled();
    // How dialogs and drag previews do it: swap in a copy and position it.
    const copy = el.cloneNode(true) as HTMLElement;
    el.replaceWith(copy);
    copy.style.position = "fixed";
    await settle();
    expect(copy.style.clipPath).toMatch(/^path\(/);

    e.setEnabled(false);
    expect(copy.style.clipPath).toBe("");
    expect(copy.style.boxShadow).toBe(boxShadow);
  });

  it("recognises a copy inserted long after the original left", async () => {
    const { el, boxShadow, engine: e } = await styled();
    const markup = el.outerHTML;
    el.remove();
    await settle();

    document.body.innerHTML = markup;
    await settle();
    e.setEnabled(false);
    const copy = document.body.firstElementChild as HTMLElement;
    expect(copy.style.clipPath).toBe("");
    expect(copy.style.boxShadow).toBe(boxShadow);
  });

  it("re-plans a copy that changes size", async () => {
    const { el } = await styled();
    const copy = el.cloneNode(true) as HTMLElement;
    copy.style.height = "90px";
    document.body.appendChild(copy);
    await settle();
    expect(copy.style.clipPath).not.toBe(el.style.clipPath);
    expect(copy.style.boxShadow).toBe("none");
  });
});

describe("engine — the site's box-shadow", () => {
  it("hides the site's shadow with `important`, since a site rule outranks a plain inline value", async () => {
    const el = candidate();
    el.style.boxShadow = "rgba(1, 4, 9, 0.24) 0px 1px 0px 0px inset";
    engine();
    await settle();

    expect(el.style.boxShadow).toBe("none");
    expect(el.style.getPropertyPriority("box-shadow")).toBe("important");
  });

  it("does not re-plan on its own style writes", async () => {
    const el = candidate();
    el.style.boxShadow = "rgba(1, 4, 9, 0.24) 0px 1px 0px 0px inset";
    engine();
    await settle();

    const before = el.getAttribute("style");
    let count = 0;
    const mo = new MutationObserver((records) => { count += records.length; });
    mo.observe(el, { attributes: true, attributeFilter: ["style"] });
    await settle(6);
    mo.disconnect();

    expect(count).toBe(0);
    expect(el.getAttribute("style")).toBe(before);
    expect(el.style.getPropertyPriority("box-shadow")).toBe("important");
  });

  // happy-dom 20 holds observer callbacks in a WeakRef, so GC can drop the engine's observer.
  it("still re-plans when the site changes the element's own style", { retry: 2 }, async () => {
    const el = candidate();
    el.style.boxShadow = "rgba(1, 4, 9, 0.24) 0px 1px 0px 0px inset";
    engine();
    await settle();

    const before = el.style.clipPath;
    el.style.borderRadius = "8px";
    await settle();
    expect(el.style.clipPath).not.toBe(before);
  });

  it("cancels only box-shadow transitions it caused", async () => {
    const el = candidate();
    const shadowT = { transitionProperty: "box-shadow", cancel: vi.fn() };
    const colorT = { transitionProperty: "color", cancel: vi.fn() };
    el.getAnimations = () => [shadowT, colorT] as unknown as Animation[];
    el.style.boxShadow = "rgba(1, 4, 9, 0.24) 0px 1px 0px 0px inset";
    engine();
    await settle();

    expect(shadowT.cancel).toHaveBeenCalled();
    expect(colorT.cancel).not.toHaveBeenCalled();
  });
});

describe("engine — dynamic site border colours", () => {
  function borderCandidate(className: string): HTMLElement {
    sheet(".b{border:1px solid rgb(51,51,51)} .b.on{border-color:rgb(255,255,255)}");
    const el = candidate();
    el.className = className;
    el.style.borderRadius = "12px";
    // happy-dom computes `border-image-source: initial` from `border`, and its URL parser rejects `'`/`(`/`)` inside `url("...")`.
    el.style.borderImageSource = "none";
    let bgImage = "";
    Object.defineProperty(el.style, "backgroundImage", {
      configurable: true,
      get: () => bgImage,
      set: (v: string) => { bgImage = v; },
    });
    return el;
  }

  it("follows class changes on border-color", { retry: 2 }, async () => {
    const el = borderCandidate("b on");
    engine();
    await settle();

    expect(el.style.borderColor).toBe("transparent");
    expect(decodeURIComponent(el.style.backgroundImage)).toContain("rgb(255, 255, 255)");

    el.classList.remove("on");
    await settle();
    expect(decodeURIComponent(el.style.backgroundImage)).toContain("rgb(51, 51, 51)");
    expect(decodeURIComponent(el.style.backgroundImage)).not.toContain("255");

    el.classList.add("on");
    await settle();
    expect(decodeURIComponent(el.style.backgroundImage)).toContain("rgb(255, 255, 255)");
  });

  it("restores transition-property and cancels only border-color transitions", { retry: 2 }, async () => {
    const el = borderCandidate("b on");
    el.style.setProperty("transition-property", "border-color", "important");
    const borderT = { transitionProperty: "border-top-color", cancel: vi.fn() };
    const colorT = { transitionProperty: "color", cancel: vi.fn() };
    el.getAnimations = () => [borderT, colorT] as unknown as Animation[];
    engine();
    await settle();

    borderT.cancel.mockClear();
    colorT.cancel.mockClear();
    el.classList.remove("on");
    await settle();

    expect(el.style.getPropertyValue("transition-property")).toBe("border-color");
    expect(el.style.getPropertyPriority("transition-property")).toBe("important");
    expect(borderT.cancel).toHaveBeenCalled();
    expect(colorT.cancel).not.toHaveBeenCalled();
    expect(decodeURIComponent(el.style.backgroundImage)).toContain("rgb(51, 51, 51)");

    let mutations = 0;
    const mo = new MutationObserver((records) => { mutations += records.length; });
    mo.observe(el, { attributes: true, attributeFilter: ["style"] });
    await settle(6);
    mo.disconnect();
    expect(mutations).toBe(0);
  });
});

describe("engine — late escaping content", () => {
  it("releases clip-path on an ancestor when tall content is added deeply", { retry: 2 }, async () => {
    const box = candidate();
    box.style.width = "300px";
    box.style.height = "80px";
    box.style.backgroundColor = "rgb(51, 51, 85)";
    // happy-dom has no layout engine and leaves overflowX/Y as "" rather than "visible".
    box.style.overflowX = "visible";
    box.style.overflowY = "visible";
    box.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 80, width: 300, height: 80 } as DOMRect);

    const mid = document.createElement("div");
    const deep = document.createElement("div");
    deep.id = "deep";
    mid.appendChild(deep);
    box.appendChild(mid);

    engine();
    await settle();
    expect(box.style.clipPath).toMatch(/^path\("/);

    const p = document.createElement("p");
    p.style.height = "160px";
    p.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 160, width: 300, height: 160 } as DOMRect);
    deep.appendChild(p);

    await settle();
    expect(box.style.clipPath).toBe("");
  });
});

describe("engine — frame budget", () => {
  it("yields to the next frame when planning exceeds the budget", async () => {
    const els = Array.from({ length: 40 }, () => candidate());
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const origRect = Element.prototype.getBoundingClientRect;
    let planned = 0;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (++planned >= 32) now += 10;
      return origRect.call(this);
    });

    engine();
    await settle(1);

    const styledAfterOneFrame = els.filter((el) => el.style.clipPath !== "").length;
    expect(styledAfterOneFrame).toBeGreaterThan(0);
    expect(styledAfterOneFrame).toBeLessThan(40);

    await settle();
    expect(els.filter((el) => el.style.clipPath !== "").length).toBe(40);
  });
});
