---
"tailess": patch
---

`tailess check --dist .next` no longer reads what `next dev` left there. Next 16 gives the dev server a folder of its own inside the build's, `.next/dev`, and `next build` does not empty it. The dev server's stylesheet has every class it was asked for, so where `next dev` had run, the check passed a production build that had no rule for any of them. With only `next dev` run and nothing built, it now exits `2`, as for any folder with no CSS in it. A site's own `/dev` page is still read.

The README says which folder to give `--dist` for Vite, Astro, Next.js, React Router, Nuxt and SvelteKit.
