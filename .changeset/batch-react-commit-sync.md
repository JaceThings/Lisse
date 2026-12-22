---
"@lisse/react": patch
---

Batch the commit-time re-sync in a shared microtask so a render with many `SmoothCorners` instances measures every element before writing any `clip-path`. This avoids one forced style recalculation per instance when a parent resize touches a long list.
