---
"tailess": patch
---

`tailess emit --watch` no longer misses a save made while it starts. It scanned the project, wrote the file and only then opened its watches, and a watch reports nothing from before it opened. A file saved in between was in neither, so its classes had no rule until the next save. On a project of 1,500 files that was any save in the second half of the start. It now scans once more as soon as every folder is watched. A folder made just after its parent was read is watched too: no save in it was heard before.

On macOS it also looks again a second after a watch opens or closes. `fs.watch` returns there before the system is listening, so a save right after the start, or in a folder just made, was missed the same way.

Stopped in the middle of a rescan, the command now ends. A watch it opened on the way out kept it running until a second Ctrl+C.
