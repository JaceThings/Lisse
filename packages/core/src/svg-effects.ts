import type { SmoothCornerOptions, EffectsConfig, BorderConfig, ShadowConfig, GradientConfig } from "./types.js";
import type { OverlayOffset, PathCache } from "./svg-shared.js";
import { buildPath } from "./generate-path.js";
import { attr, svgEl, uniqueId, hexToRgb, darkenHex, adjustOptions, isGradient, createGradientDef, updateGradientDef, darkenGradient, createPathCache, createOverlay, padBounds, hideable } from "./svg-shared.js";

export interface SvgEffectsHandle {
  update(options: SmoothCornerOptions, effects: EffectsConfig, width: number, height: number, offset?: OverlayOffset): void;
  destroy(): void;
}

function padMaskAndRect(mask: Element, rect: Element, pad: number, w: number, h: number): void {
  padBounds(mask, pad, w, h);
  padBounds(rect, pad, w, h);
}

type UpdateBorder = (config: BorderConfig | undefined, d: string, width: number, height: number) => void;

function createBorder(
  kind: "inner" | "outer" | "middle",
  id: string,
  defs: Element,
  svg: Element,
  clip?: Record<string, string>,
): UpdateBorder {
  const maskId = `sc-dbl-${kind}-${id}`;
  const mask = svgEl(defs, "mask", kind === "inner" ? { id: maskId } : { id: maskId, maskUnits: "userSpaceOnUse" });
  const rect = svgEl(mask, "rect", { fill: "white" });
  const knockout = svgEl(mask, "path", { fill: "none", stroke: "black" });
  const restore = svgEl(mask, "path", { fill: "none", stroke: "white", "stroke-width": 0 });

  const group = svgEl(svg, "g");
  const strokePath = svgEl(group, "path", { fill: "none", ...clip });
  const showStroke = hideable(strokePath);
  const grooveOverlay = svgEl(group, "path", { fill: "none", ...clip });
  const showGroove = hideable(grooveOverlay);
  let active = false;

  const m = kind === "middle" ? 1 : 2;
  const gradientIds = [`sc-grad-${kind}-${id}`, `sc-grad-${kind}-ov-${id}`];
  const gradients: (Element | null)[] = [null, null];
  const clear = (slot: 0 | 1) => {
    gradients[slot]?.remove();
    gradients[slot] = null;
  };
  const paint = (color: string | GradientConfig, slot: 0 | 1): string => {
    if (!isGradient(color)) {
      clear(slot);
      return color;
    }
    // The element's tag is its gradient type, so a type switch needs a new one.
    if ((gradients[slot]?.localName === "linearGradient") !== (color.type === "linear")) clear(slot);
    let el = gradients[slot];
    if (el) updateGradientDef(el, color);
    else gradients[slot] = el = createGradientDef(defs, color, gradientIds[slot]);
    return `url(#${gradientIds[slot]})`;
  };

  return (config, d, width, height) => {
    if (!config || config.width <= 0 || config.opacity <= 0) {
      if (!active) return;
      active = false;
      showStroke(false);
      group.removeAttribute("mask");
      showGroove(false);
      clear(0);
      clear(1);
      return;
    }
    active = true;

    const style = config.style ?? "solid";
    const twoTone = style === "groove" || style === "ridge";
    const isDouble = style === "double" && config.width >= 3;
    // groove and ridge are the same two-tone stroke with light/dark swapped:
    // groove darkens the main stroke and keeps the overlay at the base color;
    // ridge keeps the main stroke and darkens the overlay.
    const dark = twoTone
      ? isGradient(config.color) ? darkenGradient(config.color) : darkenHex(config.color)
      : "";
    const mainStroke = paint(style === "groove" ? dark : config.color, 0);

    let dasharray: string | undefined;
    let lineCap = "butt";
    if (style === "dashed") {
      const dashLen = Math.max(0, config.dash ?? config.width * 3);
      const gapLen = Math.max(0, config.gap ?? config.width * 2);
      dasharray = `${dashLen} ${gapLen}`;
      lineCap = config.lineCap || "butt";
    } else if (style === "dotted") {
      const dotDash = Math.max(0, config.dash ?? 0);
      const dotGap = Math.max(0, config.gap ?? config.width * 2);
      dasharray = `${dotDash} ${dotGap}`;
      lineCap = config.lineCap ?? "round";
    }

    showStroke(true);
    attr(strokePath, "d", d);
    attr(strokePath, "stroke", mainStroke);
    attr(strokePath, "stroke-width", config.width * m);
    attr(strokePath, "stroke-opacity", config.opacity);
    attr(strokePath, "stroke-dasharray", dasharray);
    attr(strokePath, "stroke-linecap", lineCap);

    if (isDouble) {
      const third = Math.round(config.width / 3);
      attr(knockout, "d", d);
      if (kind === "inner") {
        attr(rect, "width", width);
        attr(rect, "height", height);
      } else {
        padBounds(mask, config.width, width, height);
        padBounds(rect, config.width, width, height);
      }
      if (m === 2) {
        // Only half the one-sided stroke is visible, so the knockout covers
        // 0..2/3 of that half and the restore paints the first third back.
        attr(knockout, "stroke-width", third * 4);
        attr(restore, "d", d);
        attr(restore, "stroke-width", third * 2);
      } else {
        attr(knockout, "stroke-width", third);
        attr(restore, "stroke-width", 0);
      }
    }
    attr(group, "mask", isDouble ? `url(#${maskId})` : undefined);

    if (twoTone) {
      const overlayStroke = paint(style === "groove" ? config.color : dark, 1);
      showGroove(true);
      attr(grooveOverlay, "d", d);
      attr(grooveOverlay, "stroke", overlayStroke);
      attr(grooveOverlay, "stroke-width", config.width * m / 2);
      attr(grooveOverlay, "stroke-opacity", config.opacity);
    } else {
      showGroove(false);
      clear(1);
    }
  };
}

