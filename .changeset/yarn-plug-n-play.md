---
"tailess": patch
---

tailess finds packages where Yarn's Plug'n'Play has them. It looked in `node_modules`, which such a project does not have, so no package seemed to be installed.

- `tailess check` failed a project over a call to another library's `on`, such as `on("click", …)`, where one of its own files re-exports tailess's. And it passed a class that has no CSS where the helper came from a package that re-exports tailess's.
- With several stylesheets, each had the classes of all of them as soon as one imported a package that has only styles, such as `tw-animate-css`.
- `npx tailess check` said that Tailwind is not installed. npx does not load Plug'n'Play, so it now says to run `yarn tailess check`. The commands in tailess's other advice start with `yarn` there too.

Nothing changes in a project with `node_modules`.
