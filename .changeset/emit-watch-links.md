---
"tailess": patch
---

`tailess emit --watch` hears the saves behind a link that it missed. It watched the folder a link leads to and nothing around it, and a watch goes with its folder. In each of these a save was not heard, so its classes had no rule until a save elsewhere, and nothing said so:

- A linked folder outside the project that was deleted and came back a moment later, as when a build cleans its output: `src/gen -> ../build/gen`. The same went for a `--content` folder that is such a link, for a link made before the folder it leads to, and for a second link on the way that was pointed elsewhere.
- A link to a file, such as `src/a.tsx -> ../shared/a.tsx`. The scan read the file, but no save in it was heard at all.
- On Windows, a linked folder or a `--content` folder that was moved aside, with another put in its place.

It now also watches the folder that holds each of these, for that one name. What a bundler writes beside it starts no rescan, and a link that stays broken costs none. However many links lead into one folder, it is one more watch.

A link back up the tree, such as `src/up -> ..`, no longer has everything there watched. The scan does not follow one, so those rescans found nothing.
