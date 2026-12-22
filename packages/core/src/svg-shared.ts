import type { ShadowConfig, SmoothCornerOptions, CornerConfig, GradientConfig, GradientStop } from "./types.js";
import { generatePath } from "./generate-path.js";
import { getLayoutSize, flushOffsetParents } from "./layout-size.js";

export const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * A resize tick rewrites ~40 attributes per element and nearly all are
 * unchanged; Chromium still pays for every write. Skip no-op writes.
 */
export function attr(el: Element, name: string, value: string | number): void {
  const next = String(value);
  if (el.getAttribute(name) !== next) el.setAttribute(name, next);
}

/** Shared counter for unique SVG element IDs across svg-effects and drop-shadow. */
let uid = 0;
export function nextUid(): number { return ++uid; }

/** Target's border box relative to its anchor's padding box, in CSS px. */
export interface OverlayOffset {
  x: number;
  y: number;
}

/** Targets the last resize flush found without a box; their overlays hide with them. */
const hiddenTargets = new WeakSet<Element>();
const overlaySyncs = new WeakMap<Element, Set<(offset: OverlayOffset) => void>>();

export function isHidden(target: Element): boolean {
  return hiddenTargets.has(target);
}

/** Record whether `target` has a box, and hide or re-place its overlays when that changed. */
export function setHidden(target: Element, hidden: boolean, offset: OverlayOffset): void {
  if (hidden === hiddenTargets.has(target)) return;
  if (hidden) hiddenTargets.add(target);
  else hiddenTargets.delete(target);
  overlaySyncs.get(target)?.forEach((sync) => sync(offset));
}

/**
 * Screen-space rect delta converted back to the anchor's own CSS px: un-scaled
 * by any ancestor transform, shifted from border edge to padding edge, and
 * corrected for scroll. Rotation or skew would need a DOMMatrix decomposition.
 */
function measureByRects(anchor: HTMLElement, target: HTMLElement): OverlayOffset {
  const anchorRect = anchor.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const layout = getLayoutSize(anchor);
  const scaleX = layout.width > 0 && anchorRect.width > 0 ? anchorRect.width / layout.width : 1;
  const scaleY = layout.height > 0 && anchorRect.height > 0 ? anchorRect.height / layout.height : 1;
  const style = getComputedStyle(anchor);
  return {
    x: (targetRect.left - anchorRect.left) / scaleX - (parseFloat(style.borderLeftWidth) || 0) + anchor.scrollLeft,
    y: (targetRect.top - anchorRect.top) / scaleY - (parseFloat(style.borderTopWidth) || 0) + anchor.scrollTop,
  };
}

/**
 * Positions one overlay `<svg>` over `target` inside `anchor`, reading no
 * layout: `update()` runs in the resize flush's write pass, where one
 * `getBoundingClientRect` forces a relayout per element (119 -> 36,000 across
 * 300). Callers thread in `offsetLeft`/`offsetTop` from the batched read pass,
 * which is anchor-relative only while the anchor is the target's `offsetParent`;
 * rects cover the anchor sitting higher, which needs a caller-supplied ref.
 *
 * That branch is decided once and cached. The flush reads `offsetParent` into
 * `flushOffsetParents` while layout is clean in its read pass, so deciding
 * here costs no forced layout; the live read stays as a fallback because a
 * handle created mid-flush may have just positioned its anchor and missed
 * that pass.
 *
 * ponytail: `offset*` is integer-rounded, so a fractional position can land up
 * to 1px out; exactness costs a forced layout per element per frame. The cached
 * branch likewise misses a positioned ancestor inserted between anchor and
 * target after mount — re-check in the flush's read pass, where layout is
 * already clean, if that ever comes up.
 *
 * While `target` has no box the overlay hides, and it is re-placed when the
 * target gets a box again.
 */
export function createOverlayPlacer(anchor: HTMLElement, target: HTMLElement, svg: SVGElement) {
  let offsetParentIsAnchor: boolean | undefined;
  let visible = true;

  function position(offset?: OverlayOffset): void {
    if (target === anchor) {
      svg.style.left = "0px";
      svg.style.top = "0px";
      return;
    }
    if (hiddenTargets.has(target)) return;

    let isAnchor = offsetParentIsAnchor;
    if (isAnchor === undefined) {
      isAnchor = flushOffsetParents.get(target) === anchor || target.offsetParent === anchor;
      // No offset parent can mean "not laid out yet", so only a real one settles it.
      if (isAnchor || target.offsetParent) offsetParentIsAnchor = isAnchor;
    }
    const { x, y } = isAnchor
      ? offset ?? { x: target.offsetLeft, y: target.offsetTop }
      : measureByRects(anchor, target);

    svg.style.left = `${x}px`;
    svg.style.top = `${y}px`;
  }

  function syncDisplay(): void {
    svg.style.display = visible && !hiddenTargets.has(target) ? "" : "none";
  }

  const sync = (offset: OverlayOffset) => {
    position(offset);
    syncDisplay();
  };
  let syncs = overlaySyncs.get(target);
  if (!syncs) {
    syncs = new Set();
    overlaySyncs.set(target, syncs);
  }
  syncs.add(sync);
  syncDisplay();

  return {
    place(width: number, height: number, offset?: OverlayOffset): void {
      attr(svg, "width", width);
      attr(svg, "height", height);
      position(offset);
    },
    show(next: boolean): void {
      visible = next;
      syncDisplay();
    },
    destroy(): void {
      syncs.delete(sync);
      svg.remove();
    },
  };
}

