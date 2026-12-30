---
"tailess": patch
---

A Vite dev server whose `cacheDir` is on another Windows drive gives every new class its CSS. With `@tailwindcss/vite`, a variant class you added while the server or `vite build --watch` ran had none until you saved the stylesheet or restarted, and nothing said so. tailess had put the class list into the stylesheet itself, where Tailwind reads it once. It imports the list from the other drive now.

- **A cache folder that cannot be written**, as in a container whose `node_modules` another user installed, still costs Vite's dev server those classes. The message about it is one line now, with what is missed, why and what to do, where it was a stack trace and "may need a restart". It is printed only where something is missed: not by a single build, and not with `@tailwindcss/postcss` 4.3.3 or later.
- **`tailess/postcss` works in front of `postcss-import`.** In that order the build failed with "Failed to find '../node_modules/.cache/tailess/tailess.css'".
- **On Windows, a class list that another program has open** is waited for longer, 0.6 seconds instead of 0.14. After that, the class you had just added stayed without CSS until the next save.
- Vite no longer blames a PostCSS plugin that "did not pass the `from` option" where `tailess/postcss` cannot write its cache.

The CSS of a build is the same as before.
