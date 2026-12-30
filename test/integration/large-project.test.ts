import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * What a large project takes: memory, and files open at one time. Both are limits on a whole
 * process, so each scan here runs in one of its own, with less of them than it has elsewhere.
 * It is `dist/` that runs, and plugin-shape.test.ts sees to it that CI has one.
 */
const build = join(import.meta.dirname, "../../dist/build.js");

/** Prints how many files a scan of the folder read, and what classes it found. */
const scan = `
  import { collect } from ${JSON.stringify(pathToFileURL(build).href)};
  const { classes, files } = await collect({ roots: [process.argv[1]] });
  process.stdout.write(\`\${files.length} files: \${classes.join(" ")}\`);
`;
const node = ["--input-type=module", "--eval", scan];

/** Four megabytes, with about as many words and brackets as a minified TypeScript has. */
function minifiedLibrary(): string {
  const lines = [`function ss(e,t){return on(e,t)}var on=(e,t)=>e??t,z=ss(q1),y=on(q2,"a b");`];
  for (let size = 0; size < 4_000_000; size += (lines.at(-1) as string).length) {
    const n = lines.length;
    lines.push(
      `function q${n}(e,t){let n=e.kind;if(n===${n}&&t)return{name:"member",at:n,of:[e.pos,t.end]};` +
        `for(const r of e.members)r.set(t)||q${n}(r,/[a-z]+/g);return\`\${n}:\${t.configure}\`` +
        `+"There is no member of that name in this scope, nor in any of those around it."}`,
    );
  }
  return lines.join("");
}

describe.runIf(existsSync(build))("a large project", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "tailess-large-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  // Nearly every file is turned away by a cheap look at its text. A minified library is not:
  // its functions have names of two letters, with `ss` and `on` among them. So it is read as
  // closely as a component is, and that once needed 136 MB for one of 4 MB.
  it("has a minified library among its files read in little memory", async () => {
    await writeFile(join(dir, "library.min.js"), minifiedLibrary());
    await writeFile(join(dir, "App.tsx"), 'import { ss } from "tailess";\nss({ md: "p-4" });\n');
    // Twice what it takes, and half of what it did.
    const args = ["--max-old-space-size=64", ...node, dir];
    const { stdout, stderr, status } = spawnSync(process.execPath, args, { encoding: "utf8" });
    expect({ stdout, status }, stderr).toEqual({ stdout: "2 files: md:p-4", status: 0 });
  });

  // Windows has a limit of its own, 8,189 files, and no way to set a lower one.
  it.skipIf(process.platform === "win32")(
    "has all of its files read, where they are more than can be open",
    async () => {
      const names = Array.from({ length: 600 }, (_, i) => `${i}`.padStart(3, "0"));
      await Promise.all(
        names.map((name) => writeFile(join(dir, `${name}.ts`), `ss({ md: "p-[${name}px]" })`)),
      );
      const args = ["-c", 'ulimit -n 256 && exec "$0" "$@"', process.execPath, ...node, dir];
      const { stdout, stderr, status } = spawnSync("sh", args, { encoding: "utf8" });
      const classes = names.map((name) => `md:p-[${name}px]`).join(" ");
      expect({ stdout, status }, stderr).toEqual({ stdout: `600 files: ${classes}`, status: 0 });
    },
  );
});
