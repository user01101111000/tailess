---
"tailess": patch
---

Two apps that share a cache directory no longer share a class list, so building them in parallel cannot give one app the other's classes.

Vite gives every root under one `package.json` the same `node_modules/.vite`, and a monorepo can point every app's `tailess/postcss` at one `cacheDir`. Both plugins wrote the list to one file there: the Vite plugin always, and the PostCSS plugin whenever `content`, `extensions` and `ignore` were left at their defaults. In a parallel build (turbo, nx), one app's Tailwind could compile the other app's list. Its own variant classes then had no rule, the runtime marker was there, and nothing was printed.

Each app now writes to a folder of its own under a shared directory, keyed on the roots it scans and its `extensions` and `ignore`. Apps that scan the same thing still share one file. An app that scans its own directory with the defaults, in its own cache, keeps the path it had: `node_modules/.vite/tailess/tailess.css` or `node_modules/.cache/tailess/tailess.css`. A list file an earlier version left in a shared directory is no longer read.

`test/integration/end-to-end.test.ts` builds two Vite roots under one `package.json` at once, and runs two PostCSS apps that share one `cacheDir`, holding the first app until the second has written its list.
