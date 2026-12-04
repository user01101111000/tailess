/// <reference types="node" />
import { type Dirent, type FSWatcher, watch } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { isScannable } from "../extract/collect.js";

/**
 * What `tailess emit --watch` keeps an eye on: every directory under the roots that the
 * scan could read a file in.
 *
 * One non-recursive watch per directory, not one recursive watch per root. Node's recursive
 * watch on Linux walks and watches everything below it — `node_modules` included, which the
 * scan never reads — and on a big project that is slow to start and can run out of inotify
 * watches. So the directories the scan skips are skipped here too, and the set is walked
 * again after every change, which is how a folder made after the start is picked up.
 */
export interface SourceWatch {
  /** Stop watching, once whatever `changed` call is under way has finished. */
  close(): Promise<void>;
}

/** How long a burst of events has to go quiet first: an editor saves in several steps. */
const settle = 50;

/**
 * The longest a burst can put the rescan off. Windows reports a removed folder to its own
 * watch over and over, as fast as it can, and each report reset the wait: the rescan that
 * would have dropped that watch never ran.
 */
const longest = 500;

export async function watchSources(
  roots: readonly string[],
  skipped: ReadonlySet<string>,
  extensions: Set<string>,
  changed: () => Promise<void>,
): Promise<SourceWatch> {
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | undefined;
  let queue: Promise<void> = Promise.resolve();
  let closed = false;

  const rescan = (): void => {
    timer = undefined;
    since = undefined;
    queue = queue
      .then(async () => {
        if (closed) return;
        await sync();
        await changed();
      })
      .catch((error: unknown) => {
        console.error("[tailess] could not refresh after a change:", error);
      });
  };

  const schedule = (): void => {
    if (closed) return;
    const now = Date.now();
    since ??= now;
    // Past the longest wait, a burst no longer puts the rescan off: the one pending runs.
    if (timer !== undefined && now - since >= longest) return;
    clearTimeout(timer);
    timer = setTimeout(rescan, settle);
  };

  /** Close the watch on `dir`, which is gone. */
  const drop = (dir: string): void => {
    watchers.get(dir)?.close();
    watchers.delete(dir);
  };

  // A file the scan reads, a new folder or a gone one. Not the stylesheet Tailwind just
  // wrote, nor the temporary file a rename-over write leaves for an instant, nor a folder
  // already watched that is still there: Windows tells the parent about one every time a
  // file inside it is written. Each of those would be a rescan that finds nothing new.
  const heard = (dir: string, name: string | Buffer | null): void => {
    const entry = name === null ? null : String(name);
    // Windows names the watched folder itself, by its full path, once it has been removed.
    if (entry !== null && isAbsolute(entry)) {
      drop(dir);
      schedule();
      return;
    }
    if (entry === null || isScannable(entry, extensions)) {
      schedule();
      return;
    }
    if (extname(entry) !== "") return;
    const path = join(dir, entry);
    void kind(path).then(async (found) => {
      if (found === "other" || (found === "folder" && watchers.has(path))) return;
      // Nothing by that name: a folder removed — or the watched folder naming itself, which
      // is no change to anything inside it.
      if (found === "none" && entry === basename(dir) && (await kind(dir)) === "folder") return;
      schedule();
    });
  };

  async function sync(): Promise<void> {
    const wanted = new Set<string>();
    for (const root of roots) {
      const path = resolve(root);
      if ((await kind(path)) === "folder") await walk(path, skipped, wanted, new Set());
      else wanted.add(dirname(path));
    }
    for (const dir of watchers.keys()) if (!wanted.has(dir)) drop(dir);
    for (const dir of wanted) {
      if (watchers.has(dir)) continue;
      try {
        const watcher = watch(dir, (_event, name) => heard(dir, name));
        // A folder removed while watched errors on some platforms rather than going quiet.
        watcher.on("error", () => {
          drop(dir);
          schedule();
        });
        watchers.set(dir, watcher);
      } catch {
        // Gone between the walk and the watch; the next pass will not find it either.
      }
    }
  }

  await sync();
  return {
    async close() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      await queue;
    },
  };
}

/** What is at `path`: a folder, something else, or nothing any more. */
async function kind(path: string): Promise<"folder" | "other" | "none"> {
  try {
    return (await stat(path)).isDirectory() ? "folder" : "other";
  } catch {
    return "none";
  }
}

/** Every directory under `dir` the scan could read, following a linked folder once. */
async function walk(
  dir: string,
  skipped: ReadonlySet<string>,
  found: Set<string>,
  seen: Set<string>,
): Promise<void> {
  let real = dir;
  let entries: Dirent[] = [];
  try {
    real = await realpath(dir);
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    // Gone since the parent was read; the next pass will not find it either.
  }
  if (seen.has(real)) return;
  seen.add(real);
  found.add(dir);
  await Promise.all(
    entries.map(async (entry) => {
      if (skipped.has(entry.name)) return;
      const path = join(dir, entry.name);
      const folder =
        entry.isDirectory() || (entry.isSymbolicLink() && (await kind(path)) === "folder");
      if (folder) await walk(path, skipped, found, seen);
    }),
  );
}
