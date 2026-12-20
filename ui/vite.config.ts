import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    fs: { allow: [".."] },
  },
  resolve: {
    alias: {
      "@tauri-apps/api": new URL("./node_modules/@tauri-apps/api", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "es2021",
    minify: "esbuild",
    sourcemap: false,
  },
});
