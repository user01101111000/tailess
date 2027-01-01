---
"tailess": minor
---

`doctor`, `init` and `check --strict` find the plugin where a package has it. A company or a monorepo can keep the plugin list of all its apps in a preset:

```js
import preset from "@acme/preset";

export default defineConfig({ plugins: [preset()] });
```

With `tailess()` in there, the build had CSS for every class. Yet `doctor` said that nothing calls the plugin, `check --strict` failed, and `init` put a second `tailess()` beside the first. They now follow the list to where it comes from:

- **A package**, by its name or a path of it: one of the monorepo, or a preset from npm that depends on tailess. ES modules and CommonJS, pnpm's links and Yarn's Plug'n'Play all work.
- **A PostCSS config from a package**, as in shadcn/ui's monorepo: `export { default } from "@workspace/ui/postcss.config"`.
- **An integration of Astro's.**
- **Nuxt's layers and modules**, which a `nuxt.config` only names. That includes the folders `layers/` and `modules/`, and a layer in the project itself failed before too.

Tailwind's plugin can be the one that comes from there. A Vite project whose `postcss.config` has `{ "tailess/postcss": {}, ...shared.plugins }` failed as well, and now passes. So does one whose `vite.config` still imports `@tailwindcss/vite` and no longer uses it.

They also know more ways to write a config, such as `const { default: tailess } = await import("tailess/vite")`.

Where one can't be read to the end, as with a layer that Nuxt downloads, `doctor` names it and exits `0`, as it does for a file that isn't there. In `--json`, `via` and `unread` can hold the name of a package now.

**What your config takes is what counts, so `doctor` can fail a project it passed.** No variant class had CSS in these before either:

- The plugin is only in another export of a file of yours: the config takes `base()`, and `tailess()` is in `styled()`.
- A file of yours adds `@tailwindcss/vite`, and tailess is in the `postcss.config` alone. PostCSS runs after that plugin, which is too late.
- It is in a list that the config never uses.
- Your `postcss.config` has one of the two plugins from elsewhere, and tailess comes after Tailwind's: `{ ...shared.plugins, "tailess/postcss": {} }`.

`check --strict` can fail the last two as well.
