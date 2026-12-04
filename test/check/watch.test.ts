import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  for (let i = 0; i < 250 && !ready(); i += 1) await pause(20);
  expect(ready()).toBe(true);
}

describe("the source watch behind emit --watch", () => {
  it("does not watch what the scan skips", async () => {
    // node_modules above all: on Linux, watching it is thousands of inotify watches for
    // files the scan never reads.
    await mkdir(join(dir, "node_modules", "pkg"), { recursive: true });
    await mkdir(join(dir, "src"), { recursive: true });
    await start();

    await writeFile(join(dir, "node_modules", "pkg", "index.tsx"), `ss({ md: "p-4" })`);
    await pause(300);
    expect(calls).toBe(0);

    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await until(() => calls > 0);
  });

  it("does not rescan for a stylesheet, or the temporary file a write leaves", async () => {
    // Tailwind writing its output, or emit renaming over the file it keeps, would otherwise
    // be a rescan each that finds nothing new.
    await mkdir(join(dir, "src"), { recursive: true });
    await start();

    await writeFile(join(dir, "src", "app.css"), "@import 'tailwindcss';");
    await writeFile(join(dir, "src", ".tailess.1.1.tmp"), "");
    await pause(300);
    expect(calls).toBe(0);
  });

  it("settles a burst of saves into one rescan", async () => {
    await mkdir(join(dir, "src"), { recursive: true });
    await start();
    for (let i = 0; i < 5; i += 1)
      await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-${i}" })`);
    await until(() => calls > 0);
    await pause(300);
    expect(calls).toBe(1);
  });
});
