import assert from "node:assert/strict";
import test from "node:test";

import {
  managedEdits,
  managedFile,
} from "../../../../src/editor/configuration/source/managed-edits.ts";
import {
  type DocumentKind,
  Draft,
} from "../../../../src/editor/drafts/draft.ts";

const home = "https://home.example/";

function existing(kind: DocumentKind, id: string, address = home) {
  return new Draft(
    address,
    { kind, id },
    {
      key: "private-key",
      ownership: "managed",
      revision: "a",
      config: { alias: "Private YAML alias" },
    },
  );
}

test("automations, scripts and scenes have a managed YAML file", () => {
  assert.equal(managedFile("automation"), "automations.yaml");
  assert.equal(managedFile("script"), "scripts.yaml");
  assert.equal(managedFile("scene"), "scenes.yaml");
  assert.equal(managedFile("dashboard"), undefined);
});

test("dirty buffers and locally saved edits share one label per entity on the same home", () => {
  const hall = existing("automation", "automation.hall");
  const lights = existing("automation", "automation.lights");
  lights.text = "alias: Local change\n";
  const drafts = [
    { draft: hall, dirty: true },
    { draft: lights, dirty: false },
    { draft: existing("automation", "automation.hall"), dirty: true },
    { draft: existing("automation", "automation.clean"), dirty: false },
    {
      draft: existing(
        "automation",
        "automation.away",
        "https://other.example/",
      ),
      dirty: true,
    },
    { draft: existing("script", "script.hall"), dirty: true },
    { draft: existing("dashboard", "hall"), dirty: true },
    {
      draft: new Draft(
        home,
        { kind: "automation", id: "New automation" },
        {
          key: "new:private",
          snapshot: { text: "alias: New\n", revision: "" },
        },
      ),
      dirty: true,
    },
  ];
  assert.deepEqual(managedEdits(home, "automation", drafts), [
    "automation.hall",
    "automation.lights",
  ]);
  assert.deepEqual(managedEdits(home, "script", drafts), ["script.hall"]);
});

test("labels use sanitized references without exposing YAML or storage keys", () => {
  const drafts = ["script.\nhall", "script.hall", "private-key", "\u200b"].map(
    (id) => ({ draft: existing("script", id), dirty: true }),
  );
  assert.deepEqual(managedEdits(home, "script", drafts), [
    "script.hall",
    "Managed script",
  ]);
});
