---
"tailess": patch
---

A package's stylesheet is found where two patterns in its `exports` start the same. With these, `@import "@acme/ui/theme.css"` was looked for under the first, which has a script:

```json
{ "./*": "./js/*.js", "./*.css": { "style": "./css/*.css" } }
```

If that stylesheet is the one that imports Tailwind, the build passed and no variant class had CSS. The longer pattern wins now, as it does in Node and in Tailwind.
