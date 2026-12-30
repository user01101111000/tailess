---
"tailess": patch
---

Two stylesheets are read to the end:

- **One with `@source "../ui/*.js"`.** The `/*` in it was taken for the start of a comment, so the plugins and `tailess check` missed what your `@theme` declares from there to the end of the next comment. If that removes a breakpoint, `check --strict` fails now where it passed.
- **One that inlines a font of 8 MB or more**, imported by the app's own. It ended a PostCSS build in `Maximum call stack size exceeded`.
