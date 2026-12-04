// `npm run dev`: one emit first, so the `@import "./tailess.css"` in app.css resolves before
// Tailwind starts, then both watchers side by side until either stops or you press Ctrl+C.
import { spawn, spawnSync } from "node:child_process";

const emit = [
  "node_modules/tailess/dist/cli.js",
  "emit",
  "--content",
  "src",
  "--out",
  "src/tailess.css",
];
const first = spawnSync(process.execPath, emit, { stdio: "inherit" });
if (first.status !== 0) process.exit(first.status ?? 1);

const stdio = ["ignore", "inherit", "inherit"];
const children = [
  spawn(process.execPath, [...emit, "--watch"], { stdio }),
  // `--watch=always`, not `--watch`: Tailwind's CLI stops watching once its stdin closes,
  // and under a process runner it is closed from the start.
  spawn(
    process.execPath,
    [
      "node_modules/@tailwindcss/cli/dist/index.mjs",
      "-i",
      "src/app.css",
      "-o",
      "dist/app.css",
      "--watch=always",
    ],
    { stdio },
  ),
];

const stop = () => {
  for (const child of children) if (child.exitCode === null) child.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
for (const child of children) {
  child.on("exit", (code) => {
    process.exitCode ||= code ?? 0;
    stop();
  });
}
