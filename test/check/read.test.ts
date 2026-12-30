import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectOf, readPackage, repositoryOf } from "../../src/check/read.js";
import { readText } from "../../src/extract/read.js";
import { packageOf } from "../../src/integration/stylesheet.js";

/** Outside this repository, where nothing above the folder is one. */
let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tailess-read-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the folder a project is in", () => {
  const app = () => join(dir, "apps", "web");
  beforeEach(async () => {
    await mkdir(join(app(), "src"), { recursive: true });
    await writeFile(join(dir, "package.json"), "{}");
    await writeFile(join(app(), "package.json"), "{}");
  });

  it("is its repository's, and no further up", async () => {
    await mkdir(join(app(), ".git"));
    expect(await repositoryOf(join(app(), "src"))).toBe(app());
    expect(await projectOf(join(app(), "src"))).toBe(app());
  });

  it("is found by the file a worktree or a submodule has, too", async () => {
    await writeFile(join(dir, ".git"), "gitdir: ../elsewhere\n");
    expect(await repositoryOf(app())).toBe(dir);
  });

  it("is that of the highest package.json in a container with no repository", async () => {
    expect(await repositoryOf(app())).toBeUndefined();
    expect(await projectOf(join(app(), "src"))).toBe(dir);
  });

  it("is the folder itself where nothing marks one", async () => {
    await rm(join(dir, "package.json"));
    await rm(join(app(), "package.json"));
    expect(await projectOf(app())).toBe(app());
  });

  it("is not the package's, which is the nearest package.json's", async () => {
    expect(await packageOf(join(app(), "src", "page.ts"))).toBe(app());
    expect(await packageOf(join(dir, "apps", "x.css"))).toBe(dir);
  });
});

describe("a file that cannot be read", () => {
  it("has no text, and a package.json there has nothing in it", async () => {
    expect(await readText(join(dir, "missing.css"))).toBeUndefined();
    expect(await readText(dir)).toBeUndefined();
    expect(await readPackage(dir)).toEqual({});
    for (const text of ["{ broken", "null", '"text"']) {
      await writeFile(join(dir, "package.json"), text);
      expect(await readPackage(dir)).toEqual({});
    }
  });
});
