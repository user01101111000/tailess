---
"tailess": minor
---

`tailess check --strict` reads a `webpack.config` and an `rspack.config`, as `tailess doctor` does.

One that hands postcss-loader `@tailwindcss/postcss` without `tailess/postcss`, or with it last, builds a page with no variant class styled. `doctor` failed it, and `check --strict` said that every class has CSS. Both fail it now, and so they do when the list is in a local module, or in a `postcss.config` above the app. A config that names no Tailwind, or takes its plugins from a module the check can't read, still passes.

A `postcss.config` beside it no longer hides that list. postcss-loader runs the file's plugins first and then the config's own, so with nothing but `autoprefixer` in it, the file decides nothing. `doctor` and `check --strict` failed such an app although its `webpack.config` lists tailess and then Tailwind, and every class had its CSS. They pass it now, and `init` leaves it alone.
