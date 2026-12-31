---
"tailess": minor
---

**Breaking, in the types: a map for `ss` is a compile error where a helper takes classes.** To every helper but `ss` an object is a `clsx` dictionary, whose keys are the classes. So each of these compiled, and what stood in the map never reached the element. The error is on the key:

| Refused now | It built | Write |
| --- | --- | --- |
| `on("hover", { md: "p-4" })` | `hover:md` | `ss({ md: on("hover", "p-4") })` |
| `responsive("p-2", { md: { hover: "p-4" } })` | `p-2 md:hover` | `ss({ base: "p-2", md: { hover: "p-4" } })` |
| `match(size, { sm: { md: "p-4" }, lg: "p-8" })` | `md` | `match(size, { sm: ss({ md: "p-4" }), lg: "p-8" })` |

A recipe that nobody called is refused in the same places. `match(size, { sm: button, lg: "p-8" })` built nothing for `sm`: write `button()`.

Dictionaries go where they went, and `cn` takes any object, as `clsx` does. Where no variant goes in front, a class of your own can still have the name of a state: `match(size, { sm: { active: isActive }, lg: "p-8" })`.

Two things that worked have to change:

- **Such a class behind a variant**, as in `on("hover", { active: isActive })` with an `@utility active` in your CSS. Write it as a string: `on("hover", isActive && "active")`.
- **`match` with its type arguments written out**, `match<Size, Options>(…)`. It has others now. Leave them out.
