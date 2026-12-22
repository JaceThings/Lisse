import type { SmoothCornerOptions, EffectsConfig, BorderConfig, ShadowConfig, GradientConfig } from "./types.js";
import type { OverlayOffset } from "./svg-shared.js";
import { buildPath } from "./generate-path.js";
import { SVG_NS, nextUid, hexToRgb, darkenHex, adjustOptions, isGradient, createGradientDef, updateGradientDef, darkenGradient, createPathCache, createOverlayPlacer } from "./svg-shared.js";

export interface SvgEffectsHandle {
  update(options: SmoothCornerOptions, effects: EffectsConfig, width: number, height: number, offset?: OverlayOffset): void;
  destroy(): void;
}

function padBounds(el: Element, pad: number, w: number, h: number): void {
  el.setAttribute("x", String(-pad));
  el.setAttribute("y", String(-pad));
  el.setAttribute("width", String(w + pad * 2));
  el.setAttribute("height", String(h + pad * 2));
}

function padMaskAndRect(mask: Element, rect: Element, pad: number, w: number, h: number): void {
  padBounds(mask, pad, w, h);
  padBounds(rect, pad, w, h);
}

function createKnockoutMask(
  maskId: string,
  defs: Element,
  userSpaceOnUse: boolean,
): { mask: Element; rect: Element; knockout: Element; restore: Element } {
  const mask = document.createElementNS(SVG_NS, "mask");
  mask.setAttribute("id", maskId);
  if (userSpaceOnUse) mask.setAttribute("maskUnits", "userSpaceOnUse");
  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("fill", "white");
  const knockout = document.createElementNS(SVG_NS, "path");
  knockout.setAttribute("fill", "none");
  knockout.setAttribute("stroke", "black");
  const restore = document.createElementNS(SVG_NS, "path");
  restore.setAttribute("fill", "none");
  restore.setAttribute("stroke", "white");
  restore.setAttribute("stroke-width", "0");
  mask.appendChild(rect);
  mask.appendChild(knockout);
  mask.appendChild(restore);
  defs.appendChild(mask);
  return { mask, rect, knockout, restore };
}

function createStrokeGroup(
  clipOrMask?: { attr: "clip-path" | "mask"; value: string },
): { group: SVGGElement; strokePath: SVGPathElement; grooveOverlay: SVGPathElement } {
  const group = document.createElementNS(SVG_NS, "g") as SVGGElement;
  const strokePath = document.createElementNS(SVG_NS, "path") as SVGPathElement;
  strokePath.setAttribute("fill", "none");
  if (clipOrMask) strokePath.setAttribute(clipOrMask.attr, clipOrMask.value);
  strokePath.style.display = "none";
  group.appendChild(strokePath);
  const grooveOverlay = document.createElementNS(SVG_NS, "path") as SVGPathElement;
  grooveOverlay.setAttribute("fill", "none");
  if (clipOrMask) grooveOverlay.setAttribute(clipOrMask.attr, clipOrMask.value);
  grooveOverlay.style.display = "none";
  group.appendChild(grooveOverlay);
  return { group, strokePath, grooveOverlay };
}

interface BorderElements {
  strokePath: SVGPathElement;
  grooveOverlay: SVGPathElement;
  strokeGroup: SVGGElement;
  dblMaskId: string;
  dblKnockout: Element;
  dblRestore: Element;
  dblRect: Element;
  strokeMultiplier: number;
  padDblMask?: (pad: number, w: number, h: number) => void;
  defs: Element;
  /** Main-stroke gradient def (null when stroke is a solid color). */
  gradientEl: Element | null;
  gradientId: string;
  /** Groove/ridge overlay-stroke gradient def. */
  overlayGradientEl: Element | null;
  overlayGradientId: string;
}

function removeGradient(els: BorderElements, which: "main" | "overlay"): void {
  const key = which === "main" ? "gradientEl" : "overlayGradientEl";
  els[key]?.remove();
  els[key] = null;
}

