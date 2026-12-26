---
"tailess": patch
---

`tailess check --strict` no longer fails on a class that is written as a key.

`ss({ md: cn({ hidden: !open }) })` builds `md:hidden`, the build lists it, and it has its CSS. The report of values the scanner cannot read looked for a class in quotes only, so it named `cn({ hidden: !open })` all the same, in every helper that takes a class, and `t.nth(3, { underline: open })` where tailess is imported as `t`. What stands beside such a key is still reported when it cannot be read: `cn({ hidden: !open }, className)`.

The first argument of `responsive` is a class value, and is checked as one now. `responsive({ hidden: !open }, { md: "block" })` was reported for a "hidden" bucket nobody can read. An `ss` map there, as in `responsive({ base: "p-2", md: "p-4" })`, builds the classes `base` and `md`, and is reported for that.
