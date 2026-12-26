---
"tailess": minor
---

A stylesheet for one area of a project no longer carries the variant classes of the others.

With a stylesheet for the site and one for its admin area, each naming the files its Tailwind reads in `source(…)` and `@source`, both plugins gave each of them every class tailess builds in the project. The site's CSS had the admin's variants, and the admin's the site's. In a small app with two pages that was 1.3 kB of 10.6 kB in each file.

A class now stays out of a stylesheet when it is built only in files that the stylesheet's Tailwind does not read and another one's does, no page loads both, and nothing on the stylesheet's own pages imports such a file. Pages are told apart where each stylesheet is loaded by HTML files of its own, by a root layout of its own in Next.js, or by a layout with its own `<html>` in Astro. Everywhere else each stylesheet still has every class: in an app with one page, for nested layouts, in SvelteKit and Nuxt, with Hotwire's Turbo, when Storybook or a config loads one of them, and under Vite's `cssCodeSplit: false`. A project whose stylesheets name no files is as before.

A component that gets onto a page without an import, such as an auto-imported one, cannot be seen there. If its folder is in the `@source` of another stylesheet only, add it to that page's. Tailwind needs that line already for the classes written out in the component.

`tailess check` goes by the same rule. A class that only the CSS of other pages has a rule for fails, and the finding names the stylesheet that lacks it, in the JSON as `stylesheet`. In development, the browser's "No CSS rule" warning gives this as a reason too.
