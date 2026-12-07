---
"tailess": minor
---

On Vite, use `tailess/vite` however Tailwind is compiled — with `@tailwindcss/postcss` in a
`postcss.config` too. The README used to call `tailess/postcss` the right plugin there, and
it builds every class, but Vite's dev server rebuilds a stylesheet only when a file it
already depends on changes: a variant class in a file created while it ran — a new story, a page
found by `import.meta.glob` — had no CSS until another file was saved. The Vite plugin has
the dev server's watcher, and follows it.

```ts
// vite.config.ts — Tailwind stays in postcss.config, so no tailwindcss() here
import tailess from "tailess/vite";

export default defineConfig({ plugins: [tailess()] });
```

- `tailess/postcss` steps aside for a stylesheet `tailess/vite` already put the list in, so
  a `postcss.config` shared with Next.js, as under Storybook's `nextjs-vite`, can keep it.
  It adds nothing there, costs Vite no glob of the project, and no longer reports as
  unstyled, when listed after Tailwind's, the classes the Vite plugin did hand over.
- Running in Vite's dev server without the Vite plugin, `tailess/postcss` says so once,
  with the fix. Builds, other hosts and `diagnostics: "off"` stay quiet.
- `tailess doctor` and `init` read a Vite project as one: they ask for `tailess()` in the
  Vite config even when Tailwind comes from PostCSS. One already wired with
  `tailess/postcss` passes, exit `0`, with a note about new files, and `--json` gives
  `host: "vite"`, the Vite config as `file`, and `newFiles: false`; it used to give
  `host: "postcss"` and the PostCSS config. `init` adds the Vite plugin there, and also
  where `tailess/postcss` is listed after Tailwind's, which the Vite plugin fixes.
