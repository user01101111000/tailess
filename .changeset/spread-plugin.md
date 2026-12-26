---
"tailess": patch
---

`tailess doctor` and `tailess check --strict` no longer fail a Vite config that spreads the plugin into an object: `{ ...tailess(), apply: "build" }`, which is how Vite's docs limit a plugin to a build. Every class had its CSS, and both said that the config does not call the plugin.

With `apply: "serve"` the plugin runs in dev alone, and a build has no rule for any variant class. That still fails, and `doctor` now names the reason.
