/**
 * The screenshots from the broken home: the same run as playwright.config.ts,
 * set up from seed-broken/ (see broken-home.ts).
 */
import { defineConfig } from "@playwright/test";
import shared from "./playwright.config";

export default defineConfig({
  ...shared,
  testMatch: ["broken.spec.ts", "icons.spec.ts"],
  globalSetup: "./broken-home.ts",
});
