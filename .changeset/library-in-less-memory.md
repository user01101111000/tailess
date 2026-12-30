---
"tailess": patch
---

A minified library among a project's files no longer takes hundreds of megabytes to scan. With one of 4.2 MB in `public/`, `vite build` had 520 MB in use at its peak and has 200 now, and it is a second faster. `tailess check` went from 450 MB to 130.

The functions in such a file have names of two letters, `ss` and `on` among them, so tailess reads it as closely as a component. For that it made a list of all its characters, several times over. Your own files gain as well: a scan of 4,000 files of 20 kB each takes about half the time it did.

The classes and the reports are the same as before.
