/**
 * Proves a production build wrote a rule for every class `expected-css.mjs` lists for it.
 *
 * CI runs `tailess check --dist` as well, which asks this of every class tailess builds in
 * the source. This is the answer that shares no code with it, and the only one for a class
 * the check does not cover: a literal of another package, or anything in an app that has
 * no tailess of its own.
 *
 * Run it from the app's folder, after its build:
 *
 *   node ../../scripts/verify-css.mjs tailwind-cli
 *
 * Exit 0 when every class has a rule, 1 when one does not, 2 when nothing could be checked.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { builds } from "./expected-css.mjs";

/** Exits 2: there was nothing to check, so nothing is proved either way. */
function unusable(message) {
  console.error(`::error::${message}`);
  process.exit(2);
}

/** Every stylesheet at `path`: the file itself, or each one in the folder. */
function stylesheets(path) {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return [path];
  return readdirSync(path, { recursive: true })
    .filter((file) => file.endsWith(".css"))
    .map((file) => join(path, file));
}

/** Whether `css` has a rule for exactly `cls`: `.border-gray-300` is not one for `border`. */
function hasRule(css, cls) {
  // As Tailwind escapes a class in a selector. A leading digit needs more; no list has one.
  const selector = `.${[...cls].map((ch) => (/[\w-]/.test(ch) ? ch : `\\${ch}`)).join("")}`;
  return css.split(selector).some((after, i) => i > 0 && !/^[\w\\-]/.test(after));
}

const name = process.argv[2] ?? "";
if (!Object.hasOwn(builds, name)) {
  unusable(`no build is called "${name}". There is ${Object.keys(builds).join(", ")}.`);
}
const { css: path, built, shared = [], literal = [] } = builds[name];

let css = "";
try {
  css = stylesheets(path)
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
} catch {}
if (css === "") unusable(`no CSS at ${path}. Build first, and run this from the app's folder.`);

const wanted = [...built, ...shared, ...literal];
const missing = wanted.filter((cls) => !hasRule(css, cls));
// What the integration adds beside the list, so its absence says the whole of it never came.
if (!/--tailess:\s*1/.test(css)) missing.push("the integration's marker");
if (missing.length > 0) {
  console.error(`::error::the ${name} build has no rule for ${missing.join(", ")}`);
  process.exit(1);
}
console.log(
  `the ${name} build has a rule for all ${wanted.length} classes, ` +
    `${built.length} of them built by tailess at runtime`,
);
