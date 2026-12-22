import { useEffect, useLayoutEffect, useRef } from "react";
import {
  generateClipPath,
  createSvgEffects,
  createDropShadow,
  observeResize,
  observeAnchor,
  getLayoutSize,
  DEFAULT_SHADOW,
  extractAndStripEffects,
  restoreStyles,
  acquirePosition,
  releasePosition,
  hasEffects,
  mergeEffects,
} from "@lisse/core";
import type {
  SmoothCornerOptions, EffectsConfig, ShadowConfig, Measured, MeasuredSize, OverlayOffset,
} from "@lisse/core";

/**
 * `useLayoutEffect` on the client, `useEffect` during SSR — mutate the DOM
 * synchronously after layout (no flash of un-clipped corners or un-stripped
 * borders) without triggering React's SSR warning.
 */
export const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function syncEffects(
  options: SmoothCornerOptions,
  merged: EffectsConfig,
  effectsHandle: ReturnType<typeof createSvgEffects>,
  shadowHandle: ReturnType<typeof createDropShadow> | undefined,
  width: number, height: number,
  offset: OverlayOffset,
): void {
  effectsHandle.update(options, merged, width, height, offset);
  // shadowHandle is lazy — border-only consumers never mount the drop-shadow SVG.
  shadowHandle?.update(options, merged.shadow ?? DEFAULT_SHADOW, width, height, offset);
}

interface State {
  el: HTMLElement;
  savedClipPath: string;
  extracted: ReturnType<typeof extractAndStripEffects> | undefined;
  effectsHandle: ReturnType<typeof createSvgEffects> | undefined;
  shadowHandle: ReturnType<typeof createDropShadow> | undefined;
  anchor: HTMLElement | null;
  didAcquire: boolean;
  unobserveAnchor: (() => void) | undefined;
  // Border-box size an extraction just measured, handed to the next sync so it
  // doesn't read the same element's computed style a second time in the same
  // commit — and that second read would be a full style recalc, because the
  // extraction's border/padding strip dirtied style in between. Consumed once
  // (extraction and the sync that follows it are the same layout state);
  // every later sync measures for itself.
  pendingSize: MeasuredSize | undefined;
  // Last-synced snapshot. runSync bails when nothing changed, which keeps
  // the every-commit re-clip at one computed-style read per render. `null`
  // key = invalidated (effects state mutated outside the render keys).
  lastWidth: number;
  lastHeight: number;
  lastSyncKey: string | null;
  lastOffsetX: number;
  lastOffsetY: number;
  // SSR border-radius fallback the wrapper wrote (undefined when the user
  // supplied their own border-radius). CSS intersects border-radius with the
  // clip-path, and the rounded rect is a strict subset of the squircle, so the
  // fallback must be cleared once the clip-path lands or it cancels smoothing
  // on the element's own background. Restored on teardown for remount safety.
  fallbackBorderRadius: string | undefined;
  clearedFallbackRadius: boolean;
}

interface SyncRefs {
  optionsRef: React.MutableRefObject<SmoothCornerOptions>;
  effectsPropRef: React.MutableRefObject<EffectsConfig | undefined>;
  wrapperRefRef: React.MutableRefObject<React.RefObject<HTMLElement | null> | undefined>;
  skipShadowHandleRef: React.MutableRefObject<boolean>;
  onExtractedShadowRef: React.MutableRefObject<
    ((shadow: ShadowConfig | ShadowConfig[] | undefined) => void) | undefined
  >;
  syncKeyRef: React.MutableRefObject<string>;
  fallbackBorderRadiusRef: React.MutableRefObject<string | undefined>;
}

/**
 * Apply the latest corner options and effects. Idempotent and lazy:
 * handles are created on first sight of effects, reused thereafter, and a
 * zero-size element bails out (the next resize tick picks it up).
 */
