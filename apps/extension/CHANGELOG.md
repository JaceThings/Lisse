# @lisse/extension

## 0.1.14

### Patch Changes

- d3eab7d: The active border now follows the selected element when its state changes. Content added later inside a rounded box is no longer cut off at the edge.

## 0.1.13

### Patch Changes

- 3023763: **Dialogs no longer freeze while they close.** Many sites play a closing animation, or drag a preview, on a copy of the element. The copy carried the extension's inline styles with it, the extension read them as the site's own, and added its shadow filter and border on top a second time. A dialog with five shadows ended up with ten chained blurs, more than the browser could draw in a frame. The extension now recognises its own styles on a copy and leaves them as they are. Turning it off also gives a copy back the site's styles, where it used to keep the extension's.
- 863cc45: **Outer shadows are back.** The extension turned an outer `box-shadow` into a `drop-shadow()` filter so that clipping the corners wouldn't remove it. A browser clips after it filters, so the shadow was cut off all the same, and the blurs were still drawn. The site's own shadow now stays, and only the corners are clipped. A `drop-shadow()` or `blur()` the site puts on an element is no longer cut off either.

  Elements with a shadow that is solid at the edge, such as an unblurred offset, now keep their round corners along with the shadow. They used to lose it.

- Updated dependencies [520200f]
  - @lisse/core@0.7.4

## 0.1.12

### Patch Changes

- Updated dependencies [efe17c1]
  - @lisse/core@0.7.3

## 0.1.11

### Patch Changes

- 106b49d: **Elements no longer flicker on sites that transition `box-shadow`.** Every inline write the extension made echoed back through its own `MutationObserver`, which queued the element again, which wrote again — a loop that never settled. Each pass released the owned `box-shadow: none` to read the site's value, and on any element with a `box-shadow` transition (Primer, Tailwind's `transition-all`) that release started a transition the next write cancelled, so the shadow toggled every frame. The observer now skips style records that match the extension's last write, and any `box-shadow` transition a pass starts is cancelled before paint.

## 0.1.10

### Patch Changes

- 1fae38d: **Input borders no longer shift on GitHub and other Primer-styled sites.** Two separate causes, both visible on `github.com/settings/profile`.

  - **The stroke layer inherited the site's `background-position`.** Primer sets `background-position: right 8px center` on `.form-control` for its validation icon. The SVG border was appended as a new background layer but every other background longhand was copied by hand in six places, and `position` was the one that got missed — so our stroke rode the site's offset and drew 8px left of the element's real edge. All six longhands now travel as one `BackgroundInput` object through a single read and a single write, and our layer is pinned at `0% 0%`.
  - **The site's inset `box-shadow` kept painting beside the stroke.** Primer's `inset 0 1px 0 rgba(1,4,9,.24)` outranked our inline `box-shadow: none`, so a second, unclipped edge stayed on screen. The hide is now written with `important` priority, and it is released before each read pass so `:focus` rings are measured from the site's own value rather than ours.

- Updated dependencies [8135ff7]
- Updated dependencies [c18f7e1]
  - @lisse/core@0.7.2

## 0.1.9

### Patch Changes

- Updated dependencies [ee659b8]
  - @lisse/core@0.7.1

## 0.1.8

### Patch Changes

- Updated dependencies [6792031]
  - @lisse/core@0.7.0

## 0.1.6

### Patch Changes

- Updated dependencies [d2ebc30]
- Updated dependencies [1494a0c]
  - @lisse/core@0.6.3

## 0.1.5

### Patch Changes

- Updated dependencies [7a5d7bd]
  - @lisse/core@0.6.2

## 0.1.4

### Patch Changes

- 75bb0fc: First release since 0.1.2 — the store builds were never updated for 0.1.3, so this collects three fixes that never reached users.

  - **Stand down on pages that already ship Lisse.** The extension looks for the `[data-slot="smooth-corners"]` marker that every framework binding stamps on the elements it manages; finding it, it undoes everything it has applied, disconnects its observers and stops. Previously the page's own Lisse and the extension clipped the same elements, so corners on sites built with Lisse were smoothed twice and rendered chopped.
  - **Pixel-snap the border stroke.** Browsers snap a native border's edges to the nearest device-pixel line at paint time. The SVG stroke now snaps with the same rounding, so borders no longer land dim or a whole device pixel off at fractional geometry.
  - **Declare data collection for AMO.** The Firefox manifest carries `browser_specific_settings.gecko.data_collection_permissions` (`required: ["none"]`), which Mozilla now requires on submission.

  Also picks up `@lisse/core@0.6.0` — per-corner curve types (`arc`, `squircle`, `superellipse`, `clothoid`).

- Updated dependencies [cf56f97]
  - @lisse/core@0.6.1

## 0.1.3

### Patch Changes

- Updated dependencies [e4820bb]
- Updated dependencies [b229eb0]
  - @lisse/core@0.6.0
