import type { BorderConfig, BorderStyle, ShadowConfig, EffectsConfig } from "./types.js";
import { getLayoutSize, type MeasuredSize } from "./layout-size.js";

export interface ExtractedEffects {
  effects: EffectsConfig;
  /**
   * The element's border box as it stood at extraction, so the caller's first
   * sync can render without reading layout again. Still accurate after the
   * strip: `extractAndStripEffects` only removes a border it compensates for.
   */
  size: MeasuredSize;
  savedStyles: {
    border: string;
    boxShadow: string;
    paddingTop: string;
    paddingRight: string;
    paddingBottom: string;
    paddingLeft: string;
    /** Inline declarations the shorthands above cannot express. */
    inline?: Array<[name: string, value: string, priority: string]>;
  };
}

/**
 * Parse an rgb/rgba color (as returned by getComputedStyle) to hex + opacity.
 * Accepts legacy comma form `rgb(255, 0, 0)` and CSS Color L4 space form
 * `rgb(255 0 0 / 0.5)`. Returns undefined for unrecognised input.
 */
export function parseColor(raw: string): { hex: string; opacity: number } | undefined {
  const match = raw.match(
    /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/,
  );
  if (!match) return undefined;
  const r = Number(match[1]);
  const g = Number(match[2]);
  const b = Number(match[3]);
  const a = match[4] !== undefined ? Number(match[4]) : 1;
  const hex = "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
  return { hex, opacity: a };
}

// One level of nesting, so an authored `color-mix(…, oklch(…) 60%, …)` matches
// whole rather than yielding its inner colour and leaving the `60%` behind to
// be read as a shadow offset. The two branches are disjoint on their first
// character, which is what keeps the match linear on an unclosed `color(` run.
const COLOR_FN =
  /(?:color-mix|light-dark|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\((?:[^()]|\([^()]*\))+\)/;
const TRAILING_ALPHA = /\/\s*([\d.]+%?)\s*\)$/;

/**
 * Colours `parseColor` can't decode keep their raw CSS string instead of being
 * clipped into hex, so the browser resolves them at full gamut and the alpha
 * embedded in the string isn't applied a second time on top of `opacity`.
 */
function resolvePaint(raw: string): { color: string; opacity: number } | undefined {
  const parsed = parseColor(raw);
  if (parsed) return parsed.opacity > 0 ? { color: parsed.hex, opacity: parsed.opacity } : undefined;
  if (COLOR_FN.exec(raw)?.[0] !== raw) return undefined;
  const alpha = raw.match(TRAILING_ALPHA)?.[1];
  return alpha && parseFloat(alpha) === 0 ? undefined : { color: raw, opacity: 1 };
}

/** The computed-style fields `parseBorder` reads. */
export type BorderStyleSource = Pick<
  CSSStyleDeclaration,
  | "borderTopStyle" | "borderTopWidth" | "borderTopColor"
  | "borderRightStyle" | "borderRightWidth" | "borderRightColor"
  | "borderBottomStyle" | "borderBottomWidth" | "borderBottomColor"
  | "borderLeftStyle" | "borderLeftWidth" | "borderLeftColor"
> & Partial<Pick<CSSStyleDeclaration, "borderImageSource">>;

/**
 * Read the computed border from an element as a BorderConfig.
 * Returns undefined when the border is effectively invisible (none/hidden,
 * width 0, or transparent), or when the four sides differ in style, width or
 * color — the overlay draws one uniform ring, so a non-uniform border is left
 * to CSS.
 *
 * Pass a pre-read `cs` to reuse an existing `getComputedStyle` result (its
 * values must be snapshotted before any layout-dirtying write — computed
 * style is live); omit it and the element's computed style is read here.
 */
