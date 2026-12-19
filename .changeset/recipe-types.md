---
"tailess": minor
---

`variants()` types refuse three mistakes they let through, and accept two shapes of working code they refused.

- A key `ss` does not take, inside one of the recipe's own maps, is a compile error. A recipe's option values, its parts and a lone base map are inferred, so the check that makes `ss({ base: "text-lg", hovr: "underline" })` an error never ran on them, and a map with one right key passed. `lg: { base: "text-lg", hovr: "underline" }` compiled and built `hovr:underline`, which nothing styles. This holds at any depth, in an option, in a part's own classes and in what an option adds to a part.
- A misspelt config key beside `base` is a compile error. `variants({ base: "rounded", varaints: { … } })` read as an `ss` map, since `base` is an `ss` key. The whole config compiled as base classes, every variant came out as a prefix (`varaints:tone:a:bg-blue-600`), and the component took no props. The message names the key, and TypeScript 7 asks whether `variants` was meant.
- A recipe without variants refuses a prop written in a literal. `variants("flex")({ tone: "danger" })` compiled and did nothing, because its props type was empty, which TypeScript checks no extra key against. It still takes `{}` and a component's own props passed on.
- A group with `true` or `false` beside other options takes a boolean. A checkbox's `{ true, false, indeterminate }` refused the `boolean | "indeterminate"` Radix types `checked` as, though the runtime handled it, and `cva` and `tailwind-variants` take it.
- Under `exactOptionalPropertyTypes`, every optional key of a config takes `undefined`: `defaults: on ? { … } : undefined`, `compound`, a compound's `class`, and `extend: parent` with a parent that may not be there. A child of such a parent takes its variants as props. In a recipe with slots, the child's type does not include the parent's parts, since without a parent the call does not return them.

A recipe with a mistake in it is reported once, at the recipe. Its calls are not reported again, though TypeScript types a call no overload accepts as the recipe without variants.

The README's `variants` section covers the boolean group and the `undefined` keys.
