---
"tailess": patch
---

Both plugins find the stylesheet that an `@import` names wherever Tailwind does. With `@import "tailwindcss"` in one of these, no class with a variant had any CSS, and the build was green:

- **A folder**, by its `index.css` or the `style` in its `package.json`: `@import "./styles"`.
- **A linked package that gets Tailwind from another one**, as with pnpm and in a monorepo. What it imports was looked for beside the link, where only its real folder has it.
- **A name that a package matches with a pattern**, under the `style` condition: `"./*": { "style": "./css/*.css" }`. The same goes for `#tw` in your own `imports`.
- **In Vite, a name without `.css`** that is `/src/tw`, or `@/tw` with a `tw.ts` beside `tw.css`.
