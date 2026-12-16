// Run a browser bake experiment in headless Chromium (default: WebGPU SwiftShader).
// Requires a page whose script eventually sets window.__result = { stats, log, preview?, error? }.
// Usage: [BROWSER_GPU=swiftshader|hw-webgl] [CHROME=/path/to/chrome] node scripts/experiments/light-bakers/run-browser-experiment.mjs \
//   <served-dir> <out-dir> [size] [samples] [extra-query...]
import { chromium } from "@playwright/test";
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, extname } from "node:path";

const [dir, outDir, size = "1024", samples = "4"] = process.argv.slice(2);
if (!dir || !outDir) throw new Error("usage: run-browser-experiment.mjs <served-dir> <out-dir> [size] [samples] [extra-query...]");
mkdirSync(outDir, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".bin": "application/octet-stream", ".json": "application/json" };
const server = http.createServer((req, res) => {
  const path = join(dir, new URL(req.url, "http://x").pathname);
  try {
    const body = readFileSync(path);
    res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const gpuMode = process.env.BROWSER_GPU ?? "swiftshader";
const args = gpuMode === "hw-webgl"
  ? ["--headless=new", "--no-sandbox", "--enable-unsafe-webgpu", "--enable-features=WebGPU",
     "--use-angle=vulkan", "--ignore-gpu-blocklist", "--disable-vulkan-surface", "--enable-gpu-rasterization"]
  : ["--headless=new", "--no-sandbox", "--enable-unsafe-webgpu", "--enable-features=Vulkan,WebGPU",
     "--use-vulkan=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? chromium.executablePath(),
  args
});
const page = await browser.newPage();
const logs = [];
const downloads = [];
page.on("download", async (d) => {
  const path = join(outDir, `download-${d.suggestedFilename()}`);
  try { await d.saveAs(path); downloads.push(path); } catch (e) { logs.push(`[download error] ${e}`); }
});
page.on("console", (m) => logs.push(`[console.${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.stack ?? e}`));
const extraArgs = process.argv.slice(6).filter(Boolean);
const extra = extraArgs.length ? `&${extraArgs.join("&")}` : "";
const start = Date.now();
await page.goto(`http://127.0.0.1:${port}/experiment.html?size=${size}&samples=${samples}${extra}`);
await page.waitForFunction(() => window.__result !== undefined, null, { timeout: 15 * 60 * 1000 });
const result = await page.evaluate(() => window.__result);
const wallMs = Date.now() - start;
await browser.close();
server.close();
writeFileSync(join(outDir, "browser-logs.txt"), logs.join("\n") + "\n");
await new Promise((r) => setTimeout(r, 1000));
writeFileSync(join(outDir, "browser-result.json"), JSON.stringify({ ...result, preview: undefined, wallMs, logs, downloads }, null, 1));
if (result.preview) {
  writeFileSync(join(outDir, "browser-preview.png"), Buffer.from(result.preview.split(",")[1], "base64"));
}
console.log(JSON.stringify({ ...result.stats, error: result.error, wallMs, downloads, logs: result.log }, null, 1));