/** Return a hex string or `url(#id)` reference for the configured stroke. */
function resolveStroke(
  color: string | GradientConfig,
  els: BorderElements,
  which: "main" | "overlay",
): string {
  if (!isGradient(color)) {
    removeGradient(els, which);
    return color;
  }
  const elKey = which === "main" ? "gradientEl" : "overlayGradientEl";
  const id = which === "main" ? els.gradientId : els.overlayGradientId;
  if (els[elKey]) {
    updateGradientDef(els[elKey], color);
  } else {
    els[elKey] = createGradientDef(els.defs, color, id);
  }
  return `url(#${id})`;
}

function updateBorder(
  config: BorderConfig | undefined,
  d: string, width: number, height: number,
  els: BorderElements,
): void {
  if (!config || config.width <= 0 || config.opacity <= 0) {
    els.strokePath.style.display = "none";
    els.strokeGroup.removeAttribute("mask");
    els.grooveOverlay.style.display = "none";
    removeGradient(els, "main");
    removeGradient(els, "overlay");
    return;
  }

  const m = els.strokeMultiplier;
  els.strokePath.style.display = "";
  els.strokePath.setAttribute("d", d);
  els.strokePath.setAttribute("stroke", resolveStroke(config.color, els, "main"));
  els.strokePath.setAttribute("stroke-width", String(config.width * m));
  els.strokePath.setAttribute("stroke-opacity", String(config.opacity));

  const style = config.style ?? "solid";
  els.strokeGroup.removeAttribute("mask");
  els.grooveOverlay.style.display = "none";
  els.strokePath.removeAttribute("stroke-dasharray");
  els.strokePath.setAttribute("stroke-linecap", "butt");
  // Overlay gradient is groove/ridge-only; re-created below if needed.
  if (style !== "groove" && style !== "ridge") {
    removeGradient(els, "overlay");
  }

  switch (style) {
    case "dashed": {
      const dashLen = Math.max(0, config.dash ?? config.width * 3);
      const gapLen = Math.max(0, config.gap ?? config.width * 2);
      els.strokePath.setAttribute("stroke-dasharray", `${dashLen} ${gapLen}`);
      if (config.lineCap) els.strokePath.setAttribute("stroke-linecap", config.lineCap);
      break;
    }
    case "dotted": {
      const dotDash = Math.max(0, config.dash ?? 0);
      const dotGap = Math.max(0, config.gap ?? config.width * 2);
      els.strokePath.setAttribute("stroke-dasharray", `${dotDash} ${dotGap}`);
      els.strokePath.setAttribute("stroke-linecap", config.lineCap ?? "round");
      break;
    }
    case "double":
      if (config.width >= 3) {
        const third = Math.round(config.width / 3);
        els.dblKnockout.setAttribute("d", d);
        els.dblRect.setAttribute("width", String(width));
        els.dblRect.setAttribute("height", String(height));
        if (els.padDblMask) els.padDblMask(config.width, width, height);
        if (m === 2) {
          // Only half the one-sided stroke is visible, so the knockout covers
          // 0..2/3 of that half and the restore paints the first third back.
          els.dblKnockout.setAttribute("stroke-width", String(third * 4));
          els.dblRestore.setAttribute("d", d);
          els.dblRestore.setAttribute("stroke-width", String(third * 2));
        } else {
          els.dblKnockout.setAttribute("stroke-width", String(third));
        }
        els.strokeGroup.setAttribute("mask", `url(#${els.dblMaskId})`);
      }
      break;
    // groove and ridge are the same two-tone stroke with light/dark swapped:
    // groove darkens the main stroke and keeps the overlay at the base color;
    // ridge keeps the main stroke and darkens the overlay.
    case "groove":
    case "ridge": {
      const dark = isGradient(config.color) ? darkenGradient(config.color) : darkenHex(config.color);
      if (style === "groove") els.strokePath.setAttribute("stroke", resolveStroke(dark, els, "main"));
      els.grooveOverlay.style.display = "";
      els.grooveOverlay.setAttribute("d", d);
      els.grooveOverlay.setAttribute("stroke", resolveStroke(style === "groove" ? config.color : dark, els, "overlay"));
      els.grooveOverlay.setAttribute("stroke-width", String(config.width * m / 2));
      els.grooveOverlay.setAttribute("stroke-opacity", String(config.opacity));
      break;
    }
  }
}

