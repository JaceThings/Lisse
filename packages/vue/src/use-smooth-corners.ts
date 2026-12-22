import {
  watch,
  computed,
  onMounted,
  onUpdated,
  onUnmounted,
  getCurrentInstance,
  unref,
  type Ref,
  type MaybeRef,
} from "vue";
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
  Measured,
  MeasuredSize,
  OverlayOffset,
} from "@lisse/core";

export interface UseEffectsOptions {
  wrapper?: Ref<HTMLElement | null>;
  effects?: MaybeRef<EffectsConfig>;
  autoEffects?: MaybeRef<boolean>;
  /**
   * The inline `border-radius` fallback the caller rendered for SSR/first
   * paint. CSS intersects border-radius with clip-path, and the rounded rect
   * is a strict subset of the squircle, so once the clip-path lands the
   * fallback must go or it squares off the corners. Pass `undefined` when the
   * user supplied their own border-radius. Cleared from the DOM in `syncAll`
   * and restored on teardown.
   *
   * A ref, because under `asChild` the caller only learns the child's own
   * border-radius while rendering — always before the clip-path lands, which
   * is the only time this is read.
   */
  fallbackBorderRadius?: MaybeRef<string | undefined>;
  /**
   * Flipped `true` when the clip-path first lands, so the component can stop
   * emitting the fallback border-radius. Vue re-patches every inline style key
   * on each render, so an imperative clear alone would be undone on the next
   * re-render — the component drops the binding based on this flag instead.
   * Reset to `false` on teardown.
   */
  clipPathApplied?: Ref<boolean>;
}

function unrefOr<T, D>(r: MaybeRef<T> | undefined, fallback: D): T | D {
  return r !== undefined ? unref(r) : fallback;
}

