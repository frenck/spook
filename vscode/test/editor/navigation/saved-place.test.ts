import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {};
  export class Range { constructor(start, end) { Object.assign(this, { start, end }); } }
  export class TabInputText { constructor(uri) { this.uri = uri; } }
`);
const { window, TabInputText } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { placeIn, showSaved } =
  await import("../../../src/editor/navigation/saved-place.ts");
hooks.deregister();

const yaml = `alias: Hallway
triggers:
  - trigger: state
    entity_id:
      - light.hallway
      - light.hall
actions:
  - action: scene.apply
    data:
      entities:
        light.hall: "on"
  - variables:
      lit: "{{ is_state('light.hallway', 'on') or is_state('light.hall', 'on') }}"
`;

function selected(text: string, path: (string | number)[], written: string) {
  const span = placeIn(text, { path, text: written });
  return (
    span && [text.slice(0, span.start).split("\n").length, slice(text, span)]
  );
}
const slice = (text: string, span: { start: number; end: number }) =>
  text.slice(span.start, span.end);

test("finds what Home Assistant found, down to the word", () => {
  assert.deepEqual(
    selected(yaml, ["triggers", 0, "entity_id", 1], "light.hall"),
    [6, "light.hall"],
  );
  // A key of a mapping.
  assert.deepEqual(
    selected(
      yaml,
      ["actions", 0, "data", "entities", "light.hall"],
      "light.hall",
    ),
    [11, "light.hall"],
  );
});

test("does not take light.hall for a part of light.hallway", () => {
  const place = {
    path: ["actions", 1, "variables", "lit"],
    text: "light.hall",
  };
  const span = placeIn(yaml, place)!;
  assert.equal(slice(yaml, span), "light.hall");
  assert.equal(yaml.charAt(span.end), "'");

  const longer = yaml.replaceAll("light.hall'", "light.hallway'");
  assert.equal(placeIn(longer, place), undefined);
});

test("claims nothing about a draft that has something else there", () => {
  const place = {
    path: ["triggers", 0, "entity_id", 1],
    text: "light.hall",
  };
  for (const text of [
    yaml.replace("      - light.hall\n", "      - light.attic\n"),
    yaml.replace("      - light.hall\n", ""),
    yaml.replace("triggers:", "trigger:"),
    yaml.replace("alias: Hallway", 'alias: "Hallway'),
    "",
  ])
    assert.equal(placeIn(text, place), undefined);
});

type Shown = { viewColumn?: number; selection?: unknown; preview?: boolean };

function editor(groups: string[][], active: number) {
  const shown: Shown[] = [];
  const all = groups.map((uris, index) => ({
    viewColumn: index + 1,
    tabs: uris.map((uri) => ({ input: new TabInputText(uri) })),
  }));
  window.tabGroups = { all, activeTabGroup: all[active] };
  window.showTextDocument = async (_doc: unknown, options: Shown) => {
    shown.push(options);
  };
  const doc = {
    uri: "spook:hall",
    getText: () => yaml,
    positionAt: (offset: number) => offset,
  } as unknown as Parameters<typeof showSaved>[0];
  return { doc, shown };
}

test("goes to the tab that is there, instead of opening another", async () => {
  for (const [groups, active, column] of [
    [[["other"], ["spook:hall"]], 0, 2],
    [[["spook:hall"], ["spook:hall"]], 1, 2],
    // Not open yet: next to whatever is in front.
    [[["other"], ["other"]], 1, undefined],
  ] as const) {
    const { doc, shown } = editor(
      groups.map((uris) => [...uris]),
      active,
    );
    await showSaved(doc);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].viewColumn, column);
  }
});

test("moves the cursor only to a place that is known", async () => {
  const place = {
    path: ["triggers", 0, "entity_id", 1],
    text: "light.hall",
  };
  const { doc, shown } = editor([["spook:hall"]], 0);

  await showSaved(doc, place);
  await showSaved(doc);
  await showSaved(doc, { ...place, text: "light.attic" });

  const start = yaml.indexOf("light.hall\n");
  assert.deepEqual(
    { ...(shown[0].selection as object) },
    { start, end: start + "light.hall".length },
  );
  assert.ok(!("selection" in shown[1]));
  assert.ok(!("selection" in shown[2]));
});
