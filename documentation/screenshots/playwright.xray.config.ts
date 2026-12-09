/**
 * The X-ray screenshots, from the X-ray home: the same run as
 * playwright.config.ts, set up from seed-xray/ (see xray-home.ts).
 */
import { defineConfig } from "@playwright/test";
import shared from "./playwright.config";

export default defineConfig({
  ...shared,
  testMatch: "xray.spec.ts",
  globalSetup: "./xray-setup.ts",
});
