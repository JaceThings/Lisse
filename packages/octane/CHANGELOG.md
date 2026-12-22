# @lisse/octane

## 0.1.2

### Patch Changes

- 520200f: - Explicit `undefined` effect props no longer discard auto-extracted effects.
  - Restoring styles now puts back inline border longhands and `var()` padding declarations.
  - A border with a `border-image` is left in CSS instead of being extracted and stripped.
  - Content-box elements with a scrollbar now include the scrollbar gutter in their measured size, so the clip no longer cuts it off.
  - `double` inner and outer borders now draw both lines.
  - A spread shadow keeps square corners square instead of rounding them.
  - An inset shadow whose spread covers the box now fills it instead of leaving a sliver.
  - Border strokes no longer spike past corners with mixed radii.
  - Overlay placement resolves the offset parent in the resize read pass, avoiding forced layout in the write pass.
  - Resize updates skip SVG attribute writes that do not change a value.
  - Resize updates also skip overlay `display` and position writes that do not change a value.
  - Effects and drop-shadow overlays hide while their element has no box (`display: none` or a zero size) and come back in place when the element does.
  - Vue: an overlay added after mount is placed over the element.
  - Svelte: effects attach once a node that had no parent at init is inserted.
  - Vue: a re-render that rewrites the element's inline style no longer drops the clip or extracted border.
  - React: effects follow the ref to a new element when the element swaps, mounts later, or moves.
  - Octane: effects follow the ref to a new element when the element swaps, mounts later, or moves.
  - Svelte: the clip updates when a reactive style string replaces the style attribute.
  - Octane: the clip updates when a style string is replaced.
  - React: a child `asChild` element passing `undefined` for an event handler keeps the parent's handler.
  - Octane: a child `asChild` element passing `undefined` for an event handler keeps the parent's handler.
  - Vue: `asChild` event handlers run every child listener and skip the parent only when the event is default-prevented.
  - Switching a border color between a linear and a radial gradient now renders the new gradient type.
  - Destroying a drop-shadow handle twice no longer drops the stacking context of another shadow on the same anchor.
  - Removing a shadow also removes the `isolation: isolate` it put on the anchor.
  - An inline `position: static` on the anchor is put back when the last effect is torn down.
  - Two copies of Lisse on one page no longer share SVG ids, so an element can't pick up another one's clip or gradient.
  - An error thrown while syncing one element no longer stops the elements after it from updating.
  - React and Octane: switching `shadowStrategy` to `box-shadow` keeps a shadow extracted from CSS.
  - React and Octane: dropping your own `border-radius` no longer leaves the fallback radius cutting the corners.
  - Octane: replacing a `style` string no longer brings the fallback radius back over the clip.
  - React and Octane: the `box-shadow` strategy places the shadow over the element instead of the whole wrapper, and hides it with the element.
  - Vue: turning `autoEffects` on strips the CSS border it redraws.
  - Vue: turning `autoEffects` on no longer leaves your border and padding on the injected wrapper.
  - Vue: `<SmoothCorners>` keeps its clip and effects until a leave transition ends.
  - Vue and Svelte: the overlay follows an element that moves to a new parent.
- Updated dependencies [520200f]
  - @lisse/core@0.7.4

## 0.1.1

### Patch Changes

- Updated dependencies [efe17c1]
  - @lisse/core@0.7.3

## 0.1.0

### Minor Changes

- f178045: Add an Octane adapter with `useSmoothCorners`, `SmoothCorners`, and `Slot`.

### Patch Changes

- 8135ff7: **Flipping `shadowStrategy` no longer strips the wrapper's stacking context.** Two owners were writing `isolation` on the same wrapper: core's drop-shadow handle ref-counted it, and the React and Octane components declared it inline whenever a box-shadow sibling rendered. During the SVG phase the component declared nothing, so core saved `""`. On the flip to `box-shadow` the render committed the component's own `isolation: isolate`, the shadow-toggle effect then destroyed the drop-shadow handle, and its release wrote that saved `""` straight over it — leaving the `z-index: -1` sibling free to paint behind an ancestor background. A fresh `box-shadow` mount was never affected, because core skips the handle entirely there.

  The adapters now hold an isolation count of their own for as long as the sibling is mounted, taken before the handle is torn down, so the shared count never reaches zero mid-handover. `acquireIsolation` and `releaseIsolation` are exported from `@lisse/core` for that, alongside the existing `acquirePosition` and `releasePosition`.

  `@lisse/vue` and `@lisse/svelte` are unaffected — neither ships `shadowStrategy`, so core stays the only writer — and carry the patch only to keep the four linked packages on one version.

- Updated dependencies [8135ff7]
- Updated dependencies [c18f7e1]
  - @lisse/core@0.7.2