function createInnerShadow(defs: Element, clipGroup: Element) {
  const uid = uniqueId();
  const maskId = `sc-ishadow-mask-${uid}`;
  const mask = svgEl(defs, "mask", { id: maskId, maskUnits: "userSpaceOnUse" });
  const maskRect = svgEl(mask, "rect", { fill: "white" });
  const maskCutout = svgEl(mask, "path", { fill: "black" });

  const filterId = `sc-ishadow-blur-${uid}`;
  const filter = svgEl(defs, "filter", {
    id: filterId,
    x: "-200%",
    y: "-200%",
    width: "500%",
    height: "500%",
    "color-interpolation-filters": "sRGB",
  });
  const feBlur = svgEl(filter, "feGaussianBlur", { stdDeviation: 0 });

  const blurGroup = svgEl(clipGroup, "g");
  const rect = svgEl(blurGroup, "rect", { mask: `url(#${maskId})` });
  const showRect = hideable(rect);

  return {
    update(is: ShadowConfig, options: SmoothCornerOptions, width: number, height: number, getPath: PathCache): void {
      if (is.opacity <= 0) {
        showRect(false);
        return;
      }

      showRect(true);

      const spread = is.spread;
      const pad = Math.max(is.blur * 3, 20) + Math.max(Math.abs(is.offsetX), Math.abs(is.offsetY)) + Math.abs(spread);

      // Mask: white rect (visible) + black squircle cutout (hole).
      padMaskAndRect(mask, maskRect, pad, width, height);

      const cutW = width - spread * 2;
      const cutH = height - spread * 2;
      const cutOpts = spread !== 0 ? adjustOptions(options, -spread) : options;
      attr(maskCutout, "d",
        cutW > 0 && cutH > 0 ? getPath(cutW, cutH, cutOpts, -spread) : "");
      attr(maskCutout, "transform",
        `translate(${is.offsetX + spread},${is.offsetY + spread})`);

      if (is.blur > 0) attr(feBlur, "stdDeviation", is.blur);
      attr(blurGroup, "filter", is.blur > 0 ? `url(#${filterId})` : undefined);

      padBounds(rect, pad, width, height);
      attr(rect, "fill", hexToRgb(is.color));
      attr(rect, "fill-opacity", is.opacity);
    },
    remove() {
      mask.remove();
      filter.remove();
      blurGroup.remove();
    },
  };
}

