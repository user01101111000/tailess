---
"tailess": patch
---

`tailess/vite` now brings in the plain classes of a file created while the dev server runs.
These are classes written out in full with no tailess call, which Tailwind reads from the
file itself. Before, a new file that nothing imports got its CSS only when it also changed
the list of classes tailess builds. A file that held only plain classes waited for an
unrelated save. `@tailwindcss/vite` alone behaves the same way, because Tailwind reads a new
file only when the stylesheet is rebuilt, and Vite rebuilds the stylesheet only for files
it already depends on.

The plugin now rebuilds the stylesheet for every new file its scan reads, whether or not
tailess's list changes. It decides from the file's path, by the same rules the scan uses,
so a scan already running when the file appears cannot hide it. A file in a folder the
scan skips, such as `.nuxt` or `node_modules`, does not trigger a rebuild, and neither
does a deleted file.
