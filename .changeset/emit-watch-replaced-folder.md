---
"tailess": patch
---

`tailess emit --watch` keeps hearing a folder that is replaced. A watch is on a folder, not on its path. When a code generator deleted its output folder and made it again, the old watch stayed and no save in the new folder was heard: its classes had no rule, and nothing said so. On Linux that was any folder deleted and made again at once. On Linux and Windows it was also one moved aside with another put in its place, and a link pointed at another folder. The command now notices the other folder and watches it.

Three more folders it did not hear:

- A new one with a dot in its name, such as `[...slug]` or `v1.2`. It was taken for a file by its extension.
- A `--content` folder that was deleted together with the folder above it, and made again later. The command ended by itself, with exit code 0. It now waits for them to come back.
- One the system would not let it watch. On Linux that is usually `fs.inotify.max_user_watches` used up, and nothing was printed. It now says so once and watches the rest. When it cannot watch a single folder it exits 2; it used to say that it was watching, and end with 0.
