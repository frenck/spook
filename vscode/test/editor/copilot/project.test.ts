import assert from "node:assert/strict";
import test from "node:test";

import {
  type ParsedFile,
  project,
} from "../../../src/editor/configuration/project.ts";
import { projectSummary } from "../../../src/editor/copilot/project.ts";

async function fixture(
  files: Record<string, string>,
  parsed?: Map<string, ParsedFile>,
) {
  const reads: string[] = [];
  const data = await project(
    {
      async list(path) {
        const prefix = path ? path + "/" : "";
        const entries = new Map<string, boolean>();
        for (const name of Object.keys(files)) {
          if (!name.startsWith(prefix)) continue;
          const [leaf, child] = name.slice(prefix.length).split("/");
          entries.set(leaf, !!child);
        }
        return [...entries].map(([name, directory]) => ({ name, directory }));
      },
      async read(path) {
        reads.push(path);
        return files[path];
      },
    },
    parsed,
  );
  const before = [...reads];
  return (path: string) => {
    const result = projectSummary({ data, path });
    assert.deepEqual(reads, before);
    assert.doesNotMatch(
      JSON.stringify(result),
      /private|configuration\.yaml|notify\.|secret|script\./i,
    );
    return result;
  };
}

test("package ownership and mixed conventions stay separate from the active file", async () => {
  const summary = await fixture({
    "configuration.yaml":
      "homeassistant:\n  packages: !include_dir_named private\nautomation: !include_dir_merge_list automations",
    "private/private.yaml": `automation:
  - alias: "Private: heading"
    id: '00123'
    trigger: []
    action: []
    mode: restart
script:
  private_wrapper:
    fields: {}
    sequence:
      - action: notify.private
`,
    "automations/private.yaml": `- alias: Private - automation
  id: private_event
  triggers: []
  actions:
    - action: script.private_wrapper
- alias: Other
  triggers: []
  actions:
    - action: script.private_wrapper
`,
    "secrets.yaml": "private: secret",
  });
  const flows = summary("automations/private.yaml");
  assert.equal(flows.indexedFiles, 3);
  assert.equal(flows.files.package, 1);
  assert.equal(flows.activeFile.shape, "list");
  assert.match(flows.activeFile.placement!, /contributes a list/);
  assert.equal(flows.activeFile.conventions?.automationKeys.plural, 2);
  assert.equal(flows.activeFile.conventions?.automationKeys.singular, 0);
  assert.deepEqual(flows.conventions.automationKeys, {
    plural: 2,
    singular: 1,
    mixed: 0,
  });
  assert.deepEqual(flows.conventions.automationIds, {
    snakeCase: 1,
    numeric: 1,
    other: 0,
    absent: 1,
  });
  assert.deepEqual(flows.conventions.aliases, { colon: 1, dash: 1, other: 1 });
  assert.equal(flows.conventions.scriptFields, 1);
  assert.equal(flows.conventions.modes.restart, 1);
  assert.equal(flows.scriptReuse.withDirectNotifyAction, 1);
  assert.equal(flows.scriptReuse.activeFileExamples[0].callLine, 5);
  const pkg = summary("private/private.yaml");
  assert.equal(pkg.activeFile.role, "package");
  assert.match(pkg.activeFile.placement!, /filename/);
  assert.equal(pkg.scriptReuse.activeFileExamples[0].definitionLine, 8);
});

test("data, dynamic actions, recursion and repeated calls from one caller do not prove reuse", async () => {
  const summary = await fixture({
    "configuration.yaml": `script:
  private:
    sequence:
      - action: script.private
      - action: light.turn_on
        data:
          action: notify.private
      - action: "notify.{{ private }}"
  another:
    sequence:
      - action: script.private
      - action: script.private
`,
  });
  assert.equal(
    summary("configuration.yaml").scriptReuse.scriptsWithMultipleCallers,
    0,
  );
});

test("shared owners, malformed YAML and missing includes keep uncertainty visible", async () => {
  const summary = await fixture({
    "configuration.yaml":
      "automation: !include private.yaml\nautomation other: !include private.yaml\nscript: !include missing.yaml",
    "private.yaml": "[invalid",
  });
  const result = summary("private.yaml");
  assert.equal(result.activeFileParents, 2);
  assert.match(result.activeFile.placement!, /Multiple/);
  assert.equal(result.activeFile.conventions, undefined);
  assert.equal(result.limited, true);
  assert.equal(result.unresolvedIncludes, 1);
});

test("reclassify cached files when the parent switches include type", async () => {
  const parsed = new Map<string, ParsedFile>();
  const files = {
    "configuration.yaml": "script: !include_dir_named scripts",
    "scripts/private.yaml": "sequence: []",
  };
  const first = await fixture(files, parsed);
  assert.equal(first("scripts/private.yaml").activeFile.role, "script");
  parsed.delete("configuration.yaml");
  files["configuration.yaml"] = "automation: !include_dir_list scripts";
  const second = await fixture(files, parsed);
  const active = second("scripts/private.yaml").activeFile;
  assert.equal(active.role, "automation");
  assert.equal(active.conventions?.scripts, 0);
  assert.match(active.placement!, /one list item/);
});

test("script dictionaries and single script bodies differ even though both are mappings", async () => {
  const summary = await fixture({
    "configuration.yaml": `script: !include private.yaml
script separate: !include_dir_named more
homeassistant:
  packages:
    private:
      automation:
        - alias: private
          triggers: []
          action: []
          mode: !secret private
`,
    "private.yaml": "private:\n  sequence: []",
    "more/private_two.yaml": "sequence: []",
  });
  const dictionary = summary("private.yaml");
  assert.equal(dictionary.activeFile.scriptLayout, "keyed");
  assert.equal(dictionary.conventions.automationKeys.mixed, 1);
  assert.equal(dictionary.conventions.inlinePackages, 1);
  assert.equal(
    summary("more/private_two.yaml").activeFile.scriptLayout,
    "single",
  );
});

test("helper-only inline packages and a named script with a dynamic notification are counted conservatively", async () => {
  const helpers = await fixture({
    "configuration.yaml":
      "homeassistant:\n  packages:\n    private:\n      input_boolean:\n        private: {}",
  });
  assert.equal(helpers("configuration.yaml").conventions.inlinePackages, 1);
  const scripts = await fixture({
    "configuration.yaml": `script:
  private:
    sequence:
      - action: "notify.{{ private }}"
      - action: light.turn_on
        data:
          action: notify.private
  first:
    sequence: [{action: script.private}]
  second:
    sequence: [{action: script.private}]
`,
  });
  const result = scripts("configuration.yaml").scriptReuse;
  assert.equal(result.scriptsWithMultipleCallers, 1);
  assert.equal(result.withDirectNotifyAction, 0);
});