function runSync(s: State, refs: SyncRefs, measured?: Measured | MeasuredSize): void {
  const merged = mergeEffects(s.extracted, refs.effectsPropRef.current);
  if (hasEffects(merged))
    ensureHandles(s, merged, refs.wrapperRefRef.current, refs.skipShadowHandleRef.current);

  // Resize ticks thread the size the observer measured for this flush, and a
  // just-finished extraction threads the size it already read (see
  // `State.pendingSize`). Only a sync with neither — the every-commit one —
  // reads here, deliberately, for WebKit mid-animation correctness. The
  // pending size is dropped either way: once a caller has threaded its own
  // measurement, an older extraction snapshot can only be staler.
  const pending = s.pendingSize;
  s.pendingSize = undefined;
  const { width, height } = measured ?? pending ?? getLayoutSize(s.el);
  if (width <= 0 || height <= 0) return;

  // In the guard because an anchor can move the element without resizing it;
  // threaded from the read pass so it never becomes a write-pass layout read.
  // An extraction size carries no offsets, on purpose: `offsetLeft` is not a
  // computed-style read, so the mount path is free to take it directly.
  const placed = measured && "offsetLeft" in measured ? measured : undefined;
  const anchored = s.effectsHandle !== undefined;
  const offsetX = anchored ? (placed?.offsetLeft ?? s.el.offsetLeft) : 0;
  const offsetY = anchored ? (placed?.offsetTop ?? s.el.offsetTop) : 0;

  const key = refs.syncKeyRef.current;
  if (
    width === s.lastWidth && height === s.lastHeight && key === s.lastSyncKey &&
    offsetX === s.lastOffsetX && offsetY === s.lastOffsetY
  ) return;
  s.lastWidth = width;
  s.lastHeight = height;
  s.lastSyncKey = key;
  s.lastOffsetX = offsetX;
  s.lastOffsetY = offsetY;

  s.el.style.clipPath = generateClipPath(width, height, refs.optionsRef.current);
  s.el.setAttribute("data-state", "ready");

  // The clip-path is now the silhouette; drop the SSR border-radius fallback so
  // it stops intersecting (and squaring off) the squircle. Only clears the
  // fallback the wrapper wrote — a user-supplied border-radius leaves this unset.
  if (s.fallbackBorderRadius !== undefined && !s.clearedFallbackRadius) {
    s.el.style.borderRadius = "";
    s.clearedFallbackRadius = true;
  }

  if (s.effectsHandle) {
    syncEffects(refs.optionsRef.current, merged, s.effectsHandle, s.shadowHandle, width, height, { x: offsetX, y: offsetY });
  }
}

/**
 * Ensure the overlay handles exist for `merged`. The anchor is captured
 * once so a late-arriving shadow piggy-backs on the same ref-counted
 * position; drop-shadow setup (and its `isolation:isolate` anchor mutation)
 * is skipped for border-only configs. Idempotent, so no path double-acquires.
 */
function ensureHandles(
  s: State,
  merged: EffectsConfig,
  wrapperRef: React.RefObject<HTMLElement | null> | undefined,
  skipShadowHandle: boolean,
): void {
  if (!s.anchor) {
    // A ref aimed at the element itself is ignored: `clip-path` clips its own
    // subtree, so an overlay nested there could never paint an outer border.
    const supplied = wrapperRef?.current;
    const wrapper = supplied && supplied !== s.el ? supplied : null;
    const anchor = wrapper ?? s.el.parentElement;
    if (!anchor) return;
    s.anchor = anchor;
    s.didAcquire = acquirePosition(anchor);
    // An anchor can move the element without resizing it, so the element is
    // re-measured whenever the anchor resizes. The re-measure is queued rather
    // than taken inline because the dispatch runs in the write pass. The
    // anchor's own first dispatch is suppressed: it lands in the same flush
    // that already measured the element for its own subscribe, so re-queueing
    // there would buy nothing and cost the element an extra layout read.
    s.unobserveAnchor = observeAnchor(anchor, s.el);
  }
  if (!s.effectsHandle) {
    s.effectsHandle = createSvgEffects(s.anchor, s.el);
  }
  if (!s.shadowHandle && merged.shadow && !skipShadowHandle) {
    s.shadowHandle = createDropShadow(s.anchor, s.el);
  }
}

