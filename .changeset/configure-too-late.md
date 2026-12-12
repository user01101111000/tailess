---
"tailess": minor
---

`configure()` now warns in development when it runs too late for classes tailess had already built, and when it replaces a prefix an earlier call set.

A module builds its classes when it is imported, before the code of the file importing it runs. So a `configure()` written in the body of an entry file ran after every styles file the entry imports, and those strings kept what they were built with. With `@import "tailwindcss" prefix(tw)` that was `md:tw:text-4xl`, a class with no rule, while the build gave Tailwind `tw:md:text-4xl`. With a `merge`, it was a theme token the default merge had dropped. Nothing said so, and the browser's rule check blamed a variable or a template.

The call now re-runs, in development, what tailess built before it, and warns when something would have come out differently. The warning names the class, what the call makes of it, and the fix: call `configure()` in a module of its own, and import that first. A call that comes late but changes nothing stays quiet, and so does the same call run again by a hot update.

A call that replaces a prefix an earlier call set also warns. That is what a component library that calls `configure()` does to the app that installs it: every class built after it has the app's prefix behind a variant. The README now says a library never calls `configure()`. A second `merge` stays silent, because nothing tells it apart from a hot update.

The browser's rule check now says that a class with a variant in front of the configured prefix was built before `configure()` ran, or written by hand. It no longer blames a variable or a template for it.

Under a throwing `onWarn`, a late call now fails a run that passed before. The check loads with `import()`, as the rule check does, so production pages never load it. It reports a moment after the call returns, so under a throwing `onWarn` it fails as an unhandled rejection, not from the call. `ss` + `cn` grow by 143 characters (70 gzipped), for the record the check reads.
