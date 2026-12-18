import { defineConfig } from "astro/config";
import { slimGltfPlugin } from "./scripts/slim-gltf.mjs";

// Vite 8.3.7+ expanded its generic __vitePreload helper (CSS, preload dedupe, nonce,
// vite:preloadError) to ~1.7 KB raw / ~700 B gz. This site's only dynamic imports are two
// self-contained lazy chunks with no dependency preloads, and no code listens for
// vite:preloadError, so keep the smaller equivalent helper. If a dynamic import gains
// preload dependencies, restore Vite's helper.
const preloadHelper = {
  name: "slim-preload-helper",
  enforce: "pre",
  resolveId(id) {
    if (id === "\0vite/preload-helper.js") return id;
  },
  load(id) {
    if (id === "\0vite/preload-helper.js") {
      return "export const __vitePreload = (baseModule) => Promise.resolve().then(baseModule);";
    }
  },
};

export default defineConfig({
  site: "https://alxnko.dev",
  output: "static",
  // every stylesheet inline (hashed into the CSP by scripts/postbuild-csp.ts): no
  // render-blocking CSS request before the first paint
  build: {
    inlineStylesheets: "always",
  },
  vite: {
    plugins: [slimGltfPlugin(), preloadHelper],
    build: {
      assetsInlineLimit: 0,
    },
  },
});
