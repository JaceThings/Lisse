import type { SmoothCornerOptions, ShadowConfig } from "./types.js";
import type { OverlayOffset } from "./svg-shared.js";
import { SVG_NS, attr, nextUid, hexToRgb, adjustOptions, createPathCache, createOverlayPlacer } from "./svg-shared.js";
import { acquireIsolation, releaseIsolation } from "./position-ref-count.js";

export interface DropShadowHandle {
  update(options: SmoothCornerOptions, shadow: ShadowConfig | ShadowConfig[], width: number, height: number, offset?: OverlayOffset): void;
  destroy(): void;
}

interface ShadowEntry {
  filterId: string;
  filterEl: SVGFilterElement;
  feBlur: SVGFEGaussianBlurElement;
  pathEl: SVGPathElement;
}

/**
 * Pad a filter region by `3 * blur + |spread| + 1` px on every side:
 * `3 * blur` covers the 3σ Gaussian tail (~99.7%), `|spread|` covers
 * path expansion, `+1` keeps the kernel edge from clipping on a
 * sub-pixel boundary.
 */
function computeFilterPad(blur: number, spread: number): number {
  return Math.ceil(3 * blur + Math.abs(spread) + 1);
}

/**
 * Write a tightly-fitted filter region in user-space (px) coordinates.
 * Pairs with `filterUnits="userSpaceOnUse"` — default objectBoundingBox
 * units force percentage regions, which Safari rounds in ways that
 * amplify a WebKit SVG-filter rasterisation bias. Chromium-identical.
 */
function setFilterRegionUserSpace(
  filterEl: SVGFilterElement,
  shadowWidth: number,
  shadowHeight: number,
  pad: number,
): void {
  attr(filterEl, "x", -pad);
  attr(filterEl, "y", -pad);
  attr(filterEl, "width", shadowWidth + 2 * pad);
  attr(filterEl, "height", shadowHeight + 2 * pad);
}

function createShadowEntry(defs: Element, svg: Element): ShadowEntry {
  const filterId = `sc-shadow-${nextUid()}`;

  const filterEl = document.createElementNS(SVG_NS, "filter") as SVGFilterElement;
  filterEl.setAttribute("id", filterId);
  filterEl.setAttribute("filterUnits", "userSpaceOnUse");
  // Without explicit sRGB some UAs pick linearRGB and the blur tint drifts.
  filterEl.setAttribute("color-interpolation-filters", "sRGB");

  const feBlur = document.createElementNS(SVG_NS, "feGaussianBlur") as SVGFEGaussianBlurElement;
  feBlur.setAttribute("stdDeviation", "0");
  filterEl.appendChild(feBlur);
  defs.appendChild(filterEl);

  const pathEl = document.createElementNS(SVG_NS, "path") as SVGPathElement;
  svg.appendChild(pathEl);

  return { filterId, filterEl, feBlur, pathEl };
}

function removeShadowEntry(entry: ShadowEntry): void {
  entry.filterEl.remove();
  entry.pathEl.remove();
}

/**
 * Path-based drop shadows behind `target`, the clipped element, rendered into
 * `anchor`. Uses spread-adjusted squircle paths so the shadow follows the
 * smooth-corner silhouette at any spread. Accepts a single ShadowConfig or an
 * array; first entry renders topmost. The SVG sits at z-index:-1 inside the
 * anchor's `isolation:isolate` stacking context.
 */
export function createDropShadow(anchor: HTMLElement, target: HTMLElement = anchor): DropShadowHandle {
  acquireIsolation(anchor);

  const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
  svg.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none;z-index:-1";
  // Without these an SVG falls back to its 300×150 intrinsic size, overflowing
  // narrow anchors (~110px mobile toggle pills) and forcing horizontal scroll.
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");

  const defs = document.createElementNS(SVG_NS, "defs");
  svg.appendChild(defs);

  anchor.appendChild(svg);

  const pool: ShadowEntry[] = [];

  const getPath = createPathCache();
  const place = createOverlayPlacer(anchor, target);

  return {
    update(options, shadow, width, height, offset) {
      const arr = Array.isArray(shadow) ? shadow : [shadow];

      const hasVisible = width > 0 && height > 0 && arr.some((s) => s.opacity > 0);
      if (!hasVisible) {
        if (svg.style.display !== "none") svg.style.display = "none";
        return;
      }

      place(svg, width, height, offset);

      while (pool.length < arr.length) pool.push(createShadowEntry(defs, svg));
      while (pool.length > arr.length) removeShadowEntry(pool.pop()!);

      getPath.setOptions(options);

      // First entry = topmost = rendered last in SVG.
      let anyVisible = false;
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        const entry = pool[arr.length - 1 - i];

        if (s.opacity <= 0) {
          if (entry.pathEl.style.display !== "none") entry.pathEl.style.display = "none";
          continue;
        }

        const spread = s.spread;
        const shadowWidth = width + spread * 2;
        const shadowHeight = height + spread * 2;

        if (shadowWidth <= 0 || shadowHeight <= 0) {
          if (entry.pathEl.style.display !== "none") entry.pathEl.style.display = "none";
          continue;
        }

        anyVisible = true;
        if (entry.pathEl.style.display !== "") entry.pathEl.style.display = "";

        const colour = hexToRgb(s.color);

        const adjusted = adjustOptions(options, spread);
        attr(entry.pathEl, "d", getPath(shadowWidth, shadowHeight, adjusted, spread));
        attr(entry.pathEl, "transform", `translate(${s.offsetX - spread},${s.offsetY - spread})`);
        attr(entry.pathEl, "fill", colour);
        attr(entry.pathEl, "fill-opacity", s.opacity);

        if (s.blur > 0) {
          const pad = computeFilterPad(s.blur, spread);
          setFilterRegionUserSpace(entry.filterEl, shadowWidth, shadowHeight, pad);
          attr(entry.feBlur, "stdDeviation", s.blur);
          attr(entry.pathEl, "filter", `url(#${entry.filterId})`);
        } else {
          entry.pathEl.removeAttribute("filter");
        }
      }

      const display = anyVisible ? "" : "none";
      if (svg.style.display !== display) svg.style.display = display;
    },
    destroy() {
      svg.remove();
      releaseIsolation(anchor);
    },
  };
}
