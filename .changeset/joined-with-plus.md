---
"tailess": minor
---

`tailess check --strict` reports a class or a variant that is put together with `+`.

`` ss({ md: `text-${size}` }) `` was reported, but `ss({ md: "text-" + size })` was not: the string in it was taken for a class that is there to read. It put a class on the page that has no rule, and the check passed. The same went for `"p-" + (open ? "4" : "2")`, where each piece is written out and the class is in none of them, and for `data("state", "op" + tone, "p-4")`, in every helper that takes a variant.

So `check --strict` can fail where it passed, on classes that had no CSS all along. The report names the piece it cannot read, or else the class: The `+` makes "p-4", which none of its strings holds.

Nothing is said about whole classes joined with a space, which work: `"p-4 " + "m-2"`, a long list broken over lines, `"p-4" + (open ? " m-2" : "")`. Nor about one that breaks for some values only: `"p-4" + (open && " m-2")` makes `p-4false` where `open` is `false`, so write `(open ? " m-2" : "")`.
