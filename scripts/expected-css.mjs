/**
 * What the stylesheet of a production build has to hold, one entry per build.
 * `verify-css.mjs` reads it.
 *
 * It is here, and not beside the app each entry is about, because Tailwind reads every
 * text file under an app's folder — a script, a README, package.json — and writes a rule
 * for every class it finds there. Each app used to keep its list in a script of its own, so
 * Tailwind read the list and styled it. The consumer's check passed with the design
 * system's stylesheet not imported at all, and in a Next.js app with tailess taken out,
 * every class it asked for still had a rule. `test/examples.test.ts` compiles each app's
 * folder with Tailwind alone, and fails on a class listed here that it finds.
 *
 *   app      the app's folder, from the repository's root. None when CI writes the app.
 *   css      what its build writes, from the app's folder: a stylesheet, or a folder.
 *   built    classes tailess builds at runtime. Only the list it hands Tailwind has them.
 *   shared   literal classes of another package. Only an `@source` that names it has them.
 *   literal  literal classes of the app's own, which Tailwind finds by itself.
 */
export const builds = {
  // Compiles the design system from its source: tailess's `content` brings what it builds
  // there, and the `@source` in app.css the rest. `hover:bg-violet-800` would prove
  // nothing here or in Storybook, since the smoke command in package.json names it.
  web: {
    app: "examples/monorepo/apps/web",
    css: "dist/assets",
    built: ["dark:hover:bg-gray-800", "md:gap-4", "md:px-4"],
    shared: ["bg-violet-700", "border-gray-300", "gap-3", "inline-flex", "rounded-md"],
  },
  // Uses the design system's build, with no tailess plugin and no scan of the package. All
  // of it arrives through `@import "@acme/ui/styles.css"`.
  consumer: {
    app: "examples/monorepo/apps/consumer",
    css: "dist/assets",
    built: ["dark:hover:bg-gray-800", "hover:bg-violet-800", "md:gap-4", "md:px-4"],
    shared: ["bg-violet-700", "border-gray-300", "gap-3", "inline-flex", "rounded-md"],
  },
  // Where the design system is worked on, with a Vite of its own: `.storybook/main.ts` adds
  // both plugins there, since the package has no Vite config.
  storybook: {
    app: "examples/monorepo/packages/ui",
    css: "storybook-static/assets",
    built: ["dark:hover:bg-gray-800", "md:gap-4", "md:px-4"],
    literal: ["bg-violet-700", "border-gray-300", "gap-3", "inline-flex", "rounded-md"],
  },
  // Tailwind's own CLI, with no PostCSS and no plugin: what tailess builds arrives only
  // through the file `tailess emit` writes.
  "tailwind-cli": {
    app: "examples/tailwind-cli",
    css: "dist/app.css",
    built: ["dark:bg-zinc-900", "hover:shadow-md"],
    literal: ["border", "p-4", "rounded-lg"],
  },
  // Tailwind through postcss.config, and tailess through the Vite plugin.
  "vite-postcss": {
    app: "examples/vite-postcss",
    css: "dist/assets",
    built: ["dark:bg-zinc-900", "hover:shadow-md"],
    literal: ["border", "p-4", "rounded-lg"],
  },
  // The app the `nextjs` job in ci.yml writes. All of `static`: webpack puts stylesheets in
  // `static/css`, and Turbopack in `static/chunks`.
  next: {
    css: ".next/static",
    built: [
      "dark:bg-black",
      "dark:hover:text-white",
      "has-[>_code]:text-blue-700",
      "hover:underline",
      "md:p-10",
      "md:p-8",
    ],
  },
};
