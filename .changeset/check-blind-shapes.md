---
"tailess": minor
---

`tailess check` no longer passes over six shapes that leave a class unstyled. In each, the scanner enumerated nothing for the class the runtime built, or a different class, so the gate had nothing to fail.

- A class with a `;` in it, such as `md:bg-[url(data:image/svg+xml;base64,…)]`, was dropped from the candidate list on the reading that a `;` ends the `@source inline(…)` directive. It does not: Tailwind reads it as part of the directive's string, and the classes after it keep their rules. It is carried now, and gets its rule.
- A class longer than 255 characters, such as a layered gradient, was dropped by a length limit Tailwind does not have. It is carried now.
- `t.on("sidebar-open", …)` through `import * as t from "tailess"` was filtered out like an event emitter's `stream.on("end", …)`, since `sidebar-open` is not one of Tailwind's own states. Through a name the file binds the package to, `on()` now takes any key, as it does when imported by name.
- A negative number in a branch, `data("dir", forward ? 1 : -1, …)`, was read as `1`: `data-[dir=-1]:` was built and never enumerated, and `check` passed on `data-[dir=1]:`. The sign is kept now, and so is an exponent's (`2e-2` is `0.02`). `nth(last ? -1 : 1, …)` builds `nth--1:`, which has no rule, and `check` now says so.
- A helper argument the scanner cannot read, such as `on("hover", size)`, `on(state, "p-4")`, `until(bp, …)`, `withPrefix(prefix, …)`, `nth(n, …)` or `group(id, …)`, built a class nothing enumerated. Only `ss`, `responsive` and recipes were checked for this. Every helper is now: the `dynamic-value` report names the argument, the part of it that cannot be read, and the way out.
- `data("state", state, …)` was the quietest of them. The scanner enumerated the presence form `data-[state]:`, which the call builds only for `null` or `undefined`, and `check` found that class styled. It is reported now, with `data(name, null, classes)` as the spelling for an attribute that is merely present.

A class holding both kinds of quote still cannot be carried, since the directive's string holds one kind. It is reported as `uncarried-class` now, where it was dropped without a word.

The new reports fail `check --strict` and `diagnostics: "error"`, so code that built an unstyled class through a helper fails a gate that used to pass. A `;` in a helper's variant value, as in `has("a;b", …)`, now fails `check` itself: the class is carried far enough for the check to see that Tailwind refuses a `;` in a variant. The warning for such a value no longer says the build cannot carry it. The README, `AGENTS.md` and `llms.txt` now name the spread and the computed key as the two shapes a green `check` does not cover.
