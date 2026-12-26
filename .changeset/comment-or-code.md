---
"tailess": patch
---

`tailess check` and the build-time checks now read every file in its own language, and so tell a comment from text that looks like one.

In the text of a page, `//` is part of a URL and `src/*` is a glob. Both were taken for the start of a comment, which hid what came after them:

- `<p>http://x.io <b className={ss({ md: size })} /></p>` was not reported, though no value of `size` gets any CSS there. Without the URL it was. The text of `.vue`, `.svelte`, `.astro`, `.html`, `.md` and `.mdx` files had the same gap.
- In a component that puts its `<template>` first, a `src/*` or a lone backtick in it hid the `<script>` below. Its import of tailess was missed, and so was its `configure({ prefix })`, without which every class the project builds was reported.

The other way round, a class that nothing builds could fail the check. A size, or a key of your own, counted wherever it stood: in `// was: ss({ md: "p-4" })`, in a doc comment's `@example`, in a README's code block. Such a class no longer fails `tailess check`, with `--dist` or without, and the report names only the files where code that runs builds it.

None of this changes what the build hands to Tailwind.
