import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      treeshake: {
        // OpenUI's opt-in telemetry embeds a CDN endpoint even when disabled.
        // Discard the unused reporting calls from the offline client.
        manualPureFunctions: [
          "prepareParserParseTelemetry",
          "captureParserParseResult",
          "captureParserParseException",
          "recordSystemPromptGeneration",
        ],
      },
    },
  },
  server: {
    proxy: { "/api": "http://localhost:8000" },
  },
  test: { environment: "jsdom" },
});
