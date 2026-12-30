---
"tailess": patch
---

`tailess check` follows an alias in a stylesheet. `@import "@/theme.css"` ended it in `Can't resolve '@/theme.css'`, on a project that builds. With Tailwind itself behind the alias, it called a class broken that goes by a breakpoint of your own.

It still reads no bundler config, and goes by the rest of the path. `@/theme.css` is `theme.css` in the package's folder or in one right in it, such as `src`, and a longer path can be the one file in the project that ends that way. A `@plugin` and a `@config` go the same way, and `#build/ui.css`, which Nuxt UI's stylesheet imports, is the file in `.nuxt`. Where no file fits, or several do, `check` names each such import and exits 2, with `"error": "unresolved-import"` under `--json`. That was `"crashed"`.

`doctor` and `init` find an entry stylesheet and the list of `tailess emit` behind an alias as well.