/** Expand 3-char hex (`"#f00"` → `"#ff0000"`); 6-char passes through. */
function expandHex(hex: string): string {
  const h = hex.replace("#", "");
  if (h.length === 3) return "#" + h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return "#" + h;
}

/** Non-hex colors (oklch, lab, color()…) are already valid CSS and pass through. */
const HEX = /^#?[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;

/** Convert a hex color (3 or 6 digit) to an `rgb(...)` CSS string. */
export function hexToRgb(hex: string): string {
  if (!HEX.test(hex)) return hex;
  const h = expandHex(hex).replace("#", "");
  return `rgb(${parseInt(h.substring(0, 2), 16)},${parseInt(h.substring(2, 4), 16)},${parseInt(h.substring(4, 6), 16)})`;
}

/** A ShadowConfig with all values zeroed — no visible shadow. */
export const DEFAULT_SHADOW: ShadowConfig = {
  offsetX: 0, offsetY: 0, blur: 0, spread: 0, color: "#000", opacity: 0,
};

/**
 * Persistent path memo. Both `createDropShadow` and `createSvgEffects`
 * generate paths multiple times per `update()` for the same
 * `(width, height, options)` tuple, differing only by spread. Spread is
 * folded into the key so spread-only variants memoise independently.
 *
 * The cache Map and the serialized options key live on the handle: create
 * one per effects/shadow handle and reuse it across `update()` calls.
 * `setOptions` clears the per-size entries whenever the serialized shape
 * changes; they're bounded by an LRU cap so a resize animation can't grow the
 * map without limit.
 */
export interface PathCache {
  (w: number, h: number, opts: SmoothCornerOptions, spread: number): string;
  /** Set the base options for the current dispatch; clears the cache when the serialized shape changes. */
  setOptions(options: SmoothCornerOptions): void;
  /** Internal (tests only): current number of memoised path entries. */
  _size(): number;
}

/** Per-handle path-cache cap. One entry per unique (w, h, spread); a resize
 *  animation sweeps many sizes, so bound it LRU-style like curves/cache.ts. */
export const PATH_CACHE_CAPACITY = 128;

export function createPathCache(options?: SmoothCornerOptions): PathCache {
  const cache = new Map<string, string>();
  let optionsKey: string | undefined;

  const setOptions = (opts: SmoothCornerOptions): void => {
    // Always re-serialise and compare the key. Options objects are commonly
    // mutated in place (Vue reactive props), so a reference check would miss
    // a shape change and leak stale border/shadow paths after a clip update.
    const key = JSON.stringify(opts);
    if (key !== optionsKey) {
      optionsKey = key;
      cache.clear();
    }
  };

  const getPath = ((w, h, opts, spread) => {
    const key = `${w}:${h}:${spread}`;
    const cached = cache.get(key);
    if (cached !== undefined) {
      // LRU touch: delete + re-insert moves the entry to the newest slot.
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    const fresh = generatePath(w, h, opts);
    if (cache.size >= PATH_CACHE_CAPACITY) {
      cache.delete(cache.keys().next().value!);
    }
    cache.set(key, fresh);
    return fresh;
  }) as PathCache;
  getPath.setOptions = setOptions;
  getPath._size = () => cache.size;

  if (options !== undefined) setOptions(options);
  return getPath;
}

/** Adjust corner radii by a spread offset (clamped to zero). */
export function adjustOptions(options: SmoothCornerOptions, spread: number): SmoothCornerOptions {
  if (spread === 0) return options;
  // CSS keeps a zero-radius corner sharp under spread; only rounded corners grow.
  const grow = (radius: number) => (radius > 0 ? Math.max(0, radius + spread) : 0);
  if ("radius" in options) {
    return { ...options, radius: grow(options.radius) };
  }
  const adjust = (v: CornerConfig | number | undefined): CornerConfig | number | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === "number") return grow(v);
    return { ...v, radius: grow(v.radius) };
  };
  return {
    topLeft: adjust(options.topLeft),
    topRight: adjust(options.topRight),
    bottomRight: adjust(options.bottomRight),
    bottomLeft: adjust(options.bottomLeft),
  };
}