export interface UseEffectsOptions {
  wrapperRef?: React.RefObject<HTMLElement | null>;
  effects?: EffectsConfig;
  autoEffects?: boolean;
  /**
   * Opt out of the SVG drop-shadow handle. Set this when you're rendering
   * the shadow yourself — e.g. a CSS `box-shadow` on a sibling element, or
   * any other non-SVG drop-shadow technique — so the hook doesn't also
   * mount an SVG filter or set `isolation:isolate` on the anchor. Border
   * effects and inner shadows are unaffected; any `effects.shadow` config
   * you pass is ignored while this is true.
   *
   * `<SmoothCorners shadowStrategy="box-shadow">` toggles this internally.
   * Default: `false` (SVG drop-shadow active).
   */
  skipShadowHandle?: boolean;
  /**
   * Called whenever the hook auto-extracts (or stops auto-extracting) a
   * CSS `box-shadow` from the consumer element. Receives the parsed
   * shadow chain, or `undefined` when no shadow is currently extracted
   * (initial mount with no CSS shadow, `autoEffects=false`, or unmount).
   *
   * `<SmoothCorners shadowStrategy="box-shadow">` uses this to route an
   * extracted chain into its CSS sibling div when the SVG handle is
   * skipped — without it the extracted shadow would be stripped from the
   * consumer element and never re-rendered.
   */
  onExtractedShadow?: (shadow: ShadowConfig | ShadowConfig[] | undefined) => void;
  /**
   * The inline `border-radius` fallback the caller rendered for SSR/first
   * paint. When set, the hook clears it from the DOM once the clip-path lands
   * (CSS intersects border-radius with clip-path, so leaving it squares off the
   * squircle) and restores it on teardown. Pass `undefined` when the user
   * supplied their own `border-radius` so it's left untouched.
   *
   * `<SmoothCorners>` wires this internally; it's not needed for direct hook use.
   */
  fallbackBorderRadius?: string;
}

/**
 * React hook that applies a smooth-cornered clip-path to a referenced
 * element, kept in sync on resize via a shared ResizeObserver.
 *
 * @remarks
 * `effectsOptions.wrapperRef` must be a stable ref (created with
 * `useRef`). `effects` and `autoEffects` are read by value, so passing a
 * freshly-allocated object each render is fine.
 *
 * @example
 * ```tsx
 * const ref = useRef<HTMLDivElement>(null);
 * useSmoothCorners(ref, { radius: 20, smoothing: 0.6 });
 * return <div ref={ref}>...</div>;
 * ```
 */
