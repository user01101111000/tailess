---
"tailess": minor
---

`tailess check --strict` reads what a call inside a prefixed value hands on.

`on("hover", size)` was reported, but `on("hover", ss(size))` was not, nor `ss({ md: cn("p-4", className) })`, nor `ss({ md: match(tone, { a: "p-4", b: size }) })`. Each puts a class on the page that has no rule, and the check passed. What `cn`, `match`, `ss`, `responsive`, a lookup (`{ … }[tone]`) or a recipe called on the spot hands on with no prefix of its own is now judged as if it stood there itself. In a call it does not know, a blank string is no class to go by: `ss({ md: names.join(" ") })` is reported.

So `check --strict` can fail where it passed, on classes that had no CSS all along. A caller's class goes where nothing prefixes it: `ss({ md: "p-4" }, className)` in place of `ss({ md: cn("p-4", className) })`. A recipe with a spread somewhere inside a field is checked as well: `variants({ base: { ...shared, md: size } })`.

A class written as a key in an option of `match` gets its CSS. `ss({ md: match(tone, { a: "p-4", b: { underline: open } }) })` built `md:underline`, and the build did not list it. The names of the options are never taken for classes, and neither are those of `({ a: "p-4", b: "p-8" } as const)[tone]`, which were.

Three kinds of working code no longer trip the build:

- A value that is a class or just an answer, `ss({ md: !open || "p-4" })`, is not reported any more.
- Types on a call are read as types. `ss({ md: pick<Tone>(tone, { a: "p-4" }) })` was taken for a map, and `check` failed on `md:a:p-4`, which nothing builds. A comma in a type split the argument, so `until("md" as Extract<Screen, "md">, "p-4")` and a `match<Tone, Options<Tone>>(…)` under a prefix had no CSS.
- A value nested thousands of brackets deep, as only generated code is, ended the build in `Maximum call stack size exceeded`. What goes more than 200 deep is not looked into any more.
