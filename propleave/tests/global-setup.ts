// Reads the local Supabase's address and keys from `supabase status`, so no key
// is written into the code. Set SUPABASE_URL, SUPABASE_DB_URL,
// SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY yourself to skip this.

import { execSync } from "node:child_process";

export default function setup() {
  if (process.env.SUPABASE_SECRET_KEY) return;
  let output: string;
  try {
    output = execSync("npx supabase status -o env", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    throw new Error("The tests need a local Supabase. Run `npx supabase start` first.");
  }
  const values = Object.fromEntries(
    [...output.matchAll(/^([A-Z_]+)="(.*)"$/gm)].map((m) => [m[1], m[2]]),
  );
  process.env.SUPABASE_URL = values.API_URL;
  process.env.SUPABASE_DB_URL = values.DB_URL;
  process.env.SUPABASE_PUBLISHABLE_KEY = values.PUBLISHABLE_KEY;
  process.env.SUPABASE_SECRET_KEY = values.SECRET_KEY;
}
