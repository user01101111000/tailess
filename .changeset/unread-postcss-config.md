---
"tailess": minor
---

`tailess doctor` and `tailess check --strict` give a PostCSS config no credit where the build never reads it.

Both took any `postcss.config` in the folder that lists `tailess/postcss` for one that runs. Tailwind's CLI reads none, so in a project that compiles its stylesheet with it, `doctor` said "Nothing to do" and `check --strict` that every class has CSS, while no variant class on the page had any. Both fail that project now, and they fail one that is wired only in a file the build passes over:

- **Angular** reads a `postcss.config.json` or a `.postcssrc.json`, and no `postcss.config.mjs`. Only it and Next.js read a `postcss.config.json`.
- **Nuxt** on Vite takes the plugins of its own `postcss` key.
- **Vite** reads no file where `css.postcss` lists the plugins, and another one where it names a folder.
- **webpack and Rspack** read none without `postcss-loader`, or with `postcssOptions.config: false`, and another one where that names it.

`doctor` names the file that is never read and what the build takes its plugins from. For Tailwind's CLI it prints the `tailess emit` command the script needs, and exits `1` where it used to exit `0`, or `2` with no config at all. `init` no longer offers to write a plugin where none runs.

A webpack or Rspack `use` that lists `@tailwindcss/webpack` after `postcss-loader` fails too. Loaders run from the last to the first, so Tailwind has compiled the stylesheet before `tailess/postcss` can hand it a class.

So both can fail where they passed, on projects where no variant class had CSS all along. A config counts as it did before where a script or a tool of the project's own runs PostCSS, and where Angular's build has a `customWebpackConfig` or plugins of its own. A stylesheet is taken to be the CLI's alone only where a `package.json` script gives it to the CLI and no page, module or config names it.
