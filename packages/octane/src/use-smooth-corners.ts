import { useEffect, useLayoutEffect, useRef } from "octane";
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
  SmoothCornerOptions,
  EffectsConfig,
  ShadowConfig,
  Measured,
  MeasuredSize,
  OverlayOffset,
} from "@lisse/core";
import { subSlot } from "./manual.js";

// `Octane.Ref<T>` is the ref PROP union, not what `useRef` returns.
interface RefObject<T> {
  current: T;
}

/** Use the synchronous client effect without warning during SSR. */
export const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface State {
  el: HTMLElement;
  extracted: ReturnType<typeof extractAndStripEffects> | undefined;
  effectsHandle: ReturnType<typeof createSvgEffects> | undefined;
  shadowHandle: ReturnType<typeof createDropShadow> | undefined;
  anchor: HTMLElement | null;
  didAcquire: boolean;
  unobserveAnchor: (() => void) | undefined;
  pendingSize: MeasuredSize | undefined;
  lastWidth: number;
  lastHeight: number;
  lastSyncKey: string | null;
  lastOffsetX: number;
  lastOffsetY: number;
  fallbackBorderRadius: string | undefined;
  clearedFallbackRadius: boolean;
}

interface Latest {
  options: SmoothCornerOptions;
  effects: EffectsConfig | undefined;
  wrapperRef: RefObject<HTMLElement | null> | undefined;
  skipShadow: boolean;
  onExtractedShadow: UseEffectsOptions["onExtractedShadow"];
  fallbackBorderRadius: string | undefined;
  /** Serialized options, effects and shadow opt-out. */
  key: string;
}

function runSync(s: State, latest: Latest, measured?: Measured | MeasuredSize): void {
  const merged = mergeEffects(s.extracted, latest.effects);
  if (hasEffects(merged)) {
    ensureHandles(s, merged, latest);
  }

  const pending = s.pendingSize;
  s.pendingSize = undefined;
  const { width, height } = measured ?? pending ?? getLayoutSize(s.el);
  if (width <= 0 || height <= 0) return;

  const placed = measured && "offsetLeft" in measured ? measured : undefined;
  const anchored = s.effectsHandle !== undefined;
  const offsetX = anchored ? (placed?.offsetLeft ?? s.el.offsetLeft) : 0;
  const offsetY = anchored ? (placed?.offsetTop ?? s.el.offsetTop) : 0;

  const key = latest.key;
  if (
    width === s.lastWidth &&
    height === s.lastHeight &&
    key === s.lastSyncKey &&
    offsetX === s.lastOffsetX &&
    offsetY === s.lastOffsetY
  ) {
    return;
  }
  s.lastWidth = width;
  s.lastHeight = height;
  s.lastSyncKey = key;
  s.lastOffsetX = offsetX;
  s.lastOffsetY = offsetY;

  s.el.style.clipPath = generateClipPath(width, height, latest.options);
  s.el.setAttribute("data-state", "ready");
  if (s.fallbackBorderRadius !== undefined && !s.clearedFallbackRadius) {
    s.el.style.borderRadius = "";
    s.clearedFallbackRadius = true;
  }

  if (s.effectsHandle) {
    const offset: OverlayOffset = { x: offsetX, y: offsetY };
    s.effectsHandle.update(latest.options, merged, width, height, offset);
    s.shadowHandle?.update(
      latest.options,
      merged.shadow ?? DEFAULT_SHADOW,
      width,
      height,
      offset,
    );
  }
}

function ensureHandles(s: State, merged: EffectsConfig, latest: Latest): void {
  if (!s.anchor) {
    const supplied = latest.wrapperRef?.current;
    const wrapper = supplied && supplied !== s.el ? supplied : null;
    const anchor = wrapper ?? s.el.parentElement;
    if (!anchor) return;
    s.anchor = anchor;
    s.didAcquire = acquirePosition(anchor);
    s.unobserveAnchor = observeAnchor(anchor, s.el);
  }
  if (!s.effectsHandle) {
    s.effectsHandle = createSvgEffects(s.anchor, s.el);
  }
  if (!s.shadowHandle && merged.shadow && !latest.skipShadow) {
    s.shadowHandle = createDropShadow(s.anchor, s.el);
  }
}

export interface UseEffectsOptions {
  wrapperRef?: RefObject<HTMLElement | null>;
  effects?: EffectsConfig;
  autoEffects?: boolean;
  skipShadowHandle?: boolean;
  onExtractedShadow?: (shadow: ShadowConfig | ShadowConfig[] | undefined) => void;
  fallbackBorderRadius?: string;
}

