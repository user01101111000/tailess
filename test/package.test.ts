import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * What npm installs, which nobody sees from in here.
 *
 * It went from 0.9 MB in 0.12 to 3 MB in 0.32 before anybody looked: five copies of the scanner,
 * a source map beside most files, and a changelog that every release makes longer.
 *
 * These read `dist/`, so they only mean something after a build.
 */
const root = new URL("../", import.meta.url);
const dist = fileURLToPath(new URL("dist/", root));
const built = existsSync(dist);

// As in `integration/plugin-shape.test.ts`: skipped before a first build, but never in CI.
if (!built && process.env.CI) {
  throw new Error("dist/ is missing, so what the package holds would go unread. Build first.");
}

const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const files = built
  ? readdirSync(dist, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => posix.extname(file) !== "")
  : [];
const read = (file: string): string => readFileSync(`${dist}/${file}`, "utf8");

/** The files that `entry` loads, itself among them. A declaration loads declarations. */
function loadedBy(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry) || !files.includes(entry)) return seen;
  seen.add(entry);
  for (const match of read(entry).matchAll(/\b(?:from|import|require)[ (]*["'](\.[^"']+)["']/g)) {
    const file = posix.join(posix.dirname(entry), match[1] as string);
    loadedBy(/\.d\.c?ts$/.test(entry) ? file.replace(/\.(c?)js$/, ".d.$1ts") : file, seen);
  }
  return seen;
}

describe.runIf(built)("the published package", () => {
  it("is the build alone, beside what npm always adds", () => {
    // Not the changelog: nothing reads it in node_modules, and the README links to it on GitHub.
    expect(manifest.files).toEqual(["dist"]);
  });

  it("has no source maps, and no file that asks for one", () => {
    expect(files.filter((file) => file.endsWith(".map"))).toEqual([]);
    expect(files.filter((file) => /^\/\/# sourceMappingURL=.*\s*$/m.test(read(file)))).toEqual([]);
  });

  it("has every file its entries name, and none that nothing loads", () => {
    const entries =
      JSON.stringify([manifest.exports, manifest.bin]).match(/(?<=dist\/)[^"]+/g) ?? [];
    expect(entries.filter((entry) => !files.includes(entry))).toEqual([]);
    const loaded = new Set(entries.flatMap((entry) => [...loadedBy(entry)]));
    expect(files.filter((file) => !loaded.has(file))).toEqual([]);
  });

  it.each([".js", ".cjs"])("has each function of the build half once in its %s files", (format) => {
    // The browser half is built on its own and may repeat a line or two of the other.
    const runtime = loadedBy(`index${format}`);
    const homes = new Map<string, string[]>();
    for (const file of files) {
      if (!file.endsWith(format) || runtime.has(file)) continue;
      for (const [text] of read(file).matchAll(/^(?:async )?function\*? \w+[\s\S]*?^\}/gm)) {
        homes.set(text, [...(homes.get(text) ?? []), file]);
      }
    }
    // Written the way this looks for, that is: a minified build would have none to compare.
    expect(homes.size).toBeGreaterThan(100);
    expect([...homes.values()].filter((home) => home.length > 1)).toEqual([]);
  });
});