interface InnerShadowEntry {
  maskId: string;
  mask: Element;
  maskRect: Element;
  maskCutout: Element;
  filterId: string;
  filter: Element;
  feBlur: Element;
  blurGroup: Element;
  rect: SVGRectElement;
}

function createInnerShadowEntry(defs: Element, clipGroup: Element): InnerShadowEntry {
  const uid = nextUid();
  const maskId = `sc-ishadow-mask-${uid}`;
  const mask = document.createElementNS(SVG_NS, "mask");
  mask.setAttribute("id", maskId);
  mask.setAttribute("maskUnits", "userSpaceOnUse");
  const maskRect = document.createElementNS(SVG_NS, "rect");
  maskRect.setAttribute("fill", "white");
  const maskCutout = document.createElementNS(SVG_NS, "path");
  maskCutout.setAttribute("fill", "black");
  mask.appendChild(maskRect);
  mask.appendChild(maskCutout);
  defs.appendChild(mask);

  const filterId = `sc-ishadow-blur-${uid}`;
  const filter = document.createElementNS(SVG_NS, "filter");
  filter.setAttribute("id", filterId);
  filter.setAttribute("x", "-200%");
  filter.setAttribute("y", "-200%");
  filter.setAttribute("width", "500%");
  filter.setAttribute("height", "500%");
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const feBlur = document.createElementNS(SVG_NS, "feGaussianBlur");
  feBlur.setAttribute("stdDeviation", "0");
  filter.appendChild(feBlur);
  defs.appendChild(filter);

  const blurGroup = document.createElementNS(SVG_NS, "g");
  const rect = document.createElementNS(SVG_NS, "rect") as SVGRectElement;
  rect.setAttribute("mask", `url(#${maskId})`);
  rect.style.display = "none";
  blurGroup.appendChild(rect);
  clipGroup.appendChild(blurGroup);

  return { maskId, mask, maskRect, maskCutout, filterId, filter, feBlur, blurGroup, rect };
}

function removeInnerShadowEntry(entry: InnerShadowEntry): void {
  entry.mask.remove();
  entry.filter.remove();
  entry.blurGroup.remove();
}

/**
 * SVG overlay for inner/outer/middle borders and inner shadows. Appended to
 * `anchor` and positioned over `target`, the clipped element — which must never
 * be an ancestor of the overlay, since `clip-path` clips its whole subtree and
 * would cut an outer border away. Clip-path, mask and filter elements update in
 * sync with the smooth-corner path on each `update()`.
 */
