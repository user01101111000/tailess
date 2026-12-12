---
"tailess": patch
---

The README's recipe for publishing a component library had its two lines in the wrong order. `tailess emit` now says when a library ships them that way.

The recipe's `styles.css` put `@source "./dist"` above `@import "./dist/tailess.css"`. CSS ignores an `@import` that follows another statement, and Vite applies that rule when it inlines `@import`s, before a `postcss.config` runs. So a consumer that built with Vite and `@tailwindcss/postcss` got no rule for any class the library builds. Its build passed. The only warning pointed at the consumer's own `@import`, which was right. Tailwind's own `@import` reads one anywhere, so under `@tailwindcss/vite` the stylesheet worked, and the test suite compiled it only that way.

The recipe now has the `@import` first. If you copied it, swap the two lines:

```css
@import "./dist/tailess.css";
@source "./dist";
```

`tailess emit` now warns when a stylesheet your package exports imports the file it wrote from a place where CSS ignores an `@import`. It finds the stylesheet through `exports` or `style`, and also checks the stylesheets that one imports. The exit code does not change. A project's own stylesheet is left alone, because Tailwind reads an `@import` there wherever it is.

`test/integration/library.test.ts` now compiles the consumer both ways. It also holds the README's stylesheet to the one it builds.
