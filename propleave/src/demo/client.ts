// Stands in for src/lib/supabase.ts in the demo build (see vite.demo.config.ts):
// the same calls the app makes to Supabase, answered by the in-browser database.

import { FunctionsHttpError } from "@supabase/supabase-js";
import { adminUsers } from "./adminUsers";
import { asApiError, asUser, callFunction, createDb, DemoError, ident, type Db } from "./db";
import { seed, type DemoAccount } from "./seed";

export const configured = true;

interface DemoSession {
  access_token: string;
  token_type: "bearer";
  user: { id: string; email: string };
}

type AuthEvent = "SIGNED_IN" | "SIGNED_OUT" | "USER_UPDATED";
type AuthListener = (event: AuthEvent, session: DemoSession | null) => void;

interface State {
  db: Db;
  fns: Awaited<ReturnType<typeof createDb>>["fns"];
  files: Map<string, Blob>;
  accounts: DemoAccount[];
}

let state: State | null = null;
let session: DemoSession | null = null;
const authListeners = new Set<AuthListener>();

/** Resolves once the database is built and filled with the demo people. */
export const demoReady: Promise<void> = (async () => {
  // The demo build packs PGlite's files into the page's scripts; tests load them from disk.
  const fsBundle = import.meta.env.VITE_DEMO ? await (await import("./fsBundle")).loadFsBundle() : undefined;
  const { db, fns } = await createDb({ fsBundle });
  const files = new Map<string, Blob>();
  const accounts = await seed(db, fns, files);
  state = { db, fns, files, accounts };
})();

async function ready(): Promise<State> {
  await demoReady;
  return state!;
}

export function demoAccounts(): DemoAccount[] {
  return state?.accounts ?? [];
}

function emitAuth(event: AuthEvent) {
  for (const listener of authListeners) listener(event, session);
}

// --- Live updates ---------------------------------------------------------------

type ChangeHandler = (payload: { new: Record<string, unknown> }) => void;
interface FakeChannel {
  handlers: { table: string; event: string; userId: string | null; cb: ChangeHandler }[];
  on: (type: string, filter: { event: string; table: string; filter?: string }, cb: ChangeHandler) => FakeChannel;
  subscribe: () => FakeChannel;
}
const channels = new Set<FakeChannel>();

function emitChange(table: string, event: "INSERT" | "UPDATE", row: Record<string, unknown>) {
  for (const channel of channels) {
    for (const h of channel.handlers) {
      if (h.table !== table || (h.event !== "*" && h.event !== event)) continue;
      if (h.userId && row.user_id !== h.userId) continue;
      h.cb({ new: row });
    }
  }
}

const CHANGES_REQUESTS = new Set([
  "request_leave",
  "record_sick_leave",
  "add_attachments",
  "decide_leave",
  "cancel_leave",
  "adjust_balance",
]);

// --- Tables -------------------------------------------------------------------------

interface Query {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  columns: string;
  count: boolean;
  head: boolean;
  values?: Record<string, unknown>;
  filters: { column: string; op: "eq" | "is"; value: unknown }[];
  order: { column: string; ascending: boolean }[];
  limit?: number;
  single?: "single" | "maybe";
}

