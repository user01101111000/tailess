---
"tailess": patch
---

A stylesheet gets the class list only where Tailwind puts utilities in it.

- **A CSS module with `@import "tailwindcss" reference`** ended a Next.js build on webpack: `Selector ":root" is not pure`. It takes the theme and no utilities, as `@reference` does, and is left alone like it.
- **A comment or a string that names `@import "tailwindcss"`** was taken for the import. The browser then got the whole list as text, in a stylesheet with no Tailwind in it.
