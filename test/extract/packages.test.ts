import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asRunHere, onDisk, packageFolder, packageVersion } from "../../src/extract/packages.js";
import { withPnp } from "../helpers/pnp.js";

/**
 * Where an installed package is. With Yarn's Plug'n'Play that is not in `node_modules`, and
 * looked for there, none was installed: `check` then failed a call to another library and
 * passed a broken one of tailess's, and two areas of a project had each other's classes.
 */

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tailess-packages-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function put(...files: string[]): Promise<void> {
  for (const file of files) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), "{}");
  }
}

describe("the folder of a package", () => {
  it("is the nearest in node_modules that has a manifest, or that the caller takes", async () => {
    await put("node_modules/ui/package.json", "app/node_modules/ui/index.js");
    const from = join(dir, "app/src");
    expect(packageFolder("ui", from)).toBe(join(dir, "node_modules/ui"));
    expect(packageFolder("ui", from, existsSync)).toBe(join(dir, "app/node_modules/ui"));
    expect(packageFolder("other", from)).toBeUndefined();
  });

  it("has the manifest that says which version it is", async () => {
    const manifests = {
      ui: '{ "version": "4.3.2" }',
      none: "{}",
      odd: '{ "version": 4 }',
      torn: "{",
    };
    for (const [name, text] of Object.entries(manifests)) {
      await put(`node_modules/${name}/package.json`);
      await writeFile(join(dir, "node_modules", name, "package.json"), text);
    }
    expect(packageVersion("ui", join(dir, "app/src"))).toBe("4.3.2");
    for (const name of ["none", "odd", "torn", "other"]) {
      expect(packageVersion(name, dir)).toBeUndefined();
    }
  });

  it("is where Plug'n'Play says", () => {
    const virtual = ".yarn/__virtual__/ui-virtual-1/1/packages/ui";
    const events = "cache/events.zip/node_modules/events";
    withPnp(dir, { "@acme/ui": `${virtual}/`, events: `${events}/` });
    expect(packageFolder("@acme/ui", dir)).toBe(join(dir, virtual));
    // Called like a module of Node's, as npm's `events` and `buffer` are.
    expect(packageFolder("events", dir)).toBe(join(dir, events));
    expect(packageFolder("other", dir)).toBeUndefined();
  });

  it("is in node_modules for what Plug'n'Play leaves to Node", async () => {
    // It gives the file that Node finds then, and an error where Node finds none.
    withPnp(dir, { ui: "old/node_modules/ui/index.js" });
    await put("old/node_modules/ui/package.json", "old/node_modules/theme/package.json");
    for (const name of ["ui", "theme"]) {
      expect(packageFolder(name, join(dir, "old"))).toBe(join(dir, "old/node_modules", name));
    }
  });

  it("is none for a path from the root, which names no package", () => {
    withPnp(dir);
    expect(packageFolder("", dir)).toBeUndefined();
  });
});

it("knows a file by the path it has on the disk", () => {
  const card = join(dir, "packages/ui/Card.tsx");
  const virtual = join(dir, ".yarn/__virtual__/ui-virtual-1/1/packages/ui/Card.tsx");
  expect(onDisk(virtual)).toBe(virtual);
  withPnp(dir);
  expect([card, virtual].map(onDisk)).toEqual([card, card]);
});

it("names the commands that this project runs", () => {
  const advice = "Run `npx tailess init`. `npx tailess doctor` says why.";
  expect(asRunHere(advice)).toBe(advice);
  withPnp(dir);
  expect(asRunHere(advice)).toBe("Run `yarn tailess init`. `yarn tailess doctor` says why.");
});
