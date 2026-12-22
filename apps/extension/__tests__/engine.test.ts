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
function engine(): ReturnType<typeof createEngine> {
  const e = createEngine({ enabled: true });
  engines.push(e);
  return e;
}

afterEach(() => {
  for (const e of engines.splice(0)) e.setEnabled(false);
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

  it("composes its shadow filter over the site's, then hands it back", async () => {
    const el = candidate();
    el.style.boxShadow = "rgb(0, 0, 0) 0px 2px 4px 0px";
    engine();
    await settle();
    expect(el.style.filter).toMatch(/^drop-shadow\(/);
    // One layer, not our own readback composed over itself each re-plan.
    expect(el.style.filter).not.toMatch(/\) drop-shadow/);

    el.style.boxShadow = "none";
    await settle();
    expect(el.style.filter).toBe("");
  });
});

describe("engine — copies of styled elements", () => {
  const OUTER = "rgb(0, 0, 0) 0px 2px 4px 0px";
  const INSET = "rgba(1, 4, 9, 0.24) 0px 1px 0px 0px inset";

  async function styled(boxShadow = OUTER) {
    const el = candidate();
    el.style.boxShadow = boxShadow;
    el.style.filter = "grayscale(1)";
    const site = el.getAttribute("style")!;
    const e = engine();
    await settle();
    expect(el.style.filter).toMatch(/^drop-shadow\([^)]*\)+ grayscale\(1\)$/);
    return { el, site, engine: e };
  }

  it("does not add its shadow filter a second time", async () => {
    const { el } = await styled();
    const { filter } = el.style;

    // How dialogs and drag previews do it: swap in a copy and position it.
    const copy = el.cloneNode(true) as HTMLElement;
    el.replaceWith(copy);
    copy.style.position = "fixed";
    await settle();
    expect(copy.style.filter).toBe(filter);
  });

  it("recognises a copy inserted long after the original left", async () => {
    const { el } = await styled();
    const { filter } = el.style;
    const markup = el.outerHTML;
    el.remove();
    await settle();

    document.body.innerHTML = markup;
    await settle();
    expect((document.body.firstElementChild as HTMLElement).style.filter).toBe(filter);
  });

  it("hands a copy back the site's styles, not the ones it copied from us", async () => {
    const { el, site, engine: e } = await styled(`${OUTER}, ${INSET}`);
    expect(el.style.boxShadow).toBe("none");
    const copy = el.cloneNode(true) as HTMLElement;
    document.body.appendChild(copy);
    await settle();

    e.setEnabled(false);
    const untouched = document.createElement("div");
    untouched.setAttribute("style", site);
    for (const prop of ["clipPath", "filter", "boxShadow"] as const) {
      expect(copy.style[prop]).toBe(untouched.style[prop]);
    }
  });

  it("re-plans a copy that changes size", async () => {
    const { el } = await styled();
    const copy = el.cloneNode(true) as HTMLElement;
    copy.style.height = "90px";
    document.body.appendChild(copy);
    await settle();
    expect(copy.style.clipPath).not.toBe(el.style.clipPath);
    expect(copy.style.filter).toBe(el.style.filter);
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