export function useSmoothCorners(
  ref: React.RefObject<HTMLElement | null>,
  options: SmoothCornerOptions,
  effectsOptions?: UseEffectsOptions,
): void {
  const { wrapperRef, effects, autoEffects, skipShadowHandle, onExtractedShadow, fallbackBorderRadius } =
    effectsOptions ?? {};

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const effectsPropRef = useRef(effects);
  effectsPropRef.current = effects;

  const wrapperRefRef = useRef(wrapperRef);
  wrapperRefRef.current = wrapperRef;

  // Read via ref so the resize callback sees current value without re-subscribing.
  const skipShadowHandleRef = useRef(skipShadowHandle ?? false);
  skipShadowHandleRef.current = skipShadowHandle ?? false;

  const onExtractedShadowRef = useRef(onExtractedShadow);
  onExtractedShadowRef.current = onExtractedShadow;

  const fallbackBorderRadiusRef = useRef(fallbackBorderRadius);
  fallbackBorderRadiusRef.current = fallbackBorderRadius;

  // Stable signatures for the effect deps. JSON.stringify is safe on these
  // bounded objects; useMemo would never hit since callers pass fresh literals.
  const optionsKey = JSON.stringify(options);
  const effectsKey = JSON.stringify(effects ?? null);
  const autoEffectsKey = autoEffects ?? true;
  const skipShadowHandleKey = skipShadowHandle ?? false;

  // `skipShadowHandleKey` is part of the sync key: toggling the SVG drop-shadow
  // on/off changes the rendered overlay, so a commit that flips only that flag
  // (options/effects unchanged) must still get past runSync's unchanged-key
  // guard and re-run ensureHandles/syncEffects.
  const syncKeyRef = useRef("");
  syncKeyRef.current = `${optionsKey}|${effectsKey}|${skipShadowHandleKey ? 1 : 0}`;

  const refsRef = useRef<SyncRefs>({
    optionsRef, effectsPropRef, wrapperRefRef, skipShadowHandleRef, onExtractedShadowRef, syncKeyRef,
    fallbackBorderRadiusRef,
  });

  // Per-mount state. SVG handles are created lazily on first sync that
  // sees effects and destroyed only on unmount — toggling props on/off
  // doesn't rebuild the overlay.
  const stateRef = useRef<State | null>(null);
  // Tears down the attached element; the flag restores its styles. A node the
  // framework has thrown away needs no restoring; one still in the document does.
  const detachRef = useRef<((restore: boolean) => void) | undefined>(undefined);

  // A commit can put a new node behind the same ref — `as` changes tag, a
  // wrapper appears, or a conditionally rendered element mounts later — so
  // this runs every commit and re-attaches whenever the ref's element changed.
  // `autoEffectsKey` is captured at attach; later toggles are handled by the
  // separate effect below.
  useIsoLayoutEffect(() => {
    const el = ref.current;
    const old = stateRef.current?.el ?? null;
    if (el === old) return;
    if (old) detachRef.current?.(old.isConnected);
    if (!el) return;

    const savedClipPath = el.style.clipPath;
    el.setAttribute("data-slot", "smooth-corners");
    el.setAttribute("data-state", "pending");

    const initialExtracted = autoEffectsKey ? extractAndStripEffects(el) : undefined;

    const s: State = {
      el,
      savedClipPath,
      extracted: initialExtracted,
      effectsHandle: undefined,
      shadowHandle: undefined,
      anchor: null,
      didAcquire: false,
      unobserveAnchor: undefined,
      pendingSize: initialExtracted?.size,
      lastWidth: 0,
      lastHeight: 0,
      lastSyncKey: null,
      lastOffsetX: 0,
      lastOffsetY: 0,
      fallbackBorderRadius: fallbackBorderRadiusRef.current,
      clearedFallbackRadius: false,
    };
    stateRef.current = s;

    // Eager handle creation so the overlay exists before the first resize
    // callback fires, avoiding a frame where it's missing.
    const initialMerged = mergeEffects(s.extracted, effectsPropRef.current);
    if (hasEffects(initialMerged))
      ensureHandles(s, initialMerged, wrapperRefRef.current, skipShadowHandleRef.current);

    onExtractedShadowRef.current?.(s.extracted?.effects.shadow);

    const unobserve = observeResize(el, (size) => runSync(s, refsRef.current, size));

    detachRef.current = (restore: boolean) => {
      detachRef.current = undefined;
      unobserve();
      s.unobserveAnchor?.();
      s.effectsHandle?.destroy();
      s.shadowHandle?.destroy();
      if (restore && s.extracted) restoreStyles(el, s.extracted.savedStyles);
      onExtractedShadowRef.current?.(undefined);
      if (s.didAcquire && s.anchor) releasePosition(s.anchor);
      stateRef.current = null;

      // Restore the SSR fallback we cleared, so an SSR→unmount→remount cycle
      // that reuses this element still shows rounded corners pre-clip-path.
      if (restore) {
        if (s.clearedFallbackRadius && s.fallbackBorderRadius !== undefined) {
          el.style.borderRadius = s.fallbackBorderRadius;
        }

        el.style.clipPath = savedClipPath;
        el.removeAttribute("data-slot");
        el.removeAttribute("data-state");
      }
    };
  });
  useIsoLayoutEffect(() => () => detachRef.current?.(true), []);

  // Re-sync on EVERY commit, not just option changes: renders that resize
  // the element through style props would otherwise wait for the resize
  // observer, which delivers a frame late — painted as a stale clip
  // mid-animation (flat corners on WebKit under load). The snapshot memo in
  // runSync keeps the idle-render cost at a single computed-style read.
  useIsoLayoutEffect(() => {
    const s = stateRef.current;
    if (!s) return;
    runSync(s, refsRef.current);
  });

  // Tear down the SVG drop-shadow handle when the consumer opts out at
  // runtime (e.g. shadowStrategy "svg" → "box-shadow"). Re-creation in the
  // other direction is handled by `ensureHandles` on the next sync.
  useIsoLayoutEffect(() => {
    const s = stateRef.current;
    if (!s) return;
    if (skipShadowHandleKey) {
      if (!s.shadowHandle) return;
      s.shadowHandle.destroy();
      s.shadowHandle = undefined;
      s.lastSyncKey = null; // effects state changed outside the render keys
    } else {
      // Re-enabling the SVG drop-shadow: invalidate so the next sync re-runs
      // ensureHandles (which re-creates the handle) and renders the shadow.
      s.lastSyncKey = null;
    }
  }, [skipShadowHandleKey]);

  useIsoLayoutEffect(() => {
    const s = stateRef.current;
    if (!s) return;
    const hadExtraction = s.extracted !== undefined;
    if (autoEffectsKey && !hadExtraction) {
      s.extracted = extractAndStripEffects(s.el);
      s.pendingSize = s.extracted.size;
    } else if (!autoEffectsKey && hadExtraction) {
      restoreStyles(s.el, s.extracted!.savedStyles);
      s.extracted = undefined;
    } else {
      return;
    }
    onExtractedShadowRef.current?.(s.extracted?.effects.shadow);
    s.lastSyncKey = null; // extraction changed the merged effects
    runSync(s, refsRef.current);
  }, [autoEffectsKey]);
}
