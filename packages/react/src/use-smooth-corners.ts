import { useEffect, useLayoutEffect, useRef } from "react";
import {
  generateClipPath,
  createSvgEffects,
  createDropShadow,
  observeResize,
  observeAnchor,
  getLayoutSize,
  DEFAULT_SHADOW,
  isHidden,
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

interface State {
  el: HTMLElement;
  latestRef: { current: Latest };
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
  lastShadow: HTMLElement | null | undefined;
  // SSR border-radius fallback cleared from the element, put back on teardown.
  // CSS intersects border-radius with the clip-path, and the rounded rect is a
  // strict subset of the squircle, so leaving it would cancel smoothing on the
  // element's own background.
  clearedRadius: string | undefined;
}

interface Latest {
  options: SmoothCornerOptions;
  effects: EffectsConfig | undefined;
  wrapperRef: React.RefObject<HTMLElement | null> | undefined;
  boxShadowRef: React.RefObject<HTMLElement | null> | undefined;
  skipShadow: boolean;
  onExtractedShadow: UseEffectsOptions["onExtractedShadow"];
  fallbackBorderRadius: string | undefined;
  /** Serialized options, effects and shadow opt-out. */
  key: string;
}

/**
 * Apply the latest corner options and effects. Idempotent and lazy:
 * handles are created on first sight of effects, reused thereafter, and a
 * zero-size element bails out (the next resize tick picks it up).
 */
function runSync(s: State, latest: Latest, measured?: Measured | MeasuredSize): void {
  const merged = mergeEffects(s.extracted, latest.effects);
  if (hasEffects(merged))
    ensureHandles(s, merged, latest);
  const boxShadow = latest.boxShadowRef?.current;
  if (boxShadow) ensureAnchor(s, latest);

  // Resize ticks thread the size the observer measured for this flush, and a
  // just-finished extraction threads the size it already read (see
  // `State.pendingSize`). Only a sync with neither — the every-commit one —
  // reads here, deliberately, for WebKit mid-animation correctness. The
  // pending size is dropped either way: once a caller has threaded its own
  // measurement, an older extraction snapshot can only be staler.
  const pending = s.pendingSize;
  s.pendingSize = undefined;
  const { width, height } = measured ?? pending ?? getLayoutSize(s.el);
  const boxless = width <= 0 || height <= 0;
  if (boxShadow) boxShadow.style.display = boxless || isHidden(s.el) ? "none" : "";
  if (boxless) return;

  // In the guard because an anchor can move the element without resizing it;
  // threaded from the read pass so it never becomes a write-pass layout read.
  // An extraction size carries no offsets, on purpose: `offsetLeft` is not a
  // computed-style read, so the mount path is free to take it directly.
  const placed = measured && "offsetLeft" in measured ? measured : undefined;
  const anchored = s.effectsHandle !== undefined || !!boxShadow;
  const offsetX = anchored ? (placed?.offsetLeft ?? s.el.offsetLeft) : 0;
  const offsetY = anchored ? (placed?.offsetTop ?? s.el.offsetTop) : 0;

  const key = latest.key;
  if (
    width === s.lastWidth && height === s.lastHeight && key === s.lastSyncKey &&
    offsetX === s.lastOffsetX && offsetY === s.lastOffsetY && boxShadow === s.lastShadow
  ) return;
  s.lastWidth = width;
  s.lastHeight = height;
  s.lastSyncKey = key;
  s.lastOffsetX = offsetX;
  s.lastOffsetY = offsetY;
  s.lastShadow = boxShadow;

  s.el.style.clipPath = generateClipPath(width, height, latest.options);
  s.el.setAttribute("data-state", "ready");

  // The clip-path is now the silhouette; drop the SSR border-radius fallback so
  // it stops intersecting (and squaring off) the squircle. Only clears the
  // fallback the wrapper wrote — a user-supplied border-radius leaves this unset.
  const fallback = latest.fallbackBorderRadius;
  if (fallback !== s.clearedRadius) {
    if (fallback !== undefined) s.el.style.borderRadius = "";
    s.clearedRadius = fallback;
  }

  if (boxShadow) {
    boxShadow.style.inset = `${offsetY}px auto auto ${offsetX}px`;
    boxShadow.style.width = `${width}px`;
    boxShadow.style.height = `${height}px`;
  }

  if (s.effectsHandle) {
    const offset: OverlayOffset = { x: offsetX, y: offsetY };
    s.effectsHandle.update(latest.options, merged, width, height, offset);
    // shadowHandle is lazy — border-only consumers never mount the drop-shadow SVG.
    s.shadowHandle?.update(latest.options, merged.shadow ?? DEFAULT_SHADOW, width, height, offset);
  }
}

// Every mounted instance queues its commit sync here, so one microtask can
// measure all changed elements before any instance writes its clip-path. That
// keeps a commit at one style recalculation for the whole tree rather than one
// per squircle, while still re-clipping before the browser paints.
const commitQueue = new Set<State>();
let commitFlushScheduled = false;

function flushCommitQueue(): void {
  commitFlushScheduled = false;
  const entries = [...commitQueue];
  commitQueue.clear();

  // READ PASS: snapshot every live element's size and anchored offsets before any style write.
  const measurements = entries.map((s): Measured | MeasuredSize => {
    const size = s.pendingSize ?? getLayoutSize(s.el);
    return s.effectsHandle !== undefined || !!s.latestRef.current.boxShadowRef?.current
      ? { ...size, offsetLeft: s.el.offsetLeft, offsetTop: s.el.offsetTop }
      : size;
  });

  // WRITE PASS: apply every clip with the snapshotted measurements.
  for (let i = 0; i < entries.length; i++) {
    const s = entries[i];
    runSync(s, s.latestRef.current, measurements[i]);
  }
}

function queueCommitSync(s: State): void {
  // A second commit before the microtask runs has superseded whatever the
  // first one measured: an extraction snapshot from the earlier layout state
  // can be stale now, so let this flush take a fresh read.
  if (commitQueue.has(s)) s.pendingSize = undefined;
  commitQueue.add(s);
  if (commitFlushScheduled) return;
  commitFlushScheduled = true;
  queueMicrotask(flushCommitQueue);
}

/**
 * Ensure the overlay handles exist for `merged`. The anchor is captured
 * once so a late-arriving shadow piggy-backs on the same ref-counted
 * position; drop-shadow setup (and its `isolation:isolate` anchor mutation)
 * is skipped for border-only configs. Idempotent, so no path double-acquires.
 */
function ensureAnchor(s: State, latest: Latest): HTMLElement | null {
  if (!s.anchor) {
    // A ref aimed at the element itself is ignored: `clip-path` clips its own
    // subtree, so an overlay nested there could never paint an outer border.
    const supplied = latest.wrapperRef?.current;
    const wrapper = supplied && supplied !== s.el ? supplied : null;
    const anchor = wrapper ?? s.el.parentElement;
    if (!anchor) return null;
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
  return s.anchor;
}

function ensureHandles(s: State, merged: EffectsConfig, latest: Latest): void {
  const anchor = ensureAnchor(s, latest);
  if (!anchor) return;
  if (!s.effectsHandle) {
    s.effectsHandle = createSvgEffects(anchor, s.el);
  }
  if (!s.shadowHandle && merged.shadow && !latest.skipShadow) {
    s.shadowHandle = createDropShadow(anchor, s.el);
  }
}

export interface UseEffectsOptions {
  wrapperRef?: React.RefObject<HTMLElement | null>;
  /**
   * The element carrying the CSS `box-shadow` in place of the SVG handle.
   * The hook keeps it over the clipped element, which need not fill the
   * wrapper. `<SmoothCorners shadowStrategy="box-shadow">` wires this
   * internally.
   */
  boxShadowRef?: React.RefObject<HTMLElement | null>;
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
  const { wrapperRef, effects, autoEffects, skipShadowHandle, onExtractedShadow, fallbackBorderRadius, boxShadowRef } =
    effectsOptions ?? {};

  // Stable signatures for the effect deps. JSON.stringify is safe on these
  // bounded objects; useMemo would never hit since callers pass fresh literals.
  const optionsKey = JSON.stringify(options);
  const effectsKey = JSON.stringify(effects ?? null);
  const autoEffectsKey = autoEffects ?? true;
  const skipShadowHandleKey = skipShadowHandle ?? false;

  // `skipShadowHandleKey` is part of the sync key: toggling the SVG drop-shadow
  // on/off changes the rendered overlay, so a commit that flips only that flag
  // (options/effects unchanged) must still get past runSync's unchanged-key
  // guard and re-run ensureHandles and update the handles.
  // Read via ref so the resize callback sees current value without re-subscribing.
  const latestRef = useRef<Latest>(null!);
  latestRef.current = {
    options,
    effects,
    wrapperRef,
    boxShadowRef,
    skipShadow: skipShadowHandleKey,
    onExtractedShadow,
    fallbackBorderRadius,
    key: `${optionsKey}|${effectsKey}|${skipShadowHandleKey ? 1 : 0}|${fallbackBorderRadius}`,
  };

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
      latestRef,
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
      lastShadow: undefined,
      clearedRadius: undefined,
    };
    stateRef.current = s;

    // Eager handle creation so the overlay exists before the first resize
    // callback fires, avoiding a frame where it's missing.
    const initialMerged = mergeEffects(s.extracted, latestRef.current.effects);
    if (hasEffects(initialMerged))
      ensureHandles(s, initialMerged, latestRef.current);

    latestRef.current.onExtractedShadow?.(s.extracted?.effects.shadow);

    const unobserve = observeResize(el, (size) => runSync(s, latestRef.current, size));

    detachRef.current = (restore: boolean) => {
      detachRef.current = undefined;
      commitQueue.delete(s);
      unobserve();
      s.unobserveAnchor?.();
      s.effectsHandle?.destroy();
      s.shadowHandle?.destroy();
      if (restore && s.extracted) restoreStyles(el, s.extracted.savedStyles);
      latestRef.current.onExtractedShadow?.(undefined);
      if (s.didAcquire && s.anchor) releasePosition(s.anchor);
      stateRef.current = null;

      // Restore the SSR fallback we cleared, so an SSR→unmount→remount cycle
      // that reuses this element still shows rounded corners pre-clip-path.
      if (restore) {
        if (s.clearedRadius !== undefined) el.style.borderRadius = s.clearedRadius;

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
  // mid-animation (flat corners on WebKit under load). Batched in a shared
  // microtask so all measurements happen before any clip-path write; the
  // snapshot memo in runSync keeps each idle instance at one computed-style
  // read.
  useIsoLayoutEffect(() => {
    const s = stateRef.current;
    if (!s) return;
    queueCommitSync(s);
  });

  // Tear down the SVG drop-shadow handle when the consumer opts out at
  // runtime (e.g. shadowStrategy "svg" → "box-shadow"); re-enabling it is
  // handled by `ensureHandles` on the next sync. Either direction invalidates
  // the sync key — effects state changed outside the render keys.
  useIsoLayoutEffect(() => {
    const s = stateRef.current;
    if (!s) return;
    if (skipShadowHandleKey) {
      if (!s.shadowHandle) return;
      s.shadowHandle.destroy();
      s.shadowHandle = undefined;
      latestRef.current.onExtractedShadow?.(s.extracted?.effects.shadow);
    }
    s.lastSyncKey = null;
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
    latestRef.current.onExtractedShadow?.(s.extracted?.effects.shadow);
    s.lastSyncKey = null; // extraction changed the merged effects
    // The commit effect above already queued this render. Run sync now with
    // the freshly extracted pending size and cancel the queued duplicate.
    commitQueue.delete(s);
    runSync(s, latestRef.current);
  }, [autoEffectsKey]);
}