const STRIPPED = ["border", "boxShadow", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"] as const;

// Applies a smooth-cornered clip-path to a template ref, reactive to option
// changes and auto-resizing via a shared ResizeObserver.
export function useSmoothCorners(
  target: Ref<HTMLElement | null>,
  options: MaybeRef<SmoothCornerOptions>,
  effectsOptions?: UseEffectsOptions,
): void {
  let unobserve: (() => void) | undefined;
  // Captured at setup so cleanup restores onto the exact element we mutated,
  // even if target.value is reassigned before cleanup.
  let attachedEl: HTMLElement | null = null;
  let savedClipPath: string | undefined;

  let effectsHandle: ReturnType<typeof createSvgEffects> | undefined;
  let shadowHandle: ReturnType<typeof createDropShadow> | undefined;
  let extractedResult: ReturnType<typeof extractAndStripEffects> | undefined;
  // Inline values read back right after extraction, so a re-render that
  // rewrites them (Vue re-patches every style key) can be detected.
  let stripped: string[] | undefined;
  // The clip-path read back right after syncAll writes it; a re-render with a
  // string `style` replaces cssText and clears it to "".
  let appliedClip = "";
  // Captured at attach so cleanup releases the same element we acquired on,
  // even if the target is reparented before unmount.
  let attachedAnchor: HTMLElement | null = null;
  let didAcquire = false;
  let unobserveAnchor: (() => void) | undefined;

  // Change guard: syncAll bails when width, height, and the serialized
  // options/effects key are all unchanged, so no-op reactive/resize ticks
  // issue zero regenerations and zero DOM writes. lastSyncKey starts null and
  // is reset in cleanup, so a fresh setup (including an autoEffects toggle,
  // which re-runs setup) always re-syncs once.
  let lastWidth = 0;
  let lastHeight = 0;
  let lastSyncKey: string | null = null;
  let lastOffsetX = 0;
  let lastOffsetY = 0;
  // Whether we've cleared the SSR border-radius fallback for the current setup.
  let clearedFallbackRadius = false;
  // The border-box size `extractAndStripEffects` already measured, handed to
  // the next syncAll and then cleared. Extraction pays for a computed-style
  // declaration on the element and reads its size off that same declaration;
  // without this, the sync that fires immediately after setup() (the option and
  // effect watchers, which run right after the element is attached) paid for a
  // second full computed-style read of an element nothing had resized.
  let pendingSize: MeasuredSize | undefined;

  // Vue's computed caches these, so JSON.stringify runs at most once per
  // underlying change, not per tick.
  const optionsKey = computed(() => JSON.stringify(unref(options)));
  const effectsKey = computed(() =>
    JSON.stringify(unrefOr(effectsOptions?.effects, null)),
  );
  const syncKey = computed(() => `${optionsKey.value}|${effectsKey.value}`);

  // Read the inline values back right after extraction so a later re-render
  // rewriting them can be detected.
  function extract(el: HTMLElement) {
    extractedResult = extractAndStripEffects(el);
    pendingSize = extractedResult.size;
    stripped = STRIPPED.map((p) => el.style[p]);
  }

  // Attach or top-up the effects overlay. The anchor is captured once and
  // reused, so a late-arriving shadow piggy-backs on the same ref-counted
  // position. Drop-shadow nodes are created only when a shadow config exists.
  function ensureHandles(el: HTMLElement, merged: EffectsConfig): void {
    if (!attachedAnchor) {
      // A ref aimed at the element itself is ignored: `clip-path` clips its own
      // subtree, so an overlay nested there could never paint an outer border.
      const supplied = unrefOr(effectsOptions?.wrapper, null);
      const wrapper = supplied && supplied !== el ? supplied : null;
      const anchor = wrapper ?? el.parentElement;
      if (!anchor) return;
      attachedAnchor = anchor;
      didAcquire = acquirePosition(anchor);
      // An anchor can move the element without resizing it. Runs in the write
      // pass, so measure nothing — re-queue instead. The anchor's first
      // dispatch is suppressed by observeAnchor: it lands in the same flush
      // that already measured the element for its own subscribe, so re-queueing
      // there would only buy the element a second identical measurement.
      unobserveAnchor = observeAnchor(anchor, el);
    }
    if (!effectsHandle) {
      effectsHandle = createSvgEffects(attachedAnchor, el);
    }
    if (!shadowHandle && merged.shadow) {
      shadowHandle = createDropShadow(attachedAnchor, el);
    }
  }

  function syncAll(measured?: Measured | MeasuredSize) {
    const el = attachedEl;
    if (!el) return;
    const size = measured ?? pendingSize ?? getLayoutSize(el);
    pendingSize = undefined;
    const { width, height } = size;
    if (width <= 0 || height <= 0) return;

    const merged = mergeEffects(extractedResult, unrefOr(effectsOptions?.effects, undefined));
    // A handle created now also positions its anchor for the first time, so a
    // flush measured before that has stale offsets.
    const anchored = effectsHandle !== undefined;
    if (hasEffects(merged)) ensureHandles(el, merged);

    // In the guard because an anchor can move the element without resizing it;
    // threaded from the read pass so it never becomes a write-pass layout read.
    // A size threaded out of extraction carries no offsets on purpose —
    // `offsetLeft`/`offsetTop` are not computed-style reads, so taking them
    // directly here costs nothing this pass was trying to save.
    const placed = anchored && measured && "offsetLeft" in measured ? measured : undefined;
    const offsetX = effectsHandle ? (placed?.offsetLeft ?? el.offsetLeft) : 0;
    const offsetY = effectsHandle ? (placed?.offsetTop ?? el.offsetTop) : 0;

    const key = syncKey.value;
    if (
      width === lastWidth && height === lastHeight && key === lastSyncKey &&
      offsetX === lastOffsetX && offsetY === lastOffsetY
    ) return;
    lastWidth = width;
    lastHeight = height;
    lastSyncKey = key;
    lastOffsetX = offsetX;
    lastOffsetY = offsetY;

    el.style.clipPath = generateClipPath(width, height, unref(options));
    appliedClip = el.style.clipPath;
    el.setAttribute("data-state", "ready");

    // The clip-path is the silhouette now; drop the SSR border-radius fallback
    // so it stops intersecting (squaring off) the squircle. Clear it in the DOM
    // and flip the reactive flag so the component stops re-emitting it.
    if (unrefOr(effectsOptions?.fallbackBorderRadius, undefined) !== undefined && !clearedFallbackRadius) {
      el.style.borderRadius = "";
      clearedFallbackRadius = true;
    }
    if (effectsOptions?.clipPathApplied && !effectsOptions.clipPathApplied.value) {
      effectsOptions.clipPathApplied.value = true;
    }

    const offset: OverlayOffset = { x: offsetX, y: offsetY };
    effectsHandle?.update(unref(options), merged, width, height, offset);
    shadowHandle?.update(
      unref(options),
      merged.shadow ?? DEFAULT_SHADOW,
      width,
      height,
      offset,
    );
  }

  // `force` re-attaches even when the element is unchanged, for the autoEffects
  // toggle: that flips whether CSS effects are extracted and stripped, so the
  // whole extraction lifecycle has to run again on the same element.
  function setup(force = false) {
    const el = unref(target);
    // Vue re-normalizes a vnode's `ref` into a fresh object on every render, so
    // the template ref is nulled and re-set — and this watcher fires — on
    // re-renders that never changed the element. Re-attaching then would clear
    // the clip-path and destroy the SVG handles until the next observer tick, a
    // visible flash of square corners on any unrelated state change. The
    // element we are already attached to needs nothing.
    if (!force && el && el === attachedEl) return;
    cleanup();
    if (!el) return;

    attachedEl = el;
    savedClipPath = el.style.clipPath;
    el.setAttribute("data-slot", "smooth-corners");
    el.setAttribute("data-state", "pending");

    // Auto-extract CSS effects before first sync so handles are created with
    // the merged config on the first observeResize tick.
    if (unrefOr(effectsOptions?.autoEffects, true)) {
      extract(el);
    }

    // Eager handle creation so the overlay exists before the resize observer's
    // first callback fires.
    const merged = mergeEffects(extractedResult, unrefOr(effectsOptions?.effects, undefined));
    if (hasEffects(merged)) ensureHandles(el, merged);

    unobserve = observeResize(el, syncAll);
  }

  function cleanup() {
    unobserve?.();
    unobserve = undefined;
    unobserveAnchor?.();
    unobserveAnchor = undefined;

    effectsHandle?.destroy();
    effectsHandle = undefined;
    shadowHandle?.destroy();
    shadowHandle = undefined;

    if (attachedEl && extractedResult) {
      restoreStyles(attachedEl, extractedResult.savedStyles);
    }
    extractedResult = undefined;
    stripped = undefined;
    appliedClip = "";

    if (didAcquire && attachedAnchor) {
      releasePosition(attachedAnchor);
    }
    attachedAnchor = null;
    didAcquire = false;

    // Invalidate the change guard so the next setup re-syncs from scratch
    // (e.g. after an autoEffects toggle resets the effect lifecycle).
    lastWidth = 0;
    lastHeight = 0;
    lastSyncKey = null;
    lastOffsetX = 0;
    lastOffsetY = 0;
    // A size measured for an element we are detaching from must not be handed
    // to the next setup's first sync, which may be attached to a different one.
    pendingSize = undefined;

    clearedFallbackRadius = false;
    // We deliberately do NOT restore the SSR border-radius fallback here, nor
    // reset `clipPathApplied`. Vue re-runs setup()→cleanup() on every
    // re-render (the `watch(target)` fires), and a real unmount → remount builds
    // a fresh component with a fresh `clipPathApplied = ref(false)` that re-emits
    // the fallback on its own. Restoring/resetting here would instead resurrect
    // the fallback on every re-render and re-square the squircle.

    if (attachedEl) {
      attachedEl.style.clipPath = savedClipPath ?? "";
      attachedEl.removeAttribute("data-slot");
      attachedEl.removeAttribute("data-state");
    }
    attachedEl = null;
    savedClipPath = undefined;
  }

  // Vue re-patches every key of an object `style` on each re-render, and
  // replaces cssText for a string `style`, so our stripped declarations (and a
  // string style's clip-path) come back authored. Reclaim them.
  function reclaimStyles() {
    const el = attachedEl;
    if (!el) return;
    // `<Teleport>` can move the element without replacing it.
    if (attachedAnchor && !attachedAnchor.contains(el)) return setup(true);
    const wiped = appliedClip !== "" && el.style.clipPath === "";
    const rewritten = !!stripped && STRIPPED.some((p, i) => el.style[p] !== stripped![i]);
    if (!wiped && !rewritten) return;
    if (extractedResult) {
      if (!wiped) {
        // Put the author's new state back over the extracted snapshot before
        // re-extracting. Border is not collected: extraction is a mount-time
        // snapshot, and a longhand patched onto the stripped border does not
        // read back as a usable shorthand.
        const authored = STRIPPED.map((p) => el.style[p]);
        restoreStyles(el, extractedResult.savedStyles);
        STRIPPED.forEach((p, i) => {
          // An empty padding is a `var()` shorthand hiding its longhands.
          if (i > 0 && authored[i] !== stripped![i] && (i === 1 || authored[i] !== "")) el.style[p] = authored[i];
        });
      }
      // When wiped, the new declaration is entirely the author's; nothing to restore.
      extract(el);
    }
    lastSyncKey = null;
    syncAll();
  }

  // Wrapped so the watcher's (newValue, oldValue) args aren't mistaken for
  // `force`.
  watch(() => unref(target), () => setup());
  // Watch the cheap serialized keys, not the deep trees. Wrapped so the
  // watcher's (newValue, oldValue) args aren't mistaken for a border-box size;
  // watcher-driven syncs always re-measure.
  watch(optionsKey, () => syncAll());
  if (effectsOptions?.effects) {
    watch(effectsKey, () => syncAll());
  }
  // Re-run setup (not just syncAll) when autoEffects toggles so the extraction
  // lifecycle — stripping / restoring CSS — stays correct.
  if (effectsOptions?.autoEffects !== undefined) {
    watch(() => unref(effectsOptions!.autoEffects!), () => setup(true));
  }

  onMounted(() => setup());
  onUpdated(reclaimStyles);
  // A leave transition keeps the element on screen after its component is gone,
  // so the clip and overlay stay until it leaves the document. An element from
  // outside the component isn't leaving and is released right away.
  const instance = getCurrentInstance();
  onUnmounted(() => {
    const el = attachedEl;
    if (!el?.isConnected || !(instance?.vnode.el as Node | null)?.contains(el)) return cleanup();
    const observer = new MutationObserver(() => {
      if (el.isConnected) return;
      observer.disconnect();
      cleanup();
    });
    observer.observe(el.getRootNode(), { childList: true, subtree: true });
  });
}
