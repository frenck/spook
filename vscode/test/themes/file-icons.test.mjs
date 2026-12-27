import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";

import manifest from "../../package.json" with { type: "json" };
import { buildFileIcons } from "../../themes/file-icons.mjs";

test("Home Assistant file icons resolve to bundled MDI drawings", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "spook-file-icons-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await buildFileIcons(directory);
  const entry = manifest.contributes.iconThemes.find(
    (theme) => theme.id === "spook-home-assistant",
  );
  const theme = JSON.parse(
    await readFile(join(directory, basename(entry.path)), "utf8"),
  );
  for (const [file, icon] of Object.entries({
    known_devices: "home-map-marker",
    ip_bans: "shield-home",
    input_boolean: "toggle-switch",
    input_number: "numeric",
    input_datetime: "calendar-clock",
    input_select: "format-list-bulleted",
    input_text: "text",
    input_button: "gesture-tap-button",
    zones: "map-marker-radius",
    "ui-lovelace": "view-dashboard",
    secrets: "key",
    configuration: "home-assistant",
    automations: "robot",
    scripts: "script-text",
    scenes: "palette",
    templates: "code-braces",
    dashboards: "view-dashboard",
    packages: "package-variant",
  })) {
    for (const extension of ["yaml", "yml"]) {
      assert.equal(theme.fileNames[file + "." + extension], icon);
      assert.equal(theme.fileExtensions[file + "/" + extension], icon);
    }
  }
  assert.equal(theme.fileExtensions["dashboard.yaml"], "view-dashboard");
  assert.equal(theme.fileExtensions.yaml, "file-code");
  for (const name of new Set([
    theme.file,
    theme.folder,
    ...Object.values(theme.fileNames),
    ...Object.values(theme.fileExtensions),
    ...Object.values(theme.folderNames),
    ...Object.values(theme.languageIds),
  ])) {
    const svg = await readFile(
      join(directory, theme.iconDefinitions[name].iconPath),
      "utf8",
    );
    if (name === "home-assistant") {
      const mask = await readFile(
        new URL("../../media/home-assistant.svg", import.meta.url),
        "utf8",
      );
      assert.ok(svg.includes('fill="#18BCF2"'));
      assert.ok(svg.includes('fill="#F2F4F9"'));
      assert.equal(
        mask.match(/ d="([^"]+)"/)[1],
        svg.match(/fill="#18BCF2" d="([^"]+)"/)[1],
      );
      continue;
    }
    assert.ok(svg.includes('id="mdi-' + name + '"'), name);
    assert.match(svg, /^<svg fill="#[0-9a-f]{6}"/);
  }
});
