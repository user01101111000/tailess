import tailess from "tailess/vite";

// Tailwind comes from postcss.config.mjs, so tailess is the only plugin here — no
// `tailwindcss()` beside it. The Vite plugin rather than the PostCSS one, because only a
// plugin with the dev server's watcher follows a file created while it runs.
export default {
  plugins: [tailess({ diagnostics: "error" })],
};
