import type { SmoothCornerOptions, ShadowConfig } from "./types.js";
import type { OverlayOffset, PathCache } from "./svg-shared.js";
import { attr, uniqueId, hexToRgb, adjustOptions, createPathCache, createOverlay, padBounds, hideable, svgEl, DEFAULT_SHADOW } from "./svg-shared.js";
import { acquireIsolation, releaseIsolation } from "./position-ref-count.js";

export interface DropShadowHandle {
  update(options: SmoothCornerOptions, shadow: ShadowConfig | ShadowConfig[], width: number, height: number, offset?: OverlayOffset): void;
  destroy(): void;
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

function createShadowEntry(defs: Element, svg: Element) {
  const filterId = `sc-shadow-${uniqueId()}`;
  const filterEl = svgEl(defs, "filter", {
    id: filterId,
    filterUnits: "userSpaceOnUse",
    // Without explicit sRGB some UAs pick linearRGB and the blur tint drifts.
    "color-interpolation-filters": "sRGB",
  });
  const feBlur = svgEl(filterEl, "feGaussianBlur", { stdDeviation: 0 });
  const pathEl = svgEl(svg, "path");
  const showPath = hideable(pathEl);

  return {
    update(s: ShadowConfig, options: SmoothCornerOptions, width: number, height: number, getPath: PathCache): boolean {
      if (s.opacity <= 0) {
        showPath(false);
        return false;
      }

      const spread = s.spread;
      const shadowWidth = width + spread * 2;
      const shadowHeight = height + spread * 2;

      if (shadowWidth <= 0 || shadowHeight <= 0) {
        showPath(false);
        return false;
      }

      showPath(true);

      const colour = hexToRgb(s.color);

      const adjusted = adjustOptions(options, spread);
      attr(pathEl, "d", getPath(shadowWidth, shadowHeight, adjusted, spread));
      attr(pathEl, "transform", `translate(${s.offsetX - spread},${s.offsetY - spread})`);
      attr(pathEl, "fill", colour);
      attr(pathEl, "fill-opacity", s.opacity);

      if (s.blur > 0) {
        const pad = computeFilterPad(s.blur, spread);
        // Write a tightly-fitted filter region in user-space (px) coordinates.
        // Pairs with `filterUnits="userSpaceOnUse"` — default objectBoundingBox
        // units force percentage regions, which Safari rounds in ways that
        // amplify a WebKit SVG-filter rasterisation bias. Chromium-identical.
        padBounds(filterEl, pad, shadowWidth, shadowHeight);
        attr(feBlur, "stdDeviation", s.blur);
      }
      attr(pathEl, "filter", s.blur > 0 ? `url(#${filterId})` : undefined);
      return true;
    },
    remove() {
      filterEl.remove();
      pathEl.remove();
    },
  };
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
  let isolated = true;
  const isolate = (next: boolean): void => {
    if (next === isolated) return;
    isolated = next;
    (next ? acquireIsolation : releaseIsolation)(anchor);
  };

  const overlay = createOverlay(anchor, target, -1);
  const { svg, defs } = overlay;
  anchor.appendChild(svg);

  const pool: ReturnType<typeof createShadowEntry>[] = [];

  const getPath = createPathCache();

  return {
    update(options, shadow, width, height, offset) {
      // Adapters pass DEFAULT_SHADOW for "no shadow". The overlay stays for the
      // next one, but the stacking context would keep trapping z-indexes.
      isolate(shadow !== DEFAULT_SHADOW && svg.parentNode !== null);
      const arr = Array.isArray(shadow) ? shadow : [shadow];

      const hasVisible = width > 0 && height > 0 && arr.some((s) => s.opacity > 0);
      if (!hasVisible) {
        overlay.show(false);
        return;
      }

      overlay.place(width, height, offset);

      while (pool.length < arr.length) pool.push(createShadowEntry(defs, svg));
      while (pool.length > arr.length) pool.pop()!.remove();

      getPath.setOptions(options);

      // First entry = topmost = rendered last in SVG.
      let anyVisible = false;
      for (let i = 0; i < arr.length; i++) {
        if (pool[arr.length - 1 - i].update(arr[i], options, width, height, getPath)) anyVisible = true;
      }

      overlay.show(anyVisible);
    },
    destroy() {
      overlay.destroy();
      isolate(false);
    },
  };
}
