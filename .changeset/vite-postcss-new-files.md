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
import { defineConfig } from "vite";
import tailess from "tailess/vite";

export default defineConfig({ plugins: [tailess()] });
```

- The Vite plugin puts its `@import` with the stylesheet's own imports. After a statement
  such as shadcn/ui's `@custom-variant dark (…);`, or an `@plugin` or `@source` line, Vite's
  `postcss-import` deletes an import, and with Tailwind compiled through PostCSS every
  runtime-built class lost its CSS.
- It also handles a Vue `<style lang="postcss">` or `lang="pcss"` block, which it skipped.
- `tailess/postcss` beside it — a `postcss.config` shared with Next.js, as under Storybook's
  `nextjs-vite` — still adds its own list, which its options may make wider. It does not
  warn about its order there, since the Vite plugin's list reaches Tailwind either way.
- Running in Vite's dev server without the Vite plugin, `tailess/postcss` says so once,
  with the fix. Builds (`build` on the command line, whatever `NODE_ENV` says), other hosts
  and `diagnostics: "off"` stay quiet.
- `tailess doctor` and `init` read a Vite project as one: they ask for `tailess()` in the
  Vite config even when Tailwind comes from PostCSS. That takes a `vite.config` a
  `package.json` script runs, or one that calls `tailess()`; a Next.js app, or a
  `vite.config` kept only for Vitest, is read through its `postcss.config` as before.
  - One already wired with `tailess/postcss` passes, exit `0`, with a note about new files.
    `--json` gives `host: "vite"`, the Vite config as `file`, and `newFiles: false`; it used
    to give `host: "postcss"` and the PostCSS config.
  - `init` adds the Vite plugin, also where `tailess/postcss` is listed after Tailwind's,
    which the Vite plugin fixes. Where it cannot edit the Vite config, it adds
    `tailess/postcss` to the `postcss.config` instead.
- `tailess check --strict` no longer takes a config's `./package.json` import for a module
  the plugin list might come from, and so no longer passes a project nothing wires.
