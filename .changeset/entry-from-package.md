---
"tailess": patch
---

An app that gets Tailwind from a package has CSS for the classes tailess builds, wherever Tailwind finds the package's stylesheet. With `@import "@acme/ui"`, and that package naming it by the `style` condition, by its `style` field or as `index.css`, Tailwind compiled the app's own stylesheet and both plugins passed it over. No variant class had any CSS, and the build was green.

In Vite, `@import "base.css"` went the same way: the file beside, written without a dot. `tailess check` passed that one. It follows both now, and compiles them with the breakpoints and variants the app adds.
