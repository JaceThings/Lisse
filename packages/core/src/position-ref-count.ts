type ManagedProperty = "position" | "isolation";
type RefState = { count: number; saved: string };

const refCounts = new WeakMap<HTMLElement, Partial<Record<ManagedProperty, RefState>>>();

function acquireRef(anchor: HTMLElement, prop: ManagedProperty): void {
  let refs = refCounts.get(anchor);
  if (!refs) refCounts.set(anchor, (refs = {}));
  const state = refs[prop];
  if (state) state.count++;
  else refs[prop] = { count: 1, saved: anchor.style[prop] };
}

function releaseRef(anchor: HTMLElement, prop: ManagedProperty): void {
  const refs = refCounts.get(anchor);
  const state = refs?.[prop];
  if (!state) return;
  if (state.count <= 1) {
    delete refs![prop];
    anchor.style[prop] = state.saved;
  } else {
    state.count--;
  }
}

/**
 * Ensure an anchor is positioned so the SVG effects overlay can sit on it.
 * Ref-counted: already-acquired anchors just increment. A static anchor
 * gets `position: relative` (saving its prior inline position for release)
 * and counts as the first acquire. Returns false when the anchor is
 * non-static but not ours — caller bails out rather than stomp on a
 * user-set style. Pair with `releasePosition`.
 */
export function acquirePosition(anchor: HTMLElement): boolean {
  if (refCounts.get(anchor)?.position) {
    acquireRef(anchor, "position");
    return true;
  }
  const pos = getComputedStyle(anchor).position;
  if (pos !== "static" && pos !== "") return false;
  acquireRef(anchor, "position");
  anchor.style.position = "relative";
  return true;
}

/**
 * Decrement the ref count; the last release restores the inline `position`
 * saved by `acquirePosition`. A no-op when the anchor was never acquired
 * (we mustn't stomp a user-set inline style).
 */
export function releasePosition(anchor: HTMLElement): void {
  releaseRef(anchor, "position");
}

/**
 * Stacking context for a `z-index:-1` sibling — core's drop-shadow SVG, or an
 * adapter's CSS box-shadow div. Ref-counted because a whole grid routinely
 * shares one anchor (saving per handle meant the second captured the first's
 * `isolate` and restored it on teardown), and because both owners hold it at
 * once while a `shadowStrategy` flip hands over.
 */
export function acquireIsolation(anchor: HTMLElement): void {
  acquireRef(anchor, "isolation");
  anchor.style.isolation = "isolate";
}

export function releaseIsolation(anchor: HTMLElement): void {
  releaseRef(anchor, "isolation");
}
