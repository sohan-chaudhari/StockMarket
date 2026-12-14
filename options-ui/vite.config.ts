import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// https://vite.dev/config/
// `npm run build` writes the static Options app into ../frontend/options/, which the main site
// serves as-is (no build step there). frontend/options.html embeds options/index.html in a frame.
// base "./" keeps every asset URL relative, so nothing points at the site's own /assets/ folder.
export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, "../frontend/options"),
    emptyOutDir: true,
  },
})
