---
"tailess": patch
---

A recipe with parts takes a type written by hand, which `isolatedDeclarations` asks of every export.

- `SlottedComponent<typeof options, typeof parts>` refused the recipe built from those very two: "Type 'SsValue' is not assignable to type '"rounded"'". It fits now, as `VariantComponent<typeof options>` always fit a recipe without parts.
- `card.slots.root` is typed `string`, which is what it holds. It was typed as everything a part can be declared with.

The README now shows how to write a recipe's type by its names. That keeps the classes in the call, the one place the build reads them. CI also checks the types on TypeScript 5.0, the oldest the README promises.
