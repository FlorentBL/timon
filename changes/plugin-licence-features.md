---
type: added
---
Plugin authors can list the licence features a plugin needs (`license.features`, plugin API 32): the plugin loads only while the licence includes them, and `ctx.license.entitled(feature)` checks one at any time.
