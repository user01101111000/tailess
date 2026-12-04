// Storybook is where a design system is worked on, and it builds the stylesheet with a Vite
// of its own: `.storybook/main.ts` adds both plugins there, since this package has no Vite
// config. Both halves have to reach that build — the classes tailess builds at runtime, and
// the literals Tailwind finds by itself — or a story shows an unstyled button that the
// package's own build would have styled.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join("storybook-static", "assets");
const css = readdirSync(dir)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(join(dir, name), "utf8"))
  .join("\n");

/** How Tailwind escapes a class name inside a selector. */
const selectorFor = (cls) =>
  `.${[...cls].map((ch) => (/[a-zA-Z0-9_-]/.test(ch) ? ch : `\\${ch}`)).join("")}`;

const built = ["hover:bg-violet-800", "dark:hover:bg-gray-800", "md:px-4", "md:gap-4"];
const literal = ["inline-flex", "rounded-md", "bg-violet-700", "border-gray-300", "gap-3"];
const missing = [...built, ...literal].filter((cls) => !css.includes(selectorFor(cls)));
if (!/--tailess:\s*1/.test(css)) missing.push("the integration's marker");
if (missing.length > 0) {
  console.error(`::error::Storybook's stylesheet has no rule for ${missing.join(", ")}`);
  process.exit(1);
}
console.log(
  `all ${built.length} built and ${literal.length} literal classes have a rule in Storybook's build`,
);
