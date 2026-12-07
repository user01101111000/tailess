---
"tailess": minor
---

The build-time checks now cover calls made through your project's own barrel. A file that
imported `ss` from `@/lib/utils`, where that file hands it on from `"tailess"`, had every
class enumerated and none of the checks that read source. It now gets the same checks as
a file that imports from `"tailess"`.

- Every way of handing a helper on is followed: `export { ss } from "tailess"`,
  `export * from "tailess"`, an import exported again, and an `index.ts` that re-exports
  the barrel.
- A relative path is resolved the way a bundler resolves it: with or without an extension,
  or as a folder's `index`.
- An alias such as `@/lib/utils` is matched against the project's files without reading
  the alias config, and counts only when exactly one file fits it and that file is a
  barrel. When two could, the file is left unchecked rather than checked against the
  wrong one.
- A helper renamed on its way in from a barrel (`import { ss as tw } from "@/lib/utils"`)
  is reported, as a rename on the way in from the package already was. So is one renamed
  on its way out in two statements — `import { ss } from "tailess"` and then
  `export { ss as tw }` — as `export { ss as tw } from "tailess"` already was.
- A `configure({ merge })` reached through a barrel counts as the project's own merge, so
  the conflicting-utilities check stays quiet, as it does for a direct import.

These are new reports, so `tailess check --strict` and `diagnostics: "error"` can fail on
code that passed before. Each one is a class that cannot work.