export function createSvgEffects(anchor: HTMLElement, target: HTMLElement = anchor): SvgEffectsHandle {
  const id = nextUid();
  const clipId = `sc-clip-${id}`;
  const maskId = `sc-mask-${id}`;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.style.position = "absolute";
  svg.style.left = "0px";
  svg.style.top = "0px";
  svg.style.pointerEvents = "none";
  svg.style.overflow = "visible";
  svg.style.zIndex = "1";
  svg.setAttribute("aria-hidden", "true");
  // Without these an SVG falls back to its 300×150 intrinsic size and overflows
  // the anchor until the first update() lands.
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");

  const defs = document.createElementNS(SVG_NS, "defs");

  const clipPathEl = document.createElementNS(SVG_NS, "clipPath");
  clipPathEl.setAttribute("id", clipId);
  const clipShape = document.createElementNS(SVG_NS, "path");
  clipPathEl.appendChild(clipShape);
  defs.appendChild(clipPathEl);

  // Outer-border mask: white rect minus black shape = outer region.
  const maskEl = document.createElementNS(SVG_NS, "mask");
  maskEl.setAttribute("id", maskId);
  maskEl.setAttribute("maskUnits", "userSpaceOnUse");
  const maskRect = document.createElementNS(SVG_NS, "rect");
  maskRect.setAttribute("fill", "white");
  const maskShape = document.createElementNS(SVG_NS, "path");
  maskShape.setAttribute("fill", "black");
  maskEl.appendChild(maskRect);
  maskEl.appendChild(maskShape);
  defs.appendChild(maskEl);

  const innerDblMaskId = `sc-dbl-inner-${id}`;
  const {
    rect: innerDblRect,
    knockout: innerDblKnockout,
    restore: innerDblRestore,
  } = createKnockoutMask(innerDblMaskId, defs, false);

  const outerDblMaskId = `sc-dbl-outer-${id}`;
  const {
    mask: outerDblMask,
    rect: outerDblRect,
    knockout: outerDblKnockout,
    restore: outerDblRestore,
  } = createKnockoutMask(outerDblMaskId, defs, true);

  const middleDblMaskId = `sc-dbl-middle-${id}`;
  const {
    mask: middleDblMask,
    rect: middleDblRect,
    knockout: middleDblKnockout,
    restore: middleDblRestore,
  } = createKnockoutMask(middleDblMaskId, defs, true);

  svg.appendChild(defs);

  const isShadowClip = document.createElementNS(SVG_NS, "g");
  isShadowClip.setAttribute("clip-path", `url(#${clipId})`);
  svg.appendChild(isShadowClip);

  const innerShadowPool: InnerShadowEntry[] = [];

  const { group: innerStrokeGroup, strokePath: innerStrokePath, grooveOverlay: innerGrooveOverlay } =
    createStrokeGroup({ attr: "clip-path", value: `url(#${clipId})` });
  svg.appendChild(innerStrokeGroup);

  const { group: outerStrokeGroup, strokePath: outerStrokePath, grooveOverlay: outerGrooveOverlay } =
    createStrokeGroup({ attr: "mask", value: `url(#${maskId})` });
  svg.appendChild(outerStrokeGroup);

  const { group: middleStrokeGroup, strokePath: middleStrokePath, grooveOverlay: middleGrooveOverlay } =
    createStrokeGroup();
  svg.appendChild(middleStrokeGroup);

  anchor.appendChild(svg);

  const innerBorderEls: BorderElements = {
    strokePath: innerStrokePath, grooveOverlay: innerGrooveOverlay,
    strokeGroup: innerStrokeGroup, dblMaskId: innerDblMaskId,
    dblKnockout: innerDblKnockout, dblRestore: innerDblRestore, dblRect: innerDblRect,
    strokeMultiplier: 2,
    defs, gradientEl: null, gradientId: `sc-grad-inner-${id}`,
    overlayGradientEl: null, overlayGradientId: `sc-grad-inner-ov-${id}`,
  };
  const outerBorderEls: BorderElements = {
    strokePath: outerStrokePath, grooveOverlay: outerGrooveOverlay,
    strokeGroup: outerStrokeGroup, dblMaskId: outerDblMaskId,
    dblKnockout: outerDblKnockout, dblRestore: outerDblRestore, dblRect: outerDblRect,
    strokeMultiplier: 2,
    defs, gradientEl: null, gradientId: `sc-grad-outer-${id}`,
    overlayGradientEl: null, overlayGradientId: `sc-grad-outer-ov-${id}`,
    padDblMask: (pad, w, h) => padMaskAndRect(outerDblMask, outerDblRect, pad, w, h),
  };
  const middleBorderEls: BorderElements = {
    strokePath: middleStrokePath, grooveOverlay: middleGrooveOverlay,
    strokeGroup: middleStrokeGroup, dblMaskId: middleDblMaskId,
    dblKnockout: middleDblKnockout, dblRestore: middleDblRestore, dblRect: middleDblRect,
    strokeMultiplier: 1,
    defs, gradientEl: null, gradientId: `sc-grad-middle-${id}`,
    overlayGradientEl: null, overlayGradientId: `sc-grad-middle-ov-${id}`,
    padDblMask: (pad, w, h) => padMaskAndRect(middleDblMask, middleDblRect, pad, w, h),
  };

  const getPath = createPathCache();
  const place = createOverlayPlacer(anchor, target);

  return {
    update(options, effects, width, height, offset) {
      if (width <= 0 || height <= 0) return;

      place(svg, width, height, offset);
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

      getPath.setOptions(options);
      const d = getPath(width, height, options, 0);
      // A stroke paints the fill template's edge lead-ins as spikes past
      // mixed-radius corners; uniform radii have none, so reuse d there.
      const strokeD = "radius" in options ? d : buildPath(width, height, options, true);

      clipShape.setAttribute("d", d);
      maskShape.setAttribute("d", d);
      maskRect.setAttribute("width", String(width));
      maskRect.setAttribute("height", String(height));

      updateBorder(effects.innerBorder, strokeD, width, height, innerBorderEls);

      // Outer border needs an extended mask region before the border call.
      const ob = effects.outerBorder;
      if (ob && ob.width > 0 && ob.opacity > 0) {
        padMaskAndRect(maskEl, maskRect, ob.width, width, height);
      }
      updateBorder(ob, strokeD, width, height, outerBorderEls);

      updateBorder(effects.middleBorder, strokeD, width, height, middleBorderEls);

      const rawIs = effects.innerShadow;
      const isArr: ShadowConfig[] = rawIs == null ? [] : Array.isArray(rawIs) ? rawIs : [rawIs];

      while (innerShadowPool.length < isArr.length) {
        innerShadowPool.push(createInnerShadowEntry(defs, isShadowClip));
      }
      while (innerShadowPool.length > isArr.length) {
        removeInnerShadowEntry(innerShadowPool.pop()!);
      }

      for (let i = 0; i < isArr.length; i++) {
        const is = isArr[i];
        const entry = innerShadowPool[i];

        if (is.opacity <= 0) {
          entry.rect.style.display = "none";
          continue;
        }

        entry.rect.style.display = "";

        const spread = is.spread;
        const pad = Math.max(is.blur * 3, 20) + Math.max(Math.abs(is.offsetX), Math.abs(is.offsetY)) + Math.abs(spread);

        // Mask: white rect (visible) + black squircle cutout (hole).
        padMaskAndRect(entry.mask, entry.maskRect, pad, width, height);

        const cutW = width - spread * 2;
        const cutH = height - spread * 2;
        const cutOpts = spread !== 0 ? adjustOptions(options, -spread) : options;
        entry.maskCutout.setAttribute("d",
          cutW > 0 && cutH > 0 ? getPath(cutW, cutH, cutOpts, -spread) : "");
        entry.maskCutout.setAttribute("transform",
          `translate(${is.offsetX + spread},${is.offsetY + spread})`);

        if (is.blur > 0) {
          entry.feBlur.setAttribute("stdDeviation", String(is.blur));
          entry.blurGroup.setAttribute("filter", `url(#${entry.filterId})`);
        } else {
          entry.blurGroup.removeAttribute("filter");
        }

        padBounds(entry.rect, pad, width, height);
        entry.rect.setAttribute("fill", hexToRgb(is.color));
        entry.rect.setAttribute("fill-opacity", String(is.opacity));
      }
    },
    destroy() {
      svg.remove();
    },
  };
}
