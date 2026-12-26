import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function catalog(name: string, suffix = ""): Record<string, string> {
  const url = new URL(`../${name}${suffix}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8"));
}

const manifest = catalog("package.nls");
const runtime = catalog("l10n/bundle.l10n");

for (const language of ["de", "es", "fr", "it", "ja", "nl", "pt-br", "zh-cn"]) {
  const commands = catalog("package.nls", "." + language);
  const messages = catalog("l10n/bundle.l10n", "." + language);

  test(`template and dashboard commands use the same labels in menus and editors in ${language}`, () => {
    // The palette adds an ellipsis where a picker opens. The shorter label
    // also appears inside that picker, where the ellipsis would be misleading.
    for (const command of [
      "navigateDashboard",
      "focusDashboardCard",
      "decodeTemplate",
      "renderTemplate",
      "watchTemplate",
      "openScratchpad",
      "tryInScratchpad",
      "renameWatchTemplate",
      "pauseWatchTemplate",
      "resumeWatchTemplate",
    ]) {
      const key = "command.spook." + command;
      const label = manifest[key].replace(/…$/, "");
      assert.equal(messages[label], commands[key].replace(/…$/, ""), command);
    }
  });

  test(`earlier and later trace results remain distinguishable in ${language}`, () => {
    const earlier =
      messages["No earlier failed steps or unmet conditions in this run."];
    const later =
      messages["No later failed steps or unmet conditions in this run."];
    assert.ok(earlier && later);
    assert.notEqual(earlier, later);
  });

  test(`runtime messages preserve YAML spelling in ${language}`, () => {
    for (const key of Object.keys(runtime)) {
      if (/\bYAML\b/.test(key)) assert.ok(messages[key].includes("YAML"), key);
    }
  });
}
