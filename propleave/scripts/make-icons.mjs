// Draws the PNG app icons from public/favicon.svg with a headless browser.
// Needs Playwright (npx playwright install chromium). Run: npm run icons

import { readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const svg = readFileSync("public/favicon.svg", "utf8");
// Full-bleed square for "maskable" icons: Android crops them to a circle.
const square = svg.replace('rx="112"', 'rx="0"').replace('translate(256 262)', 'translate(256 262) scale(0.78)');
// Badge: a white propeller on transparent, for the Android status bar.
const badge = svg
  .replace(/<rect[^>]*\/>/, "")
  .replace(/fill="#fbbf24"/, 'fill="#ffffff"')
  .replace(/<circle r="16" fill="#0f2a5c"\/>/, "");

const targets = [
  { file: "public/icons/icon-192.png", size: 192, svg },
  { file: "public/icons/icon-512.png", size: 512, svg },
  { file: "public/icons/apple-touch-icon.png", size: 180, svg: square },
  { file: "public/icons/maskable-512.png", size: 512, svg: square },
  { file: "public/icons/badge-96.png", size: 96, svg: badge },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const t of targets) {
  await page.setViewportSize({ width: t.size, height: t.size });
  const html = `<html><body style="margin:0;background:transparent">${t.svg.replace(
    "<svg ",
    `<svg width="${t.size}" height="${t.size}" `,
  )}</body></html>`;
  await page.setContent(html);
  writeFileSync(t.file, await page.screenshot({ omitBackground: true }));
  console.log("wrote", t.file);
}
await browser.close();
