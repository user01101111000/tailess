---
"tailess": patch
---

Corrected what `tailess --help`, your editor and the README said about the package.

- `--help` listed a Tailwind `prefix()` that no `configure({ prefix })` names under exit code `2`, "nothing could be checked". `tailess check` exits `1` for it, since no class tailess builds has a rule there.
- The example your editor shows on `CustomKeys` had no `export {}`. Copied into a `.d.ts` as it stood, it replaced the package's types instead of adding to them, and every `import { ss } from "tailess"` stopped compiling.
- The README shows how Angular and Parcel take the plugin, names everything `tailess/build` exports, and says how the build-time checks can fail a build: `diagnostics: "error"`, or `tailess check --strict`. Its benchmark numbers are a production build's now.
