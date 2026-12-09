// PGlite's built-in files, unpacked from the module the demo build makes
// (vite.demo.config.ts), so the demo needs no .data file from its host.

/// <reference path="./virtual-pglite-fs.d.ts" />
import data from "virtual:pglite-fs";

export async function loadFsBundle(): Promise<Blob> {
  const packed = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).blob();
}
