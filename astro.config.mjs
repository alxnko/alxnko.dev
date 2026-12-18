import { defineConfig } from "astro/config";
import { slimGltfPlugin } from "./scripts/slim-gltf.mjs";
import { slimPreloadHelper } from "./scripts/preload-guard.mjs";

// Vite 8.3.7+ expanded its generic __vitePreload helper (CSS, preload dedupe, nonce,
// vite:preloadError) to ~1.7 KB raw / ~700 B gz. This site's only dynamic imports are two
// self-contained lazy chunks with no dependency preloads, and no code listens for
// vite:preloadError, so keep the smaller equivalent helper. The build guard in
// scripts/preload-guard.mjs fails the build if any emitted chunk ever needs
// __vite__mapDeps; restore Vite's helper before adding dependency-bearing dynamic imports.
const preloadHelper = slimPreloadHelper();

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