async function runQuery(q: Query) {
  const { db } = await ready();
  const userId = session?.user.id ?? null;
  try {
    return await asUser(db, userId, async (tx) => {
      const params: unknown[] = [];
      const add = (value: unknown) => {
        params.push(toParam(value));
        return `$${params.length}`;
      };
      const where = () =>
        q.filters.length
          ? " where " +
            q.filters
              .map((f) =>
                f.op === "is"
                  ? `${ident(f.column)} is ${f.value === null ? "null" : f.value ? "true" : "false"}`
                  : `${ident(f.column)} = ${add(f.value)}`,
              )
              .join(" and ")
          : "";
      const table = `public.${ident(q.table)}`;
      let sql: string;
      if (q.op === "select") {
        const cols = q.columns.trim() === "*" ? "*" : q.columns.split(",").map((c) => ident(c.trim())).join(", ");
        if (q.head) sql = `select count(*) as count from ${table}${where()}`;
        else {
          sql = `select ${cols} from ${table}${where()}`;
          if (q.order.length) sql += " order by " + q.order.map((o) => `${ident(o.column)} ${o.ascending ? "asc" : "desc"}`).join(", ");
          if (q.limit) sql += ` limit ${Math.floor(q.limit)}`;
        }
      } else if (q.op === "insert") {
        const keys = Object.keys(q.values!);
        const placeholders = keys.map((k) => add(q.values![k]));
        sql = `insert into ${table} (${keys.map(ident).join(", ")}) values (${placeholders.join(", ")}) returning *`;
      } else if (q.op === "update") {
        const sets = Object.entries(q.values!).map(([k, v]) => `${ident(k)} = ${add(v)}`);
        sql = `update ${table} set ${sets.join(", ")}${where()} returning *`;
      } else {
        sql = `delete from ${table}${where()} returning *`;
      }
      const result = await tx.query<Record<string, unknown>>(sql, params);
      if (q.op === "select" && q.head) {
        return { data: null, error: null, count: Number(result.rows[0]?.count ?? 0) };
      }
      let data: unknown = result.rows;
      if (q.single) {
        if (result.rows.length > 1 || (q.single === "single" && result.rows.length === 0)) {
          return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned", code: "PGRST116" } };
        }
        data = result.rows[0] ?? null;
      }
      return { data, error: null, count: q.count ? result.rows.length : null };
    });
  } catch (error) {
    return { data: null, error: asApiError(error), count: null };
  }
}

function toParam(value: unknown) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return `{${value.join(",")}}`;
  if (typeof value === "object") return JSON.stringify(value);
  return typeof value === "boolean" ? String(value) : value;
}

function from(table: string) {
  const q: Query = { table, op: "select", columns: "*", count: false, head: false, filters: [], order: [] };
  const builder = {
    select(columns = "*", options?: { count?: string; head?: boolean }) {
      if (q.op === "select") q.columns = columns;
      q.count = Boolean(options?.count);
      q.head = Boolean(options?.head);
      return builder;
    },
    insert(values: Record<string, unknown>) {
      q.op = "insert";
      q.values = values;
      return builder;
    },
    update(values: Record<string, unknown>) {
      q.op = "update";
      q.values = values;
      return builder;
    },
    delete() {
      q.op = "delete";
      return builder;
    },
    eq(column: string, value: unknown) {
      q.filters.push({ column, op: "eq", value });
      return builder;
    },
    is(column: string, value: unknown) {
      q.filters.push({ column, op: "is", value });
      return builder;
    },
    order(column: string, options?: { ascending?: boolean }) {
      q.order.push({ column, ascending: options?.ascending ?? true });
      return builder;
    },
    limit(n: number) {
      q.limit = n;
      return builder;
    },
    single() {
      q.single = "single";
      return builder;
    },
    maybeSingle() {
      q.single = "maybe";
      return builder;
    },
    then<A, B>(resolve: (value: Awaited<ReturnType<typeof runQuery>>) => A, reject?: (reason: unknown) => B) {
      return runQuery(q).then(resolve, reject);
    },
  };
  return builder;
}

// --- The client ---------------------------------------------------------------------

async function signInWithPassword({ email, password }: { email: string; password: string }) {
  const { db } = await ready();
  const result = await db.query<{ id: string; email: string; password: string; banned_until: string | null }>(
    "select id, email, password, banned_until from auth.users where email = lower($1)",
    [email.trim()],
  );
  const user = result.rows[0];
  if (!user || user.password !== password) {
    return { data: { session: null, user: null }, error: { message: "Invalid login credentials" } };
  }
  if (user.banned_until && new Date(user.banned_until) > new Date()) {
    return { data: { session: null, user: null }, error: { message: "User is banned" } };
  }
  session = { access_token: "demo", token_type: "bearer", user: { id: user.id, email: user.email } };
  emitAuth("SIGNED_IN");
  return { data: { session, user: session.user }, error: null };
}

/** Signs in as one of the demo people (the demo's "switch person"). */
export async function demoSignInAs(email: string) {
  const account = demoAccounts().find((a) => a.email === email);
  const { db } = await ready();
  const pw = await db.query<{ password: string }>("select password from auth.users where email = $1", [email]);
  return signInWithPassword({ email, password: pw.rows[0]?.password ?? account?.password ?? "" });
}