/**
 * SVG overlay for inner/outer/middle borders and inner shadows. Appended to
 * `anchor` and positioned over `target`, the clipped element — which must never
 * be an ancestor of the overlay, since `clip-path` clips its whole subtree and
 * would cut an outer border away. Clip-path, mask and filter elements update in
 * sync with the smooth-corner path on each `update()`.
 */
export function createSvgEffects(anchor: HTMLElement, target: HTMLElement = anchor): SvgEffectsHandle {
  const id = uniqueId();
  const clipId = `sc-clip-${id}`;
  const maskId = `sc-mask-${id}`;

  const overlay = createOverlay(anchor, target, 1);
  const { svg, defs } = overlay;

  const clipPathEl = svgEl(defs, "clipPath", { id: clipId });
  const clipShape = svgEl(clipPathEl, "path");

  // Outer-border mask: white rect minus black shape = outer region.
  const maskEl = svgEl(defs, "mask", { id: maskId, maskUnits: "userSpaceOnUse" });
  const maskRect = svgEl(maskEl, "rect", { fill: "white" });
  const maskShape = svgEl(maskEl, "path", { fill: "black" });

  const isShadowClip = svgEl(svg, "g", { "clip-path": `url(#${clipId})` });

  const updateInner = createBorder("inner", id, defs, svg, { "clip-path": `url(#${clipId})` });
  const updateOuter = createBorder("outer", id, defs, svg, { mask: `url(#${maskId})` });
  const updateMiddle = createBorder("middle", id, defs, svg);

  anchor.appendChild(svg);

  const innerShadowPool: ReturnType<typeof createInnerShadow>[] = [];
  const getPath = createPathCache();

  return {
    update(options, effects, width, height, offset) {
      if (width <= 0 || height <= 0) return;

      overlay.place(width, height, offset);
      attr(svg, "viewBox", `0 0 ${width} ${height}`);

      getPath.setOptions(options);
      const d = getPath(width, height, options, 0);
      // A stroke paints the fill template's edge lead-ins as spikes past
      // mixed-radius corners; uniform radii have none, so reuse d there.
      const strokeD = "radius" in options ? d : buildPath(width, height, options, true);

      attr(clipShape, "d", d);
      attr(maskShape, "d", d);

      const ob = effects.outerBorder;
      // The outer mask region is padded for the border; otherwise it is the
      // plain box. Write one or the other, never both.
      if (ob && ob.width > 0 && ob.opacity > 0) {
        padMaskAndRect(maskEl, maskRect, ob.width, width, height);
      } else {
        attr(maskRect, "width", width);
        attr(maskRect, "height", height);
      }

      updateInner(effects.innerBorder, strokeD, width, height);
      updateOuter(ob, strokeD, width, height);
      updateMiddle(effects.middleBorder, strokeD, width, height);

      const rawIs = effects.innerShadow;
      const isArr: ShadowConfig[] = rawIs == null ? [] : Array.isArray(rawIs) ? rawIs : [rawIs];

      while (innerShadowPool.length < isArr.length) {
        innerShadowPool.push(createInnerShadow(defs, isShadowClip));
      }
      while (innerShadowPool.length > isArr.length) {
        innerShadowPool.pop()!.remove();
      }

      for (let i = 0; i < isArr.length; i++) {
        innerShadowPool[i].update(isArr[i], options, width, height, getPath);
      }
    },
    destroy() {
      overlay.destroy();
    },
  };
}
