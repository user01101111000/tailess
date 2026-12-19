---
"tailess": minor
---

`variants()` reads `null` and `""` the way cva does, so a recipe ported from cva keeps its classes.

- `null` turns a variant off: none of its options applies, not the default and not a boolean's `false`. It was read as not passed, so `button({ size: null })` put the default size back where cva applies none. The same holds in `defaults` (`defaultVariants`), which is how a child drops a default its parent set, and a compound rule asks for an off variant with `null`. The types take `null` in all three places. `VariantProps` still lists only the options.
- `""` names no option, so it is read as not passed and the default applies. It is what an empty form field or `?size=` hands over. It was looked up as an option, so the default went and nothing came in its place. A variant with an option called `""` still gets it.
- A child's `defaults: { size: undefined }` leaves its parent's default in place, as `undefined` does in a call. It dropped that default, so `defaults: { size: big ? "lg" : undefined }` lost the parent's size whenever `big` was false.
- `class` or `className` in the props warns in development only when it would have added a class. Dropping a `null`, `""` or `false` loses nothing, and it warned all the same.

A compound rule still compares the option a value picked, where cva compares the value as given. So `""`, and `"true"` or `"false"` as strings, satisfy a rule asking for the default, `true` or `false` here and not in cva. The README's port table now lists this, along with rows for `null`, `""` and `VariantProps`.
