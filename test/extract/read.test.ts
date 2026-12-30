import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCache, collect, namesIn } from "../../src/extract/collect.js";
import { readFolder, readText } from "../../src/extract/read.js";

/**
 * A process can have only so many files open, and a project can have more than that. What
 * cannot be opened is not empty: a scan that took it for that lost its classes in silence.
 */

// A pass-through to the real ones, but where a test stands in for them.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile), readdir: vi.fn(actual.readdir) };
});

const reads = vi.mocked(readFile);
const lists = vi.mocked(readdir);
const refusal = (code: string) => Object.assign(new Error(`${code}: no`), { code });

afterEach(() => {
  reads.mockReset();
  lists.mockReset();
  vi.useRealTimers();
});

describe("reading files", () => {
  it("has 64 open at one time however many are asked for, and reads them all", async () => {
    let open = 0;
    let most = 0;
    reads.mockImplementation(async (file) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise(setImmediate);
      open -= 1;
      if (String(file).endsWith("7")) throw refusal("ENOENT");
      return `text of ${file}`;
    });
    const files = Array.from({ length: 1_000 }, (_, i) => `${i}`);
    // Twice, since a place that is not given back is missed only by the next one.
    for (let round = 0; round < 2; round += 1) {
      expect(await Promise.all(files.map(readText))).toEqual(
        files.map((file) => (file.endsWith("7") ? undefined : `text of ${file}`)),
      );
    }
    expect(most).toBe(64);
  });

  it("waits while the rest of the process has too many open", async () => {
    reads
      .mockRejectedValueOnce(refusal("EMFILE"))
      .mockRejectedValueOnce(refusal("ENFILE"))
      .mockResolvedValueOnce("text");
    expect(await readText("a.ts")).toBe("text");
  });

  it("fails when that does not pass, since the file is there", async () => {
    vi.useFakeTimers();
    reads.mockRejectedValue(refusal("EMFILE"));
    const read = expect(readText("a.ts")).rejects.toThrow("EMFILE");
    await vi.runAllTimersAsync();
    await read;
  });
});

describe("what could not be read", () => {
  let dir = "";
  beforeEach(async () => {
    clearCache();
    dir = await mkdtemp(join(tmpdir(), "tailess-unread-"));
    await writeFile(join(dir, "a.ts"), 'import "./b"; ss({ md: "p-4" });');
    // A file changed a moment ago is read again in any case.
    await utimes(join(dir, "a.ts"), new Date(0), new Date(0));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("is read by the next scan, though it has not changed", async () => {
    reads.mockRejectedValueOnce(refusal("EBUSY"));
    expect((await collect({ roots: [dir] })).classes).toEqual([]);
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-4"]);
  });

  it("is waited for when it is a folder, too", async () => {
    lists.mockRejectedValueOnce(refusal("EMFILE")).mockRejectedValueOnce(refusal("ENFILE"));
    expect((await collect({ roots: [dir] })).classes).toEqual(["md:p-4"]);
    expect(await readFolder(join(dir, "a.ts"))).toBeUndefined();
    expect(await readFolder(join(dir, "none"))).toBeUndefined();
  });

  it("still has reported what the first reading of it found", async () => {
    // It is read a second time for what it takes from a file that hands tailess on.
    const file = join(dir, "a.ts");
    await writeFile(join(dir, "ui.ts"), 'export { ss } from "tailess";');
    await writeFile(
      file,
      'import { ss } from "./ui";\nimport { on as when } from "tailess";\nss({ md: "p-4" });\nwhen("hover", "p-4");\n',
    );
    let times = 0;
    const { readFile: real } =
      await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
    reads.mockImplementation((path, options) => {
      if (path === file) times += 1;
      return times === 2 ? Promise.reject(refusal("EBUSY")) : real(path, options);
    });
    const kinds = async () => (await collect({ roots: [dir] })).diagnostics.map(({ kind }) => kind);
    expect(await kinds()).toEqual(["renamed-import"]);
    expect(times).toBe(2);
    expect(await kinds()).toEqual(["renamed-import"]);
  });

  it("is asked again what it names", async () => {
    const scan = await collect({ roots: [dir] });
    const named = async () => [...(await namesIn(scan, [])).values()].map(({ modules }) => modules);
    reads.mockRejectedValueOnce(refusal("EBUSY"));
    expect(await named()).toEqual([[]]);
    expect(await named()).toEqual([["./b"]]);
  });
});
