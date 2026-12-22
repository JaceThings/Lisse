---
"@lisse/extension": patch
---

**Outer shadows are back.** The extension turned an outer `box-shadow` into a `drop-shadow()` filter so that clipping the corners wouldn't remove it. A browser clips after it filters, so the shadow was cut off all the same, and the blurs were still drawn. The site's own shadow now stays, and only the corners are clipped. A `drop-shadow()` or `blur()` the site puts on an element is no longer cut off either.

Elements with a shadow that is solid at the edge, such as an unblurred offset, now keep their round corners along with the shadow. They used to lose it.
