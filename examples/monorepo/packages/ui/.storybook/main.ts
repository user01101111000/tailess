import type { StorybookConfig } from "@storybook/react-vite";
import tailwindcss from "@tailwindcss/vite";
import tailess from "tailess/vite";
import { mergeConfig } from "vite";

// The design system has no Vite config of its own — it builds with tsup — so Storybook's
// is where the two plugins go. Order does not matter.
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  framework: "@storybook/react-vite",
  core: { disableTelemetry: true },
  viteFinal: (vite) =>
    mergeConfig(vite, { plugins: [tailwindcss(), tailess({ diagnostics: "error" })] }),
};

export default config;
