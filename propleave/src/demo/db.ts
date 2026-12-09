// The demo's database: PGlite (Postgres compiled to WebAssembly) running the
// real migrations in the browser, so the demo follows exactly the same rules,
// permissions and row-level security as the live Supabase project.

import { PGlite, types, type Transaction } from "@electric-sql/pglite";
import stubs from "./stubs.sql?raw";

const migrationFiles = import.meta.glob("../../supabase/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Postgres prints "2026-12-09 17:33:00.12+00"; Supabase's API returns ISO. */
function isoTimestamp(value: string) {
  return value.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");
}

export type Db = PGlite;
export type Tx = Transaction;

interface FnArg {
  name: string;
  type: string;
}
interface FnInfo {
  args: FnArg[];
  shape: "set" | "row" | "scalar" | "void";
}

export class DemoError extends Error {
  code: string;
  constructor(message: string, code = "") {
    super(message);
    this.code = code;
  }
}

/** A Postgres error in the shape Supabase's client returns. */
export function asApiError(error: unknown) {
  const e = error as { message?: string; code?: string; detail?: string; hint?: string };
  return { message: e?.message ?? "Something went wrong.", code: e?.code ?? "", details: e?.detail ?? null, hint: e?.hint ?? null };
}

export async function createDb(options: { fsBundle?: Blob } = {}): Promise<{ db: Db; fns: Map<string, FnInfo> }> {
  const db = await PGlite.create({
    fsBundle: options.fsBundle,
    parsers: {
      [types.NUMERIC]: (v: string) => Number(v),
      [types.INT8]: (v: string) => Number(v),
      [types.DATE]: (v: string) => v,
      [types.TIMESTAMP]: (v: string) => v,
      [types.TIMESTAMPTZ]: (v: string) => isoTimestamp(v),
    },
  });
  await db.exec("set timezone = 'UTC'");
  await db.exec(stubs);
  for (const name of Object.keys(migrationFiles).sort()) {
    await db.exec(migrationFiles[name]);
  }

  // What each public function takes and returns, to call it like PostgREST.
  const meta = await db.query<{
    proname: string;
    argnames: string[] | null;
    argmodes: string[] | null;
    argtypes: string[];
    retset: boolean;
    typtype: string;
    rettype: string;
  }>(`
    select p.proname, p.proargnames as argnames, p.proargmodes::text[] as argmodes,
           array(select format_type(t, null) from unnest(p.proargtypes) t) as argtypes,
           p.proretset as retset, rt.typtype::text as typtype, rt.typname as rettype
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type rt on rt.oid = p.prorettype
    where n.nspname = 'public'
  `);
  const fns = new Map<string, FnInfo>();
  for (const row of meta.rows) {
    const names = row.argnames ?? [];
    const modes = row.argmodes;
    const inNames = modes ? names.filter((_, i) => modes[i] === "i" || modes[i] === "b") : names.slice(0, row.argtypes.length);
    fns.set(row.proname, {
      args: inNames.map((name, i) => ({ name, type: row.argtypes[i] })),
      shape: row.retset ? "set" : row.rettype === "void" ? "void" : row.typtype === "c" ? "row" : "scalar",
    });
  }
  return { db, fns };
}

/** Runs `fn` in a transaction as a signed-in user, like a request through Supabase's API. */
export function asUser<T>(db: Db, userId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)", [
      userId ? "authenticated" : "anon",
      JSON.stringify(userId ? { sub: userId, role: "authenticated" } : { role: "anon" }),
    ]);
    return fn(tx);
  });
}

/** Calls a public function by named arguments and shapes the result like PostgREST. */
export async function callFunction(tx: Tx, fns: Map<string, FnInfo>, name: string, args: Record<string, unknown>) {
  const info = fns.get(name);
  if (!info) throw new DemoError(`Could not find the function public.${name}`, "PGRST202");
  const params: unknown[] = [];
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const arg = info.args.find((a) => a.name === key);
    if (!arg) throw new DemoError(`public.${name} has no argument ${key}`, "PGRST202");
    if (value === null) {
      parts.push(`${key} => null::${arg.type}`);
      continue;
    }
    if (arg.type === "jsonb" || arg.type === "json") {
      params.push(JSON.stringify(value));
      parts.push(`${key} => $${params.length}::${arg.type}`);
    } else if (arg.type.endsWith("[]")) {
      params.push(JSON.stringify(value));
      parts.push(
        `${key} => (select coalesce(array_agg(x order by n), '{}') from jsonb_array_elements_text($${params.length}::jsonb) with ordinality e(x, n))::${arg.type}`,
      );
    } else {
      params.push(String(value));
      parts.push(`${key} => $${params.length}::${arg.type}`);
    }
  }
  const call = `public.${name}(${parts.join(", ")})`;
  if (info.shape === "set" || info.shape === "row") {
    const result = await tx.query<Record<string, unknown>>(`select * from ${call}`, params);
    return info.shape === "set" ? result.rows : (result.rows[0] ?? null);
  }
  const result = await tx.query<{ v: unknown }>(`select ${call} as v`, params);
  return info.shape === "void" ? null : (result.rows[0]?.v ?? null);
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
export function ident(name: string) {
  if (!IDENT.test(name)) throw new DemoError(`Bad name: ${name}`);
  return `"${name}"`;
}