export function parseBorder(
  el: HTMLElement,
  cs: BorderStyleSource = getComputedStyle(el),
): BorderConfig | undefined {
  const style = cs.borderTopStyle;
  if (style === "none" || style === "hidden") return undefined;
  // A border-image replaces the border's painted style, so leave it to CSS.
  // happy-dom reports the CSS-wide `initial` keyword for an unset property,
  // whose initial value is `none`.
  if (
    cs.borderImageSource &&
    cs.borderImageSource !== "none" &&
    cs.borderImageSource !== "initial"
  ) return undefined;

  // Computed colors are normalized, so comparing the strings is exact.
  for (const side of ["Right", "Bottom", "Left"] as const) {
    if (
      cs[`border${side}Style`] !== style ||
      cs[`border${side}Width`] !== cs.borderTopWidth ||
      cs[`border${side}Color`] !== cs.borderTopColor
    ) return undefined;
  }

  const width = parseFloat(cs.borderTopWidth);
  if (width <= 0 || isNaN(width)) return undefined;

  const color = resolvePaint(cs.borderTopColor);
  if (!color) return undefined;

  // "solid" is the default and stays implicit; only non-solid supported
  // styles are carried through. Anything else (inset/outset/…) is dropped.
  const nonSolid: Record<string, BorderStyle> = {
    dashed: "dashed", dotted: "dotted", double: "double", groove: "groove", ridge: "ridge",
  };
  const borderStyle = nonSolid[style];

  return {
    width,
    color: color.color,
    opacity: color.opacity,
    ...(borderStyle ? { style: borderStyle } : {}),
  };
}

/**
 * Parse a computed box-shadow string into outer and inset shadow arrays,
 * preserving CSS order within each group.
 */
export function parseBoxShadow(raw: string): {
  shadow?: ShadowConfig[];
  innerShadow?: ShadowConfig[];
} {
  if (!raw || raw === "none") return {};

  // Split on commas outside parentheses (rgb/rgba contain commas).
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "(") depth++;
    else if (raw[i] === ")") depth--;
    else if (raw[i] === "," && depth === 0) {
      parts.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(raw.slice(start).trim());

  const shadows: ShadowConfig[] = [];
  const innerShadows: ShadowConfig[] = [];

  for (const part of parts) {
    const isInset = part.includes("inset");
    const cleaned = part.replace("inset", "").trim();

    const colorMatch = cleaned.match(COLOR_FN);
    if (!colorMatch) continue;
    const paint = resolvePaint(colorMatch[0]);
    if (!paint) continue;

    const rest = cleaned.replace(colorMatch[0], "").trim();
    const values = rest.split(/\s+/).map(parseFloat).filter((v) => !isNaN(v));
    if (values.length < 2) continue;

    const config: ShadowConfig = {
      offsetX: values[0],
      offsetY: values[1],
      blur: values[2] ?? 0,
      spread: values[3] ?? 0,
      ...paint,
    };
    (isInset ? innerShadows : shadows).push(config);
  }

  return {
    shadow: shadows.length > 0 ? shadows : undefined,
    innerShadow: innerShadows.length > 0 ? innerShadows : undefined,
  };
}

const BOX_SHORTHANDS = [
  "border", "border-image", "border-width", "border-style", "border-color",
  "border-top", "border-right", "border-bottom", "border-left", "padding",
];
const BOX_LONGHAND = /^(?:border-(?:top|right|bottom|left)-(?:width|style|color)|border-image-\w+|padding-(?:top|right|bottom|left))$/;

function readInlineBox(style: CSSStyleDeclaration): Array<[string, string, string]> {
  const names = [...BOX_SHORTHANDS, ...Array.from(style).filter((name) => BOX_LONGHAND.test(name))];
  return names
    .map((name): [string, string, string] => [name, style.getPropertyValue(name), style.getPropertyPriority(name)])
    .filter(([, value]) => value !== "");
}

/**
 * Extract CSS border and box-shadow from an element, strip them inline, and
 * return equivalent EffectsConfig values plus the saved styles needed to
 * restore the original inline state.
 */
