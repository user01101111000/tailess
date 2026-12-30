---
"tailess": patch
---

The package is a third of the size it was: 1.1 MB unpacked and 306 kB to download, where 0.32.0
was 3 MB and 821 kB.

- Each CommonJS entry and the CLI had a scanner of its own. The entries of one format share it
  now.
- There are no source maps any more. The code is not minified, so a stack trace or a debugger
  shows it readable as it is.
- The changelog is no longer in it. It is
  [on GitHub](https://github.com/user01101111000/tailess/blob/main/CHANGELOG.md).

Nothing changes in how you import or set up tailess, and your app's own bundle stays as it was.
