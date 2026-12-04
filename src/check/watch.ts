/// <reference types="node" />
import { type FSWatcher, watch } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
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

export async function watchSources(
  roots: readonly string[],
  skipped: ReadonlySet<string>,
  extensions: Set<string>,
  changed: () => Promise<void>,
): Promise<SourceWatch> {
  const watchers = new Map<string, FSWatcher>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let closed = false;

  const schedule = (): void => {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      queue = queue
        .then(async () => {
          if (closed) return;
          await sync();
          await changed();
        })
        .catch((error: unknown) => {
          console.error("[tailess] could not refresh after a change:", error);
        });
    }, settle);
  };

  // A file the scan reads, a new folder or a gone one. Not the stylesheet Tailwind just
  // wrote, nor the temporary file a rename-over write leaves for an instant, nor a folder
  // already watched: Windows tells the parent about one every time a file inside it is
  // written. Each of those would be a rescan that finds nothing new.
  const heard = (dir: string, name: string | Buffer | null): void => {
    const entry = name === null ? null : String(name);
    if (entry === null || isScannable(entry, extensions)) {
      schedule();
      return;
    }
    if (extname(entry) !== "") return;
    const path = join(dir, entry);
    if (watchers.has(path)) return;
    stat(path).then(
      (found) => {
        if (found.isDirectory()) schedule();
      },
      () => schedule(),
    );
  };

  async function sync(): Promise<void> {
    const wanted = new Set<string>();
    for (const root of roots) {
      const path = resolve(root);
      const folder = await stat(path).then(
        (found) => found.isDirectory(),
        () => false,
      );
      if (folder) await walk(path, skipped, wanted, new Set());
      else wanted.add(dirname(path));
    }
    for (const [dir, watcher] of watchers) {
      if (wanted.has(dir)) continue;
      watcher.close();
      watchers.delete(dir);
    }
    for (const dir of wanted) {
      if (watchers.has(dir)) continue;
      try {
        const watcher = watch(dir, (_event, name) => heard(dir, name));
        // A folder removed while watched errors on some platforms rather than going quiet.
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(dir);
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

/** Every directory under `dir` the scan could read, following a linked folder once. */
async function walk(
  dir: string,
  skipped: ReadonlySet<string>,
  found: Set<string>,
  seen: Set<string>,
): Promise<void> {
  const real = await realpath(dir).catch(() => dir);
  if (seen.has(real)) return;
  seen.add(real);
  found.add(dir);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map(async (entry) => {
      if (skipped.has(entry.name)) return;
      const path = join(dir, entry.name);
      const folder =
        entry.isDirectory() ||
        (entry.isSymbolicLink() &&
          (await stat(path).then(
            (target) => target.isDirectory(),
            () => false,
          )));
      if (folder) await walk(path, skipped, found, seen);
    }),
  );
}
