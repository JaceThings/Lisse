---
"@lisse/extension": patch
---

**Dialogs no longer freeze while they close.** Many sites play a closing animation, or drag a preview, on a copy of the element. The copy carried the extension's inline styles with it, the extension read them as the site's own, and added its shadow filter and border on top a second time. A dialog with five shadows ended up with ten chained blurs, more than the browser could draw in a frame. The extension now recognises its own styles on a copy and leaves them as they are. Turning it off also gives a copy back the site's styles, where it used to keep the extension's.
