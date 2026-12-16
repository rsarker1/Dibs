import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In Compose the API is reachable as http://api:3000; locally it's on localhost.
const apiUrl = process.env.API_URL ?? "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": apiUrl,
    },
  },
});
