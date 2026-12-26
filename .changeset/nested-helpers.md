---
"tailess": patch
---

A helper inside an `ss` that is itself inside another helper gets its CSS.

`on("hover", ss({ base: on("focus", "p-1") }))` put `hover:focus:p-1` on the page, but the build listed `focus:p-1`, without the prefix in front of the `ss`. The class had no rule, and `tailess check --strict` passed. It was so wherever the inner helper stood in a place that adds no prefix of its own: a `base`, a plain argument of `ss`, the first argument of `responsive`, a value of a recipe, or what `withPrefix` is given beside an empty prefix. Under any other key it worked.

In the same places a dictionary's bare key is read too: `until("md", ss(["p-1", { underline: open }]))` builds `max-md:underline`.
