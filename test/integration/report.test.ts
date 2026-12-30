import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FileDiagnostic } from "../../src/extract/collect.js";
import { clearReported, reportDiagnostics, warnOnce } from "../../src/integration/report.js";
import { withPnp } from "../helpers/pnp.js";

/**
 * A dev server rescans on every keystroke. Printing the same problem each time would
 * bury the one line the developer is actually looking for, so the reporter remembers
 * what it has said — and this pins that, because the failure is invisible in a unit
 * test of the diagnostics themselves.
 */

afterEach(() => {
  clearReported();
  vi.restoreAllMocks();
});

const root = join("C:", "project");
const diagnostic = (message: string, file = join(root, "src", "Card.tsx")): FileDiagnostic => ({
  kind: "dead-class",
  message,
  file,
});

it("prints advice once, with the command that this project runs", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  withPnp(root);
  for (let i = 0; i < 2; i += 1) warnOnce("order", "`npx tailess doctor` says what to change.");
  expect(warn.mock.calls).toEqual([["`yarn tailess doctor` says what to change."]]);
});

describe("reportDiagnostics", () => {
  it("prints a problem once, however many rebuilds ask", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 5; i += 1) reportDiagnostics([diagnostic("p-4 is dead")], root);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("prints the path relative to the project, not the absolute one", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reportDiagnostics([diagnostic("p-4 is dead")], root);
    const [line] = warn.mock.calls[0] as [string];
    expect(line).toContain(join("src", "Card.tsx"));
    expect(line).not.toContain(root);
    expect(line.startsWith("[tailess] ")).toBe(true);
  });

  it("tells two files apart even when the problem is identical", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reportDiagnostics(
      [
        diagnostic("p-4 is dead", join(root, "src", "A.tsx")),
        diagnostic("p-4 is dead", join(root, "src", "B.tsx")),
      ],
      root,
    );
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("falls back to the full path when the file is outside the project", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A monorepo `content` can point at a sibling package.
    reportDiagnostics([diagnostic("p-4 is dead", join(root, "..", "ui", "B.tsx"))], root);
    const [line] = warn.mock.calls[0] as [string];
    expect(line).toContain("B.tsx");
  });

  it("says nothing when there is nothing to say", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reportDiagnostics([], root);
    expect(warn).not.toHaveBeenCalled();
  });
});

const one = [diagnostic("p-4 is dead")];
const two = [diagnostic("p-4 is dead"), diagnostic("flex is dead", join(root, "src", "Row.tsx"))];

describe("what a build does about them", () => {
  it("prints and keeps going by default", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => reportDiagnostics(one, root)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("says nothing at all when switched off", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reportDiagnostics(one, root, "off");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("prints the whole list before failing, so one build shows everything", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => reportDiagnostics(two, root, "error")).toThrow(/2 build-time diagnostics/);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("fails on a repeat the dedupe already swallowed", () => {
    // The class is still unstyled on the second build; only the printing is deduped.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() => reportDiagnostics(one, root, "error")).toThrow();
    expect(() => reportDiagnostics(one, root, "error")).toThrow();
    warn.mockRestore();
  });

  it("does not fail a clean build", () => {
    expect(() => reportDiagnostics([], root, "error")).not.toThrow();
  });

  it("prints a note about working CSS but never fails the build over it", () => {
    // An added breakpoint, a custom variant, a moved width: the README calls these
    // informational, and a project that declared its keys the documented way could not
    // build under the documented CI setting because of them.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const note: FileDiagnostic = {
      kind: "theme-drift",
      message: 'your theme adds the "3xl" breakpoint',
      file: join(root, "src", "app.css"),
      informational: true,
    };
    expect(() => reportDiagnostics([note], root, "error")).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    // Beside a real one, only the real one counts.
    expect(() => reportDiagnostics([note, ...one], root, "error")).toThrow(
      /1 build-time diagnostic,/,
    );
    warn.mockRestore();
  });
});