export function extractAndStripEffects(el: HTMLElement): ExtractedEffects {
  const savedStyles: ExtractedEffects["savedStyles"] = {
    border: el.style.border,
    boxShadow: el.style.boxShadow,
    paddingTop: el.style.paddingTop,
    paddingRight: el.style.paddingRight,
    paddingBottom: el.style.paddingBottom,
    paddingLeft: el.style.paddingLeft,
  };
  // Inline longhands (`border-color` over a stylesheet border, `padding:
  // var(--p)`) don't surface through the shorthand reads above and would be
  // erased by the restore, so keep the raw inline declarations too.
  if (el.style.length > 0) savedStyles.inline = readInlineBox(el.style);

  // ONE getComputedStyle for the whole element. Computed style is live, so
  // every value we need is snapshotted into plain strings/numbers here,
  // BEFORE the first layout-dirtying write below — including the fields
  // parseBorder needs, which are handed to it rather than re-read.
  const cs = getComputedStyle(el);
  const borderStyleSource: BorderStyleSource = {
    borderTopStyle: cs.borderTopStyle,
    borderTopWidth: cs.borderTopWidth,
    borderTopColor: cs.borderTopColor,
    borderRightStyle: cs.borderRightStyle,
    borderRightWidth: cs.borderRightWidth,
    borderRightColor: cs.borderRightColor,
    borderBottomStyle: cs.borderBottomStyle,
    borderBottomWidth: cs.borderBottomWidth,
    borderBottomColor: cs.borderBottomColor,
    borderLeftStyle: cs.borderLeftStyle,
    borderLeftWidth: cs.borderLeftWidth,
    borderLeftColor: cs.borderLeftColor,
    borderImageSource: cs.borderImageSource,
  };
  const boxShadow = cs.boxShadow;
  const paddingTop = parseFloat(cs.paddingTop) || 0;
  const paddingRight = parseFloat(cs.paddingRight) || 0;
  const paddingBottom = parseFloat(cs.paddingBottom) || 0;
  const paddingLeft = parseFloat(cs.paddingLeft) || 0;

  // The border box, derived from that same declaration so it costs no extra
  // read, letting the caller's first sync render without measuring. It survives
  // the strip below because the padding compensation adds back exactly the
  // border width it removes, under either box-sizing.
  const size = getLayoutSize(el, cs);

  const innerBorder = parseBorder(el, borderStyleSource);
  const { shadow, innerShadow } = parseBoxShadow(boxShadow);

  // Only strip what we successfully parsed. Wiping unparseable values
  // (currentcolor, oklch(), border-image, ...) without an SVG replacement
  // would silently lose them.
  if (innerBorder) el.style.border = "0";
  if (shadow || innerShadow) el.style.boxShadow = "none";

  // Move the stripped border into padding so the content box keeps its place:
  // on `content-box` the border box would shrink, and on `border-box` the
  // content box would grow outward. Keyed on `innerBorder` so we only shift
  // when the border was actually parsed and stripped — which also means all
  // four sides share its width.
  if (innerBorder) {
    el.style.paddingTop = (paddingTop + innerBorder.width) + "px";
    el.style.paddingRight = (paddingRight + innerBorder.width) + "px";
    el.style.paddingBottom = (paddingBottom + innerBorder.width) + "px";
    el.style.paddingLeft = (paddingLeft + innerBorder.width) + "px";
  }

  const effects: EffectsConfig = {};
  if (innerBorder) effects.innerBorder = innerBorder;
  if (shadow) effects.shadow = shadow;
  if (innerShadow) effects.innerShadow = innerShadow;

  return { effects, size, savedStyles };
}

/** True when `config` defines any renderable effect. */
export function hasEffects(config: EffectsConfig | undefined | null): boolean {
  if (!config) return false;
  return !!(
    config.innerBorder ||
    config.outerBorder ||
    config.middleBorder ||
    config.innerShadow ||
    config.shadow
  );
}

/**
 * Merge auto-extracted and explicit effects. Explicit wins per key, but an
 * explicit `undefined` counts as not set and leaves the extracted effect alone.
 */
export function mergeEffects(
  extracted: ExtractedEffects | undefined,
  explicit: EffectsConfig | undefined,
): EffectsConfig {
  const merged: EffectsConfig = { ...extracted?.effects };
  if (explicit) {
    for (const [key, value] of Object.entries(explicit)) {
      if (value !== undefined) (merged as Record<string, unknown>)[key] = value;
    }
  }
  return merged;
}

/**
 * Restore previously saved inline border/boxShadow/padding styles. An empty
 * saved value clears the inline override so stylesheet rules can reassert.
 */
export function restoreStyles(
  el: HTMLElement,
  saved: ExtractedEffects["savedStyles"],
): void {
  el.style.border = saved.border;
  el.style.boxShadow = saved.boxShadow;
  el.style.paddingTop = saved.paddingTop;
  el.style.paddingRight = saved.paddingRight;
  el.style.paddingBottom = saved.paddingBottom;
  el.style.paddingLeft = saved.paddingLeft;
  for (const [name, value, priority] of saved.inline ?? []) {
    el.style.setProperty(name, value, priority);
  }
}
