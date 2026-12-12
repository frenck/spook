/**
 * The screenshots from the everyday home: the same run as
 * playwright.config.ts, set up from seed-everyday/ (see everyday-home.ts).
 */
import { defineConfig } from "@playwright/test";
import shared from "./playwright.config";

export default defineConfig({
  ...shared,
  testMatch: "everyday.spec.ts",
  globalSetup: "./everyday-home.ts",
});
