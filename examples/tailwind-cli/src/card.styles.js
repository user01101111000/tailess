import { ss } from "tailess";

// What a component hands its root element. `md:p-10` and `hover:shadow-md` are built at
// runtime, so Tailwind's CLI finds them only in the file `tailess emit` writes.
export const card = ss({ base: "rounded-lg border p-4", md: "p-10", hover: "shadow-md" });
