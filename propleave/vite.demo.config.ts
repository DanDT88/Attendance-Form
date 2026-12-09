// Builds the self-contained demo: the app with Supabase replaced by an
// in-browser Postgres (PGlite) running the real migrations, made-up people and
// no outside connections. Output in dist-demo/, servable from any folder.
//   npm run build:demo
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

const realClient = resolve(__dirname, "src/lib/supabase.ts");
const demoClient = resolve(__dirname, "src/demo/client.ts");

/** Every import of src/lib/supabase.ts gets the demo client instead. */
function demoSupabase(): Plugin {
  return {
    name: "prop-leave-demo-supabase",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/supabase$/.test(source)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved?.id === realClient ? demoClient : null;
    },
  };
}

/**
 * PGlite's built-in files (pglite.data) as a gzipped, base64 JS module, for
 * hosts that will not serve .data files; the raw .data asset is left out.
 */
function pgliteFsModule(): Plugin {
  const id = "virtual:pglite-fs";
  return {
    name: "prop-leave-demo-pglite-fs",
    resolveId: (source) => (source === id ? "\0" + id : null),
    load(loadId) {
      if (loadId !== "\0" + id) return null;
      const data = readFileSync(resolve(__dirname, "node_modules/@electric-sql/pglite/dist/pglite.data"));
      return `export default ${JSON.stringify(gzipSync(data, { level: 9 }).toString("base64"))};`;
    },
    generateBundle(_options, bundle) {
      for (const name of Object.keys(bundle)) if (name.endsWith(".data")) delete bundle[name];
    },
  };
}

/** The demo page's head: its own title and description, no install/manifest tags. */
function demoHead(): Plugin {
  return {
    name: "prop-leave-demo-head",
    transformIndexHtml(html) {
      return html
        .replace("width=device-width, initial-scale=1, viewport-fit=cover", "width=device-width, initial-scale=1")
        .replace(/\s*<meta name="apple-mobile-web-app-[^>]*>/g, "")
        .replace(/\s*<meta name="mobile-web-app-capable"[^>]*>/g, "")
        .replace(/\s*<link rel="(manifest|apple-touch-icon)"[^>]*>/g, "")
        .replace(
          "<title>Prop Leave</title>",
          `<title>Prop Leave demo</title>
    <meta name="claude:search" content="A working demo of a staff leave app for phones. Pick a made-up employee, director or administrator, request annual or family responsibility leave in full or half days, record sick leave with a note, and approve or reject requests. Looks like a mobile app with balance cards, lists and a bottom tab bar; also called a leave tracker or time-off request system." />`,
        );
    },
  };
}

export default defineConfig({
  plugins: [demoSupabase(), pgliteFsModule(), demoHead(), react()],
  base: "./",
  // Nothing from .env files goes into the demo.
  envPrefix: "PROP_LEAVE_DEMO_ONLY_",
  define: { "import.meta.env.VITE_DEMO": JSON.stringify("1") },
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  server: { port: 5174, host: "127.0.0.1" },
  build: { outDir: "dist-demo", emptyOutDir: true, target: "es2022" },
});
