import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// The panel's own Vite setup, so a test sees the pages and components the
// way the build does.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      name: "panel",
      environment: "happy-dom",
      // Records the Connections readers for the backend to match, only with
      // XRAY_RECORD set. Goes with the readers.
      setupFiles: ["tests/record-connections.ts"],
    },
  }),
);
