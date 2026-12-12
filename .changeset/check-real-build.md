---
"tailess": minor
---

`tailess check --dist <path>` reads the CSS your build wrote, and fails on every class that
compiles in the check and has no rule there. `check` on its own is a model of the build:
it compiles your stylesheet itself, so it proves a class *would* get CSS, and a build that
never handed Tailwind the list passed. The default Rsbuild template was one. Its
`pluginTailwindcss()` compiles Tailwind in a webpack loader before Rsbuild's
`postcss-loader` runs `tailess/postcss`, so the build had none of its variant rules, while
`doctor` said "Nothing to do", `check --strict` passed, and the build told you to list
`tailess/postcss` first when it already was.

```yaml
- run: npm run build
- run: npx tailess check --strict --dist dist
```

```
[tailess] 14 of 14 classes that compile here have no rule in the CSS your build wrote to dist:

  md:p-4
    src/Card.tsx
  …
```

- `--dist` takes a folder (`dist`, `build`, `.next`) or one stylesheet, and reads `.css`
  files and the `<style>` blocks of `.html` pages, skipping `node_modules`. A class a
  minifier spelled another way (`.md\3a p-4`) counts as the same class. With no CSS there
  it exits `2` rather than pass, and `--json` adds `dist`, `built` and `missing`.
- With `--dist`, what the build wrote answers whether the plugin ran, so the "no build
  config here calls the plugin" guess no longer fails `--strict` on a build that proves
  it did.
- **`doctor`, `init` and `check --strict` now fail an `rsbuild.config` that calls
  `pluginTailwindcss()`**, with a correct `postcss.config` or none. Each says to remove the
  plugin (Rsbuild reads `postcss.config.*` on its own), or to `@import` what
  `tailess emit` writes, which works beside it; a project that does is left alone. `init`
  edits nothing there, `doctor --json` names the plugin in `compiles`, and `check --json`
  reports `error: "tailwind-before-postcss"`. Such a project's build was already shipping
  unstyled variant classes; this makes the gate say so.
- When Tailwind has compiled the stylesheet before PostCSS ran — `@tailwindcss/vite`, or
  a bundler plugin like Rsbuild's — the PostCSS plugin now says that, and how to fix it,
  instead of telling you to list `tailess/postcss` first. It tells the two apart by the
  PostCSS chain it runs in. CSS compiled with the list `tailess emit` writes, whose classes
  all have their rules, gets no warning at all.
