import { ss } from "tailess";

// What a component hands its root element. Its variant classes are built at runtime, so
// Tailwind finds them only in the list tailess hands it.
export const card = ss({
  base: "rounded-lg border p-4",
  md: "p-10",
  hover: "shadow-md",
  dark: "bg-zinc-900",
});
