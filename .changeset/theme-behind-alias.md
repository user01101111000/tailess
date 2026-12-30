---
"tailess": patch
---

The Vite plugin reads your theme behind an alias too. If `@import "@/theme.css"` removes a breakpoint, or `@import "@/tw.css"` imports Tailwind with a prefix that no `configure()` names, the build says so, as it does for `./theme.css`. It said nothing before, so with `diagnostics: "error"` such a build fails now.
