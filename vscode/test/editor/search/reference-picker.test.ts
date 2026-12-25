import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Location, QuickPickItem, QuickPickOptions } from "vscode";

import {
  searchFiles,
  type SearchResults,
} from "../../../src/editor/search/home-search.ts";
import { useDutch } from "../../dutch.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const window = {};
 export const QuickPickItemKind = {Separator:-1};
`);
const { window, QuickPickItemKind } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { pickReference } =
  await import("../../../src/editor/search/reference-picker.ts");
hooks.deregister();

const id = "light.hall";
const managed = searchFiles(
  {
    files: [
      {
        ref: { kind: "automation", id: "automation.arrival" },
        key: "arrival",
        text: `alias: Welcome
triggers:
  - trigger: state
    entity_id: light.hall # PRIVATE_PREVIEW
actions: []
`,
      },
    ],
    truncated: false,
  },
  [],
  id,
  "reference",
);
const linked = {
  hits: [
    {
      folder: "House",
      path: "scripts.yaml",
      role: "Action",
      location: { range: { start: { line: 26, character: 10 } } } as Location,
    },
  ],
  truncated: false,
};
const xray = {
  hits: [
    {
      kind: "dashboard" as const,
      id: "hall-main",
      name: "Hall",
      role: "Display",
      possible: false,
    },
    {
      kind: "entity" as const,
      id: "automation.evening",
      name: "Evening",
      role: "Condition",
      via: "area Kitchen",
      possible: false,
    },
    {
      kind: "entity" as const,
      id: "script.sleep",
      name: "Sleep",
      role: "Action",
      via: "device",
      possible: true,
    },
  ],
  truncated: false,
};

test("the reference picker groups consumers by evidence and searches roles and one-based lines without exposing previews", async () => {
  assert.match(managed.hits[0].match.preview, /PRIVATE_PREVIEW/);
  window.showQuickPick = (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    assert.match(options.title!, /Partial/);
    const groups = new Map<string, QuickPickItem>();
    let current = "";
    for (const item of items) {
      assert.doesNotMatch(
        [item.label, item.description, item.detail].join(" "),
        /PRIVATE_PREVIEW/,
      );
      if (item.kind === QuickPickItemKind.Separator) {
        current = item.label;
        assert.ok(!groups.has(current));
      } else groups.set(current, item);
    }
    assert.deepEqual([...groups.keys()].sort(), [
      "Indirect",
      "Linked YAML",
      "Managed YAML",
      "Possible",
      "X-ray",
    ]);
    function searchable(group: string) {
      const item = groups.get(group)!;
      return [
        item.label,
        options.matchOnDescription && item.description,
        options.matchOnDetail && item.detail,
      ].join(" ");
    }
    assert.match(searchable("Linked YAML"), /Line 27\b/);
    assert.match(searchable("Linked YAML"), /Action/);
    assert.match(searchable("Managed YAML"), /Line 4\b/);
    assert.match(searchable("Managed YAML"), /Trigger/);
    assert.match(searchable("X-ray"), /Display/);
    assert.match(searchable("Indirect"), /Condition/);
    assert.match(searchable("Indirect"), /Kitchen/);
    assert.match(searchable("Possible"), /Sleep/);
    return groups.get("Indirect");
  };
  const selected = await pickReference("Home", id, managed, linked, {
    ...xray,
    truncated: true,
  });
  assert.deepEqual(selected?.xray, xray.hits[1]);
});

test("omit empty groups and respect cancellation", async () => {
  window.showQuickPick = (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    assert.doesNotMatch(options.title!, /Partial/);
    assert.deepEqual(
      items
        .filter((item) => item.kind === QuickPickItemKind.Separator)
        .map((item) => item.label),
      ["Linked YAML"],
    );
    return undefined;
  };
  const empty = { hits: [], truncated: false };
  assert.equal(
    await pickReference("Home", id, empty, linked, empty),
    undefined,
  );
});

test("Dutch reference labels keep original paths, line numbers and selected hits", async (context) => {
  useDutch(context);
  window.showQuickPick = (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    assert.match(options.title!, /Deelresultaten · gekoppelde bestanden/);
    assert.deepEqual(
      items
        .filter((item) => item.kind === QuickPickItemKind.Separator)
        .map((item) => item.label),
      ["Gekoppelde YAML", "Beheerde YAML"],
    );
    const choice = items.find((item) => item.label === "scripts.yaml");
    assert.equal(choice?.description, "Actie · House · Regel 27");
    return choice;
  };
  const selected = await pickReference(
    "Home",
    id,
    managed,
    { ...linked, truncated: true },
    { hits: [], truncated: false },
  );
  assert.equal(selected?.linked, linked.hits[0]);
});

test("nothing found, nothing readable and an unanswered question read differently", async () => {
  const messages: string[] = [];
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showWarningMessage = (message: string, button: string) => {
    messages.push(message + " [" + button + "]");
    return button;
  };
  const none = { hits: [], truncated: false };
  const pick = (
    saved: SearchResults,
    impact: Parameters<typeof pickReference>[4],
  ) => pickReference("Home", id, saved, none, impact);

  assert.equal(await pick(none, none), undefined);
  assert.equal(
    await pick(none, {
      hits: [],
      truncated: true,
      unread: ["2 dashboards that did not load"],
    }),
    undefined,
  );
  const again = await pick(
    { hits: [], truncated: true, failed: true },
    { hits: [], truncated: true, failed: true },
  );
  assert.equal(again?.again, true);
  assert.deepEqual(messages, [
    "No references found for light.hall on Home.",
    "Nothing found for light.hall in what Spook could read. Not checked: 2 dashboards that did not load.",
    "Spook could not read everything that can use light.hall on Home. Not read: managed YAML, X-ray. [Try Again]",
  ]);
});

test("results next to a failed source offer to try again first", async () => {
  window.showQuickPick = (items: QuickPickItem[]) => items[0];
  const picked = await pickReference("Home", id, managed, linked, {
    hits: [],
    truncated: true,
    failed: true,
  });
  assert.equal(picked?.again, true);
  assert.match(picked.description!, /Not read: X-ray/);
});

test("a full source gives its number and a source with gaps gives its name", async () => {
  let title = "";
  window.showQuickPick = (_: unknown, options: QuickPickOptions) => {
    title = options.title!;
  };
  const full = { ...linked, truncated: true, limited: true };
  await pickReference("Home", id, managed, full, xray);
  assert.match(title, /First 1 from linked files/);
  assert.doesNotMatch(title, /Partial/);

  const gaps = { ...xray, truncated: true };
  await pickReference("Home", id, managed, full, gaps);
  assert.match(title, /First 1 from linked files · Partial results · X-ray/);
});
