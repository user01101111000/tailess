---
"tailess": minor
---

`tailess check` reads the list on disk, which is all that a build without the plugin has.

Tailwind's CLI and Bun run neither of tailess's plugins. They get their classes from the file `tailess emit` writes, and `check` never looked into it: it compiled the stylesheet with the classes it had just found in the source. So a file written before the last class was, or an empty one, passed `check --strict`, and the class had no rule in the build. The same went for an entry that a script compiles with Tailwind's CLI and that imports no list at all.

Those classes are named now, each with its files, and so is the `tailess emit` command that adds them. Without `--strict` the exit code stays `0`. With it the check exits `1`, so it can fail where it passed, on classes that had no CSS all along. In `--json` the finding is `list-out-of-date` or `no-list`.

It says nothing where the class may get its rule after all:

- A script, a workflow or another build file runs `tailess emit`, which writes the list again before the build. One with `--watch` doesn't count: it writes beside a dev server.
- A config wires the plugin in, or imports a module that may.
- Tailwind finds the class written in full in one of your files.