export function useSmoothCorners(
  ref: RefObject<HTMLElement | null>,
  options: SmoothCornerOptions,
  effectsOptions?: UseEffectsOptions,
): void;
export function useSmoothCorners(
  ref: RefObject<HTMLElement | null>,
  options: SmoothCornerOptions,
  slot: symbol,
): void;
export function useSmoothCorners(
  ref: RefObject<HTMLElement | null>,
  options: SmoothCornerOptions,
  effectsOptions: UseEffectsOptions,
  slot: symbol,
): void;
export function useSmoothCorners(
  ref: RefObject<HTMLElement | null>,
  options: SmoothCornerOptions,
  effectsOptionsOrSlot?: UseEffectsOptions | symbol,
  slotArg?: symbol,
): void {
  const slot = typeof effectsOptionsOrSlot === "symbol" ? effectsOptionsOrSlot : slotArg;
  const effectsOptions = typeof effectsOptionsOrSlot === "symbol" ? undefined : effectsOptionsOrSlot;
  const { wrapperRef, effects, autoEffects, skipShadowHandle, onExtractedShadow, fallbackBorderRadius } =
    effectsOptions ?? {};

  const optionsKey = JSON.stringify(options);
  const effectsKey = JSON.stringify(effects ?? null);
  const autoEffectsKey = autoEffects ?? true;
  const skipShadowHandleKey = skipShadowHandle ?? false;

  const latestRef = useRef<Latest>(null!, subSlot(slot, "latest"));
  latestRef.current = {
    options,
    effects,
    wrapperRef,
    skipShadow: skipShadowHandleKey,
    onExtractedShadow,
    fallbackBorderRadius,
    key: `${optionsKey}|${effectsKey}|${skipShadowHandleKey ? 1 : 0}`,
  };

  function extract(s: State, latest: Latest) {
    s.extracted = extractAndStripEffects(s.el);
    s.pendingSize = s.extracted.size;
    latest.onExtractedShadow?.(s.extracted.effects.shadow);
  }

  const stateRef = useRef<State | null>(null, subSlot(slot, "state"));
  // Tears down the attached element; the flag restores its styles. A node the
  // framework has thrown away needs no restoring; one still in the document does.
  const detachRef = useRef<((restore: boolean) => void) | undefined>(
    undefined,
    subSlot(slot, "detach"),
  );

  // A commit can put a new node behind the same ref — `as` changes tag, a
  // wrapper appears, or a conditionally rendered element mounts later — so
  // this runs every commit and re-attaches whenever the ref's element changed.
  useIsoLayoutEffect(
    () => {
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
        fallbackBorderRadius: latestRef.current.fallbackBorderRadius,
        clearedFallbackRadius: false,
      };
      stateRef.current = s;

      const initialMerged = mergeEffects(s.extracted, latestRef.current.effects);
      if (hasEffects(initialMerged)) {
        ensureHandles(s, initialMerged, latestRef.current);
      }

      latestRef.current.onExtractedShadow?.(s.extracted?.effects.shadow);
      const unobserve = observeResize(el, (size) => runSync(s, latestRef.current, size));

      detachRef.current = (restore: boolean) => {
        detachRef.current = undefined;
        unobserve();
        s.unobserveAnchor?.();
        s.effectsHandle?.destroy();
        s.shadowHandle?.destroy();
        if (restore && s.extracted) restoreStyles(el, s.extracted.savedStyles);
        latestRef.current.onExtractedShadow?.(undefined);
        if (s.didAcquire && s.anchor) releasePosition(s.anchor);
        stateRef.current = null;

        if (restore) {
          if (s.clearedFallbackRadius && s.fallbackBorderRadius !== undefined) {
            el.style.borderRadius = s.fallbackBorderRadius;
          }
          el.style.clipPath = savedClipPath;
          el.removeAttribute("data-slot");
          el.removeAttribute("data-state");
        }
      };
    },
    undefined,
    subSlot(slot, "mount"),
  );

  useIsoLayoutEffect(
    () => () => detachRef.current?.(true),
    [],
    subSlot(slot, "unmount"),
  );

  useIsoLayoutEffect(
    () => {
      const s = stateRef.current;
      if (!s) return;
      if (s.lastWidth > 0 && s.el.style.clipPath === "") {
        // Only `style` strings replace the declaration wholesale and clear the
        // clip-path; re-extract before syncing so the border stays stripped.
        if (s.extracted) {
          extract(s, latestRef.current);
        }
        s.lastSyncKey = null;
      }
      runSync(s, latestRef.current);
    },
    undefined,
    subSlot(slot, "commit-sync"),
  );

  useIsoLayoutEffect(
    () => {
      const s = stateRef.current;
      if (!s) return;
      if (skipShadowHandleKey) {
        if (!s.shadowHandle) return;
        s.shadowHandle.destroy();
        s.shadowHandle = undefined;
        latestRef.current.onExtractedShadow?.(s.extracted?.effects.shadow);
      }
      s.lastSyncKey = null;
    },
    [skipShadowHandleKey],
    subSlot(slot, "shadow-toggle"),
  );

  useIsoLayoutEffect(
    () => {
      const s = stateRef.current;
      if (!s) return;
      const hadExtraction = s.extracted !== undefined;
      if (autoEffectsKey && !hadExtraction) {
        extract(s, latestRef.current);
      } else if (!autoEffectsKey && hadExtraction) {
        restoreStyles(s.el, s.extracted!.savedStyles);
        s.extracted = undefined;
        latestRef.current.onExtractedShadow?.(undefined);
      } else {
        return;
      }
      s.lastSyncKey = null;
      runSync(s, latestRef.current);
    },
    [autoEffectsKey],
    subSlot(slot, "auto-effects"),
  );
}
