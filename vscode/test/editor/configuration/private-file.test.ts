import assert from "node:assert/strict";
import { test } from "node:test";

import { isPrivateFile } from "../../../src/editor/configuration/private-file.ts";

test("secrets and the storage of Home Assistant are private, at any depth", () => {
  for (const path of [
    "/config/secrets.yaml",
    "/config/secrets.yml",
    "/config/SECRETS.YAML",
    "/config/esphome/secrets.yaml",
    "/config/.storage/auth",
    "secrets.yaml",
  ])
    assert.equal(isPrivateFile({ path }), true, path);
});

test("files that only look like them are not private", () => {
  for (const path of [
    "/config/automations.yaml",
    "/config/my_secrets.yaml",
    "/config/secrets.yaml.md",
    "/config/storage/auth.yaml",
  ])
    assert.equal(isPrivateFile({ path }), false, path);
});
