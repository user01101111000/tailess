// The stylesheet Tailwind's own CLI built, with no PostCSS and no tailess plugin. The classes
// tailess builds reach it only through the file `tailess emit` writes and app.css imports;
// the literal ones Tailwind finds by itself.
import { readFileSync } from "node:fs";

const css = readFileSync("dist/app.css", "utf8");

/** How Tailwind escapes a class name inside a selector. */
const selectorFor = (cls) =>
  `.${[...cls].map((ch) => (/[a-zA-Z0-9_-]/.test(ch) ? ch : `\\${ch}`)).join("")}`;

const built = ["md:p-10", "hover:shadow-md"];
const literal = ["rounded-lg", "border", "p-4"];
const missing = [...built, ...literal].filter((cls) => !css.includes(selectorFor(cls)));
if (!/--tailess:\s*1/.test(css)) missing.push("the integration's marker");
if (missing.length > 0) {
  console.error(`::error::dist/app.css has no rule for ${missing.join(", ")}`);
  process.exit(1);
}
console.log(
  `all ${built.length} built and ${literal.length} literal classes have a rule in dist/app.css`,
);
