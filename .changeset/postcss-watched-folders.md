---
"tailess": minor
---

`tailess/postcss` no longer has the bundler watch the whole project, with `node_modules` and what the build writes.

It named the project's own folder as the place where new files appear. webpack, Rspack and Next.js watch everything below a folder they are given, so what they wrote to `dist`, to `node_modules/.cache` or to Next.js's `distDir` was a change to the stylesheet, and building that could write there again. In Next.js 15 with webpack and `distDir: "build"`, the CSS was built 104 times in 12 seconds with nobody typing. Naming the folder in `ignore` did not help. Angular and Parcel read every file in there that looks like source: the first build of a freshly installed Angular app took 291 seconds on Windows, and takes 45 now.

The plugin names the folders your source is in instead, such as `src` and `app`. Where one has something in it that the scan skips, it names the folders below. A folder that a link leads to is named as well, so webpack and Rspack notice a new file there, which they did not.

An import saved before the file it is for still works, in a folder that is not there yet too: the plugin has the bundler wait for that very file. But a file in a new folder at the top of the project, which nothing imports, now waits for the next save of another file. Tailwind's own plugin works that way too.

The folder Next.js builds into is skipped whatever your `distDir` calls it, by both plugins, `tailess check` and `tailess emit`. Under a name of your own, its compiled code was read as your source, and your CSS had the classes in it.

A new class has webpack and Rspack build the stylesheet once and no longer twice. The second time was for the class list, which the plugin had written during the first.

`collect` from `tailess/build` returns `folders`, where to watch for new files. `roots` are the ones you gave it, with all that is in them.
