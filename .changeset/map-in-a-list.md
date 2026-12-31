---
"tailess": patch
---

The build reports an `ss` map in every place where its keys become the classes. It knew the helpers that put a variant in front, `responsive` and the options of `match`, and passed these:

- **In `cn`:** `cn("p-2", { md: "p-4" })` builds `p-2 md`.
- **In a list** that `ss` or a recipe is given: `ss({ md: ["p-1", { hover: "p-4" }] })` builds `md:p-1 md:hover`.
- **As the fallback of `match`.**
- **With a map in it**, in `match` and in the first argument of `responsive`: `match(size, { sm: { hover: { md: "p-4" } } })` builds `hover`.

`tailess check --strict` and a build with `diagnostics: "error"` fail on these now. A dictionary is left alone, as `cn({ active: isActive })` and `cn({ md: isWide })` are.

Two reports were wrong:

- `match(size, { sm: { md: !dense } })` has none any more. What `md` holds is a condition, so it is a class of your own.
- For `on("hover", { active: isActive })` it said that nothing gives `active` a rule there. An `@utility active` in your CSS does. The report says so, and how to write that one: `on("hover", isActive && "active")`.
