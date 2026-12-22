import type { ShadowConfig, SmoothCornerOptions, CornerConfig, GradientConfig, GradientStop } from "./types.js";
import { generatePath } from "./generate-path.js";
import { getLayoutSize, flushOffsetParents } from "./layout-size.js";

export const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * A resize tick rewrites ~40 attributes per element and nearly all are
 * unchanged; Chromium still pays for every write. Skip no-op writes.
 */
export function attr(el: Element, name: string, value?: string | number): void {
  if (value === undefined) {
    el.removeAttribute(name);
    return;
  }
  const next = String(value);
  if (el.getAttribute(name) !== next) el.setAttribute(name, next);
}

export function attrs(el: Element, record: Record<string, string | number>): void {
  for (const name in record) attr(el, name, record[name]);
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  parent: Element | undefined,
  tag: K,
  attributes: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const name in attributes) el.setAttribute(name, String(attributes[name]));
  parent?.appendChild(el);
  return el;
}

export function padBounds(el: Element, pad: number, w: number, h: number): void {
  attrs(el, { x: -pad, y: -pad, width: w + pad * 2, height: h + pad * 2 });
}

/**
 * Display switch for `el`, starting hidden. It remembers the state because a
 * resize tick asks on every element, and touching `el.style` is the slow part.
 */
export function hideable(el: ElementCSSInlineStyle): (visible: boolean) => void {
  let shown = false;
  el.style.display = "none";
  return (visible) => {
    if (visible !== shown) el.style.display = (shown = visible) ? "" : "none";
  };
}

/** Shared counter for unique SVG element IDs across svg-effects and drop-shadow. */
let uid = 0;
export function nextUid(): number { return ++uid; }

let copyId: string | undefined;
/**
 * Id suffix unique across copies of this module: a page can load core twice,
 * and `url(#id)` resolves to the first match in the document. The random part
 * is drawn on first use because some server runtimes forbid it at import.
 */
export function uniqueId(): string {
  copyId ??= Math.random().toString(36).slice(2, 8);
  return `${copyId}-${nextUid()}`;
}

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
export function createOverlay(anchor: HTMLElement, target: HTMLElement, zIndex: number) {
  // Without these an SVG falls back to its 300×150 intrinsic size, overflowing
  // the anchor until the first update() lands (forcing horizontal scroll on
  // narrow anchors such as ~110px mobile toggle pills).
  const svg = svgEl(undefined, "svg", { "aria-hidden": "true", width: 0, height: 0 });
  svg.style.cssText = `position:absolute;left:0px;top:0px;overflow:visible;pointer-events:none;z-index:${zIndex}`;
  const defs = svgEl(svg, "defs");

  let offsetParentIsAnchor: boolean | undefined;
  let visible = true;
  let left = 0;
  let top = 0;
  const showSvg = hideable(svg);

  function position(offset?: OverlayOffset): void {
    if (target === anchor || hiddenTargets.has(target)) return;

    let isAnchor = offsetParentIsAnchor;
    if (isAnchor === undefined) {
      isAnchor = flushOffsetParents.get(target) === anchor || target.offsetParent === anchor;
      // No offset parent can mean "not laid out yet", so only a real one settles it.
      if (isAnchor || target.offsetParent) offsetParentIsAnchor = isAnchor;
    }
    const { x, y } = isAnchor
      ? offset ?? { x: target.offsetLeft, y: target.offsetTop }
      : measureByRects(anchor, target);

    if (x !== left) svg.style.left = `${left = x}px`;
    if (y !== top) svg.style.top = `${top = y}px`;
  }

  function syncDisplay(): void {
    showSvg(visible && !hiddenTargets.has(target));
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
    svg,
    defs,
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

/** Non-hex colors (oklch, lab, color()…) are already valid CSS and pass through. */
const HEX = /^#?[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;

function channels(hex: string): number[] | undefined {
  if (!HEX.test(hex)) return undefined;
  const h = hex.replace("#", "");
  const s = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h;
  return [
    parseInt(s.substring(0, 2), 16),
    parseInt(s.substring(2, 4), 16),
    parseInt(s.substring(4, 6), 16),
  ];
}

/** Convert a hex color (3 or 6 digit) to an `rgb(...)` CSS string. */
export function hexToRgb(hex: string): string {
  const c = channels(hex);
  return c ? `rgb(${c})` : hex;
}

/** CSS `box-shadow` chain; first entry renders topmost. Invisible entries are dropped. */
export function buildBoxShadowChain(shadows: ShadowConfig | ShadowConfig[]): string {
  const arr = Array.isArray(shadows) ? shadows : [shadows];
  const parts: string[] = [];
  for (const s of arr) {
    if (s.opacity <= 0) continue;
    const { offsetX, offsetY, blur, spread, color, opacity } = s;
    const geometry = `${offsetX}px ${offsetY}px ${blur}px ${spread}px`;
    const rgb = channels(color);
    // Non-hex colors (oklch/lab/color()…) can't be split into channels —
    // parseInt would yield `rgba(NaN,…)`, which CSS treats as invalid and
    // drops the entire box-shadow declaration. Extraction embeds alpha in the
    // string with opacity 1 (verbatim is exact); API-supplied opacity < 1 is
    // applied via color-mix to match the SVG strategy's fill-opacity.
    const paint = rgb
      ? `rgba(${rgb},${opacity})`
      : opacity < 1
        ? `color-mix(in srgb, ${color} ${opacity * 100}%, transparent)`
        : color;
    parts.push(`${geometry} ${paint}`);
  }
  return parts.join(", ");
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
  const radiusOf = (v: CornerConfig | number | undefined): number =>
    typeof v === "object" ? v.radius : v ?? 0;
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
  const c = channels(hex);
  if (!c) return `color-mix(in oklab, ${hex}, black 33%)`;
  if (!c.some(Boolean)) return "#4c4c4c";
  return "#" + c.map((v) => Math.round(v * 2 / 3).toString(16).padStart(2, "0")).join("");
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
    const stop = gradientEl.children[i] ?? svgEl(gradientEl, "stop");
    attr(stop, "offset", s.offset);
    attr(stop, "stop-color", s.color);
    attr(stop, "stop-opacity", s.opacity !== undefined && s.opacity !== 1 ? s.opacity : undefined);
  }
}

/** Create a `<linearGradient>` / `<radialGradient>` def appended to `<defs>`. */
export function createGradientDef(defs: Element, config: GradientConfig, id: string): Element {
  const tag = config.type === "linear" ? "linearGradient" : "radialGradient";
  const el = svgEl(defs, tag, { id });
  updateGradientDef(el, config);
  return el;
}

/** Update an existing gradient element's attrs and stops in place. */
export function updateGradientDef(gradientEl: Element, config: GradientConfig): void {
  setGradientAttrs(gradientEl, config);
  applyStops(gradientEl, config.stops);
}

function setGradientAttrs(el: Element, config: GradientConfig): void {
  attrs(el, config.type === "linear"
    ? angleToCoords(config.angle ?? 0)
    : { cx: config.cx ?? 0.5, cy: config.cy ?? 0.5, r: config.r ?? 0.5 });
}

/** Return a copy of `config` with each stop's color run through `darkenHex`. */
export function darkenGradient(config: GradientConfig): GradientConfig {
  return { ...config, stops: config.stops.map(s => ({ ...s, color: darkenHex(s.color) })) };
}
