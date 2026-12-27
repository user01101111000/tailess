---
"tailess": patch
---

`tailess doctor` and `tailess check --strict` find a PostCSS config where the build does: for Vite at the root of the workspace, or in the folder `css.postcss` names, and for webpack and Rspack in the file `postcssOptions.config` names. Both told an app that is wired there that nothing calls the plugin.

Where a webpack or Rspack `use` lists `@tailwindcss/webpack` ahead of `postcss-loader`, which is the order that works, `doctor` no longer warns that Tailwind may run first.
