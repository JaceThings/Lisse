---
"@lisse/core": patch
"@lisse/react": patch
"@lisse/vue": patch
"@lisse/svelte": patch
"@lisse/octane": patch
---

- Explicit `undefined` effect props no longer discard auto-extracted effects.
- Restoring styles now puts back inline border longhands and `var()` padding declarations.
- A border with a `border-image` is left in CSS instead of being extracted and stripped.
- Content-box elements with a scrollbar now include the scrollbar gutter in their measured size, so the clip no longer cuts it off.
- `double` inner and outer borders now draw both lines.
- A spread shadow keeps square corners square instead of rounding them.
- An inset shadow whose spread covers the box now fills it instead of leaving a sliver.
- Border strokes no longer spike past corners with mixed radii.
- Overlay placement resolves the offset parent in the resize read pass, avoiding forced layout in the write pass.
- Resize updates skip SVG attribute writes that do not change a value.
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
