// Build-time guard for the slim __vitePreload override in astro.config.mjs.
// Vite emits __vite__mapDeps(...) whenever a dynamic import has JS/CSS preload
// dependencies; the slim helper cannot preselect/preload those deps, so fail the
// build instead of silently dropping CSS/dependency preloads.
export function assertNoPreloadDeps(bundle) {
  for (const [fileName, item] of Object.entries(bundle)) {
    if (!item || item.type !== "chunk") continue;
    if (typeof item.code === "string" && item.code.includes("__vite__mapDeps")) {
      throw new Error(
        `slim __vitePreload cannot handle dependency preloads in ${fileName} (__vite__mapDeps); restore Vite's full helper`,
      );
    }
  }
}

export function slimPreloadHelper() {
  return {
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
    // Must run after Vite's own generateBundle post plugin injects __vite__mapDeps
    // for dependency-bearing dynamic imports (enforce: "pre" still gives resolveId/load priority).
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        try {
          assertNoPreloadDeps(bundle);
        } catch (error) {
          this.error(error instanceof Error ? error.message : String(error));
        }
      },
    },
  };
}
