import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SourceWatch, watchSources } from "../../src/check/watch.js";
import { normalizeExtensions, skippedEverywhere } from "../../src/extract/collect.js";

/**
 * What `tailess emit --watch` listens to. `run.test.ts` covers the file it keeps; these cover
 * the noise it must not turn into rescans, and the directories it must not watch at all.
 */

let dir = "";
let watching: SourceWatch | undefined;
let calls = 0;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tailess-watch-sources-"));
  calls = 0;
});

afterEach(async () => {
  await watching?.close();
  watching = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function start(): Promise<void> {
  watching = await watchSources([dir], skippedEverywhere(), normalizeExtensions(), async () => {
    calls += 1;
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(ready: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ready(); i += 1) await pause(20);
  expect(ready()).toBe(true);
}

/**
 * Wait for the count to stop moving for 300 ms, and return it. A loaded CI runner delivers
 * the last events of one change after the rescan they started, which is a second rescan and
 * no fault; a count that never settles is one.
 */
async function settled(): Promise<number> {
  let seen = -1;
  while (seen !== calls) {
    seen = calls;
    await pause(300);
  }
  return seen;
}

describe("the source watch behind emit --watch", () => {
  it("does not watch what the scan skips", async () => {
    // node_modules above all: on Linux, watching it is thousands of inotify watches for
    // files the scan never reads.
    await mkdir(join(dir, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(dir, "src"), { recursive: true });
    await start();
    // macOS delivers events late, so the folders made just before the start can arrive
    // after it. What is measured is what the write below causes, from a settled count.
    const before = await settled();

    await writeFile(join(dir, "node_modules", "pkg", "index.tsx"), `ss({ md: "p-4" })`);
    await pause(300);
    expect(calls).toBe(before);

    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await until(() => calls > before);
  });

  it("does not rescan for a stylesheet, or the temporary file a write leaves", async () => {
    // Tailwind writing its output, or emit renaming over the file it keeps, would otherwise
    // be a rescan each that finds nothing new.
    await mkdir(join(dir, "src"), { recursive: true });
    await start();
    const before = await settled();

    await writeFile(join(dir, "src", "app.css"), "@import 'tailwindcss';");
    await writeFile(join(dir, "src", ".tailess.1.1.tmp"), "");
    await pause(300);
    expect(calls).toBe(before);
  });

  it("rescans when a folder is removed, and stops watching it", async () => {
    // On Windows the removed folder's own watch reports it by its full path, over and over;
    // each report put the rescan off again, and it never ran.
    await mkdir(join(dir, "src", "gone"), { recursive: true });
    await writeFile(join(dir, "src", "gone", "a.tsx"), `ss({ md: "p-4" })`);
    await start();
    await rm(join(dir, "src", "gone"), { recursive: true, force: true });
    await until(() => calls > 0);
    // Quiet afterwards: no watch is left on it to keep reporting. With one left, the count
    // never settles — a rescan every half second, for as long as the watch runs.
    const after = await settled();
    await pause(700);
    expect(calls).toBe(after);
  });

  it("follows a linked folder to where it points", async () => {
    // The scan reads through a link; a watch that did not would miss every save there.
    const elsewhere = await mkdtemp(join(tmpdir(), "tailess-watch-elsewhere-"));
    try {
      await mkdir(join(dir, "src"), { recursive: true });
      await symlink(elsewhere, join(dir, "src", "linked"), "junction");
      await start();
      await writeFile(join(elsewhere, "a.tsx"), `ss({ md: "p-4" })`);
      await until(() => calls > 0);
    } finally {
      await watching?.close();
      watching = undefined;
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("keeps watching after a refresh fails, and says so", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await mkdir(join(dir, "src"), { recursive: true });
    watching = await watchSources([dir], skippedEverywhere(), normalizeExtensions(), async () => {
      calls += 1;
      if (calls === 1) throw new Error("the file went away mid-read");
    });
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await until(() => said.mock.calls.length > 0);
    expect(String(said.mock.calls[0]?.[0])).toContain("could not refresh");

    const before = await settled();
    await writeFile(join(dir, "src", "b.tsx"), `ss({ md: "p-6" })`);
    await until(() => calls > before);
    said.mockRestore();
  });

  it("settles a burst of saves into one rescan", async () => {
    await mkdir(join(dir, "src"), { recursive: true });
    await start();
    // Synchronous, so the five land together: written with awaits between them, a loaded
    // runner spaced them past the settling time, and each one was a burst of its own.
    for (let i = 0; i < 5; i += 1) {
      writeFileSync(join(dir, "src", "a.tsx"), `ss({ md: "p-${i}" })`);
    }
    await until(() => calls > 0);
    expect(await settled()).toBe(1);
  });
});
