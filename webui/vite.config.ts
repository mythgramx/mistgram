import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const WEB_PORT = Number(process.env.WEB_PORT ?? 2000);
const API_TARGET = process.env.API_TARGET ?? "http://127.0.0.1:1000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: WEB_PORT,
    host: true,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      "/api": {
        target: API_TARGET,
        changeOrigin: true,
        ws: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyReq) => {
            proxyReq.setHeader("accept-encoding", "identity");
          });
        },
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
