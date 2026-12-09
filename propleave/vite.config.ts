import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // The demo build (vite.demo.config.ts) sets this; here it is off, so the demo code drops out.
  define: { "import.meta.env.VITE_DEMO": JSON.stringify("") },
  server: { port: 5173, host: "127.0.0.1" },
  build: {
    rollupOptions: {
      output: {
        manualChunks: { supabase: ["@supabase/supabase-js"], react: ["react", "react-dom", "react-router"] },
      },
    },
  },
});
