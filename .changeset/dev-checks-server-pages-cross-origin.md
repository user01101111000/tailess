---
"tailess": minor
---

The development checks now run on the two kinds of page where they used to say nothing.

**Pages rendered only on the server.** The checks start the first time a browser builds a variant class. A page whose every call runs on the server never builds one there. That covers Next.js server components and an Astro page, so a missing integration and an unstyled class both went unreported. The new `checkStyles()` starts the checks from code that runs in the browser on every page:

```ts
// instrumentation-client.ts on Next.js; a <script> in your layout on Astro
import { checkStyles } from "tailess";

checkStyles();
```

It does nothing on the server, in a production build, or once the checks are running.

The `configure()` check now waits for a class built in the browser. Before, a page checked this way would have been told `configure()` had not run in a browser that never needed it.

**A stylesheet from another origin.** Laravel loads Tailwind's output from the Vite dev server, on another port, and a script may not read that sheet's rules. So the check could not find the marker on any Laravel page, and it stayed quiet there. It now fetches such a sheet and reads that copy instead. It asks with the `Accept: text/css` header a `<link>` sends, because Vite answers the same path with a JavaScript module otherwise.

The server has to allow the page's origin. Vite does this for `localhost`, and Laravel's plugin adds `APP_URL` and `*.test`.
