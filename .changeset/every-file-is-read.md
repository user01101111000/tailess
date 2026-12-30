---
"tailess": patch
---

Every file of a large project is read. A scan opened all of them at once, and a process can have only so many open: 8,189 on Windows. With Node.js 20, 22 and 25, tailess took each file past that for an empty one, so its variant classes had no CSS. The build was green, and `tailess check` said that every class has CSS, since it had not seen the others either. In a project of 12,000 files, 3,812 classes were lost.

tailess has at most 64 files open at one time now. Where something else in the build has opened too many, it waits for its turn. After about five seconds the build fails and names the file, where it used to go on without its classes.

A file that another program has locked for a moment is read by the next scan. That one counted as empty too, until it was saved again.
