import { defineConfig, normalizePath } from "vite";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { WorkspaceStore } from "./server/workspace.js";
import { createApi } from "./server/api.js";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const pdfjsPath = dirname(require.resolve("pdfjs-dist/package.json"));

function configureApi(server) {
  const store = new WorkspaceStore({ stateFile: resolve(".ordiff/workspace.json") });
  server.httpServer?.once("close", () => { void store.close(); });
  server.middlewares.use(createApi({ store }));
}

export default defineConfig({
  worker: {
    format: "es",
    // The no-Worker fallback imports the very same module as the worker.
    plugins: () => [{
      name: "worker-exports",
      options: (options) => ({ ...options, preserveEntrySignatures: "strict" }),
    }],
  },
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  preview: { host: "127.0.0.1", port: 5173, strictPort: true },
  plugins: [
    react(),
    tailwindcss(),
    viteStaticCopy({
      targets: ["cmaps", "standard_fonts", "wasm"].map((directory) => ({
        src: normalizePath(join(pdfjsPath, directory, "*")),
        dest: `pdfjs/${directory}`,
        rename: { stripBase: true },
      })),
    }),
    {
      name: "ordiff-local-api",
      configureServer: configureApi,
      configurePreviewServer: configureApi,
    },
  ],
});
