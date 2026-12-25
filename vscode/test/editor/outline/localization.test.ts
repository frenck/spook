import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import type { Remote } from "../../../src/connection/session.ts";
import { Draft } from "../../../src/editor/drafts/draft.ts";
import { outline } from "../../../src/editor/navigation/outline.ts";
import { templateOutline } from "../../../src/editor/navigation/template-outline.ts";
import { dashboardContent } from "../../../src/editor/outline/dashboard.ts";
import { recentRuns } from "../../../src/editor/outline/recent-runs.ts";
import { variableBindings } from "../../../src/editor/variables/variable-references.ts";
import { planVariableRename } from "../../../src/editor/variables/variable-rename.ts";
import { initializeTranslations } from "../../../src/i18n.ts";

const labels: Record<string, string> = {
  Actions: "Acties",
  Delay: "Vertraging",
  Switch: "Schakelaar",
  Switches: "Schakelaars",
  Header: "Koptekst",
  Sidebar: "Zijbalk",
  Section: "Sectie",
  View: "Weergave",
  Finished: "Voltooid",
  "Script field": "Scriptveld",
  Required: "Verplicht",
  Variable: "Variabele",
};

initializeTranslations("nl", {
  t: (key: string) => labels[key] ?? key,
} as Parameters<typeof initializeTranslations>[1]);

test("dashboard roles are localized without translating source titles or kinds", () => {
  const {
    structure: [view],
  } = dashboardContent(`views:
  - header:
      card:
        type: markdown
        title: Header
    sidebar:
      sections:
        - type: grid
`);
  assert.equal(view.name, "Weergave 1");
  assert.equal(view.children[0].name, "Koptekst › Header");
  assert.equal(view.children[1].name, "Zijbalk › Sectie 1");
  assert.equal(view.children[1].kind, "section");
});

test("translated run labels leave trace identity and icon selection intact", async () => {
  const draft = new Draft(
    "home",
    { kind: "automation", id: "automation.hall" },
    { key: "77", revision: "1", config: {}, ownership: "managed" },
  );
  const remote = {
    home: "home",
    address: "home",
    client: {
      result: { capabilities: [] },
      async request() {
        return [
          {
            domain: "automation",
            item_id: "77",
            run_id: "42",
            timestamp: { start: "2026-01-01T00:00:00Z" },
            script_execution: "finished",
          },
        ];
      },
    },
  } as unknown as Remote;
  const [row] = await recentRuns(remote, draft);
  assert.equal(row.label, "Voltooid");
  assert.equal(row.icon, "pass");
  assert.equal(row.match.run.outcome, "Finished");
});

test("script field rename protection survives localization and missing metadata", () => {
  const text = `fields:
  greeting:
    required: true
  other:
variables:
  local_name: hello
sequence: []`;
  const [field, , local] = variableBindings(text, "script");
  assert.equal(field.detail, "Scriptveld");
  assert.equal(field.fieldType, "Verplicht");
  assert.equal(local.detail, "Variabele");
  for (const name of ["greeting", "other"])
    assert.throws(
      () => planVariableRename(text, "script", text.indexOf(name), "renamed"),
      /Script fields are inputs/,
    );
});

test("flow and template labels keep user aliases and source identifiers intact", () => {
  const [actions] = outline(
    `action:
  - alias: Delay
    delay: 2
  - action: light.turn_on
`,
    "automation",
  );
  assert.equal(actions.name, "Acties");
  assert.equal(actions.children[0].name, "Delay");
  assert.equal(actions.children[0].detail, "Vertraging");
  assert.equal(actions.children[1].name, "light.turn_on");
  const [group] = templateOutline(
    parseDocument("switch: [{state: true}]").contents,
  );
  assert.equal(group.name, "Schakelaars");
  assert.equal(group.children[0].name, "Schakelaar 1");
});
