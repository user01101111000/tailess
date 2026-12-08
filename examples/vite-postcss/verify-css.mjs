// The stylesheet `vite build` wrote. Tailwind compiled it through postcss.config.mjs, and the
// classes tailess builds at runtime reached it through the Vite plugin.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const assets = join("dist", "assets");
const css = readdirSync(assets)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(join(assets, name), "utf8"))
  .join("\n");

/** How Tailwind escapes a class name inside a selector. */
const selectorFor = (cls) =>
  `.${[...cls].map((ch) => (/[a-zA-Z0-9_-]/.test(ch) ? ch : `\\${ch}`)).join("")}`;

const built = ["md:p-10", "hover:shadow-md", "dark:bg-zinc-900"];
const literal = ["rounded-lg", "border", "p-4"];
const missing = [...built, ...literal].filter((cls) => !css.includes(selectorFor(cls)));
if (!/--tailess:\s*1/.test(css)) missing.push("the integration's marker");
if (missing.length > 0) {
  console.error(`::error::the built stylesheet has no rule for ${missing.join(", ")}`);
  process.exit(1);
}
console.log(
  `all ${built.length} built and ${literal.length} literal classes have a rule in the build`,
);
