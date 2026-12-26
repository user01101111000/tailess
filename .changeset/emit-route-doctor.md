---
"tailess": patch
---

`tailess doctor` and `tailess init` recognise the list `tailess emit` writes by the script that writes it, and through another stylesheet.

A project that leaves the file out of git has none until its first build, and `doctor` exited `2` on a fresh clone, saying there was no config to read. So it did when the entry imports a stylesheet that imports the list. With a Vite or PostCSS config beside it, `check --strict` failed that project too. When a script writes the list for every build, `doctor` now says there is nothing left to do.
