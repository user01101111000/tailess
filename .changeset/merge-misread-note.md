---
"tailess": minor
---

The build names the classes your CSS adds that the default merge misreads, and prints the
line that fixes them. `tailwind-merge` only knows Tailwind's own utilities and reads any
other name by its shape, so a font size your theme adds — `--text-hero` — is a text color
to it, and `cn("text-hero", "text-red-500")` returned `"text-red-500"`. A heading recipe
whose size was "hero" and whose tone was red rendered with no size, and nothing said so:
not the build, not `tailess check --strict`, not the browser.

```
[tailess] src/app.css: the default merge misreads a class your CSS adds: "text-hero" as a
  text color. So cn("text-hero", "text-red-500") keeps only "text-red-500", … Hand
  configure() a merge that knows it — configure({ merge: extendTailwindMerge({ extend:
  { classGroups: { "font-size": ["text-hero"] } } }) }), …
```

- The Vite and PostCSS plugins and `tailess check` read the `@theme` tokens whose names the
  merge files under another group — `--text-*`, `--shadow-*`, `--inset-shadow-*`,
  `--drop-shadow-*`, `--text-shadow-*`, `--font-weight-*` — and every static `@utility`
  named like a color it does not set (`bg-grid`, `border-hairline`), following relative
  imports and resets as the breakpoint check does.
- The line files each class with its real group, so a later `text-sm` still replaces
  `text-hero`. A `@utility` that sets nothing a group of Tailwind's own covers gets a group
  of its own, named in the type parameter TypeScript needs.
- It is a note: the class works on its own and in every call that never pairs it with a
  color, so neither `diagnostics: "error"` nor `check --strict` fails on it. The same pair
  in one string still fails both, now saying that the merge misread the class rather than
  telling you to drop it.
- A token the merge reads right (`--text-2xs`, `--color-brand`, `--font-display`) says
  nothing, nor does anything once the project hands `configure()` a merge of its own.

`configure({ merge })` written shorthand, or as a method, now counts as the project's own
merge. The build looked for `merge:` only, so a project that handed its merge over that
way was told that classes its merge keeps were dead, and `check --strict` failed.

`tailess/build` exports `misreadClasses`, `mergeDiagnostics` and `explainMisreads`, and
what they read: `collectTheme` returns the theme's `tokens` and `utilities`, and `collect`
returns `ownMerge`. An integration of your own prints the same note as the plugins.
