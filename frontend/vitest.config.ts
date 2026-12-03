import { defineConfig } from "vitest/config";
import { spookIcons } from "./scripts/spook-icons.ts";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "shared",
          root: "shared",
        },
      },
      {
        // The `spook:` icons are put together when the bundle builds.
        plugins: [spookIcons()],
        test: {
          name: "dashboard",
          root: "dashboard",
          environment: "happy-dom",
        },
      },
      "panel/vitest.config.ts",
    ],
  },
});