export const supabase = {
  /** Demo-only helpers, reached through src/lib/supabase in the demo build. */
  demo: {
    accounts: demoAccounts,
    signInAs: demoSignInAs,
  },

  auth: {
    async getSession() {
      await ready();
      return { data: { session }, error: null };
    },
    onAuthStateChange(listener: AuthListener) {
      authListeners.add(listener);
      return { data: { subscription: { unsubscribe: () => authListeners.delete(listener) } } };
    },
    signInWithPassword,
    async signOut() {
      session = null;
      emitAuth("SIGNED_OUT");
      return { error: null };
    },
    async updateUser({ password }: { password?: string }) {
      const { db } = await ready();
      if (!session) return { data: { user: null }, error: { message: "Not signed in" } };
      if (password !== undefined) {
        if (password.length < 8) return { data: { user: null }, error: { message: "Password should be at least 8 characters." } };
        await db.query("update auth.users set password = $1 where id = $2", [password, session.user.id]);
      }
      emitAuth("USER_UPDATED");
      return { data: { user: session.user }, error: null };
    },
  },

  async rpc(name: string, args: Record<string, unknown> = {}) {
    const { db, fns } = await ready();
    try {
      const data = await asUser(db, session?.user.id ?? null, (tx) => callFunction(tx, fns, name, args));
      if (CHANGES_REQUESTS.has(name)) emitChange("leave_requests", "UPDATE", {});
      return { data, error: null };
    } catch (error) {
      return { data: null, error: asApiError(error) };
    }
  },

  from,

  storage: {
    from(bucket: string) {
      return {
        async upload(path: string, file: Blob, options?: { contentType?: string }) {
          const { db, files } = await ready();
          try {
            const limits = await db.query<{ file_size_limit: number | null; allowed_mime_types: string[] | null }>(
              "select file_size_limit, allowed_mime_types from storage.buckets where id = $1",
              [bucket],
            );
            const limit = limits.rows[0];
            if (!limit) throw new DemoError("Bucket not found");
            const type = options?.contentType ?? file.type;
            if (limit.allowed_mime_types && !limit.allowed_mime_types.includes(type)) throw new DemoError(`mime type ${type} is not supported`);
            if (limit.file_size_limit && file.size > limit.file_size_limit) throw new DemoError("The object exceeded the maximum allowed size");
            await asUser(db, session?.user.id ?? null, (tx) =>
              tx.query(
                "insert into storage.objects (bucket_id, name, owner, metadata) values ($1, $2, auth.uid(), $3::jsonb)",
                [bucket, path, JSON.stringify({ mimetype: type, size: file.size })],
              ),
            );
            files.set(`${bucket}/${path}`, file);
            return { data: { path }, error: null };
          } catch (error) {
            return { data: null, error: asApiError(error) };
          }
        },
        async createSignedUrl(path: string) {
          const { db, files } = await ready();
          const visible = await asUser(db, session?.user.id ?? null, (tx) =>
            tx.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [bucket, path]),
          ).catch(() => ({ rows: [] }));
          const blob = files.get(`${bucket}/${path}`);
          if (!visible.rows.length || !blob) return { data: null, error: { message: "Object not found" } };
          return { data: { signedUrl: URL.createObjectURL(blob) }, error: null };
        },
      };
    },
  },

  functions: {
    async invoke(name: string, { body }: { body: Record<string, unknown> }) {
      const { db } = await ready();
      if (name !== "admin-users") return { data: null, error: new Error(`No function ${name} in the demo.`) };
      const { status, json } = await adminUsers(db, session?.user.id ?? null, body);
      if (status >= 400) {
        return { data: null, error: new FunctionsHttpError(new Response(JSON.stringify(json), { status })) };
      }
      return { data: json, error: null };
    },
  },

  channel(_name: string) {
    const channel: FakeChannel = {
      handlers: [],
      on(_type, filter, cb) {
        const userMatch = filter.filter?.match(/^user_id=eq\.(.+)$/);
        channel.handlers.push({ table: filter.table, event: filter.event, userId: userMatch?.[1] ?? null, cb });
        return channel;
      },
      subscribe() {
        channels.add(channel);
        return channel;
      },
    };
    return channel;
  },

  async removeChannel(channel: FakeChannel) {
    channels.delete(channel);
    return "ok";
  },
};
