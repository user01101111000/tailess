---
"tailess": minor
---

Tailwind's `prefix()` works. With `@import "tailwindcss" prefix(tw)`, Tailwind generates
a rule only for a class that starts with the prefix — `tw:md:p-4`, never `md:tw:p-4` —
and every variant tailess added went in front of it, so nothing it built had styles. Name
the prefix once, and write your classes the way the CSS asks:

```ts
configure({ prefix: "tw" });

ss({ base: "tw:flex", md: "tw:p-4", lg: { hover: "tw:p-6" } });
// "tw:flex tw:md:p-4 tw:lg:hover:p-6"
```

- Every helper puts the variants it adds after the prefix, however the calls nest. A
  class written without the prefix is left as it is.
- The build reads the prefix off the `configure()` call — written as a string literal,
  imported from `"tailess"` or through one of the project's own barrels — and enumerates
  the same classes, so each one gets its rule.
- `tailess check` asks Tailwind for `tw:p-4`, and names a class handed to tailess without
  the prefix, with the spelling that works (`--json` adds a `prefix` field to it). A
  prefix a v3 `@config` file sets works too, with the same call.
- In development, `configure({ prefix })` warns about a prefix Tailwind refuses: anything
  but lowercase letters, such as `"tw:"` or the v3 spelling `"tw-"`.
- The browser check that the `configure()` the build saw ran in the browser too now
  counts a prefix, beside a merge and keys.

The build used to report any Tailwind prefix as unsupported. It now reports one that no
`configure({ prefix })` names, as the diagnostic `unconfigured-prefix`, which replaces
`unsupported-prefix`. `tailess check` exits 1 for it, with `"error": "unconfigured-prefix"`
in `--json`, where it used to exit 2: the gate runs, and every class it would check is
broken.