/**
 * Best-effort CSS `border-radius` matching the per-corner radii. The SSR
 * fallback and the box-shadow sibling both derive their rounding from this.
 */
export function cornerOptionsToBorderRadius(options: SmoothCornerOptions): string {
  if ("radius" in options) return `${options.radius}px`;
  const radiusOf = (v: CornerConfig | number | undefined): number => {
    if (v === undefined) return 0;
    if (typeof v === "number") return v;
    return v.radius;
  };
  const tl = radiusOf(options.topLeft);
  const tr = radiusOf(options.topRight);
  const br = radiusOf(options.bottomRight);
  const bl = radiusOf(options.bottomLeft);
  return `${tl}px ${tr}px ${br}px ${bl}px`;
}

/**
 * Darken each RGB channel by 2/3 — Firefox's groove/ridge algorithm.
 * Pure black maps to #4c4c4c so the darkened edge stays visible.
 */
export function darkenHex(hex: string): string {
  if (!HEX.test(hex)) return `color-mix(in oklab, ${hex}, black 33%)`;
  const h = expandHex(hex).replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  if (r === 0 && g === 0 && b === 0) return "#4c4c4c";
  const dr = Math.round(r * 2 / 3);
  const dg = Math.round(g * 2 / 3);
  const db = Math.round(b * 2 / 3);
  return "#" + ((1 << 24) | (dr << 16) | (dg << 8) | db).toString(16).slice(1);
}

/** True when the border color is a GradientConfig object, not a hex string. */
export function isGradient(color: string | GradientConfig): color is GradientConfig {
  return typeof color === "object" && color !== null && "type" in color;
}

/**
 * CSS-convention angle (deg) → SVG linearGradient x1/y1/x2/y2.
 * CSS: 0deg = bottom-to-top, 90deg = left-to-right.
 */
export function angleToCoords(angleDeg: number): { x1: number; y1: number; x2: number; y2: number } {
  const rad = (90 - angleDeg) * Math.PI / 180;
  return {
    x1: 0.5 - 0.5 * Math.cos(rad),
    y1: 0.5 + 0.5 * Math.sin(rad),
    x2: 0.5 + 0.5 * Math.cos(rad),
    y2: 0.5 - 0.5 * Math.sin(rad),
  };
}

function applyStops(gradientEl: Element, stops: GradientStop[]): void {
  while (gradientEl.children.length > stops.length) {
    gradientEl.removeChild(gradientEl.lastChild!);
  }
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i];
    let stop = gradientEl.children[i];
    if (!stop) {
      stop = document.createElementNS(SVG_NS, "stop");
      gradientEl.appendChild(stop);
    }
    attr(stop, "offset", s.offset);
    attr(stop, "stop-color", s.color);
    if (s.opacity !== undefined && s.opacity !== 1) {
      attr(stop, "stop-opacity", s.opacity);
    } else {
      stop.removeAttribute("stop-opacity");
    }
  }
}

/** Create a `<linearGradient>` / `<radialGradient>` def appended to `<defs>`. */
export function createGradientDef(defs: Element, config: GradientConfig, id: string): Element {
  const tag = config.type === "linear" ? "linearGradient" : "radialGradient";
  const el = document.createElementNS(SVG_NS, tag);
  el.setAttribute("id", id);
  setGradientAttrs(el, config);
  applyStops(el, config.stops);
  defs.appendChild(el);
  return el;
}

/** Update an existing gradient element's attrs and stops in place. */
export function updateGradientDef(gradientEl: Element, config: GradientConfig): void {
  setGradientAttrs(gradientEl, config);
  applyStops(gradientEl, config.stops);
}

function setGradientAttrs(el: Element, config: GradientConfig): void {
  if (config.type === "linear") {
    const coords = angleToCoords(config.angle ?? 0);
    attr(el, "x1", coords.x1);
    attr(el, "y1", coords.y1);
    attr(el, "x2", coords.x2);
    attr(el, "y2", coords.y2);
  } else {
    attr(el, "cx", config.cx ?? 0.5);
    attr(el, "cy", config.cy ?? 0.5);
    attr(el, "r", config.r ?? 0.5);
  }
}

/** Return a copy of `config` with each stop's color run through `darkenHex`. */
export function darkenGradient(config: GradientConfig): GradientConfig {
  return { ...config, stops: config.stops.map(s => ({ ...s, color: darkenHex(s.color) })) };
}
