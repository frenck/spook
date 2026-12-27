import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationProjects } from "../../../../src/editor/configuration/workspace.ts";
import { fakeMemento } from "../../../storage.ts";
import {
  openEditor,
  type Options,
  said,
  settings,
} from "../../yaml/typing-editor.ts";
import { madeId } from "./made-id.ts";

const { givesIds } =
  await import("../../../../src/editor/configuration/ids/typing.ts");
const { registerAfterEnter } =
  await import("../../../../src/editor/yaml/typing/after-enter.ts");
const { ownChanges } =
  await import("../../../../src/editor/yaml/typing/own-changes.ts");

// Enter was pressed at ⌖.
function open(source: string, area?: string, options: Options = {}) {
  const at = source.indexOf("⌖");
  const enter = "\n  ";
  const projects = {
    get: async () => ({
      current: () => true,
      path: "a.yaml",
      data: {
        area: () => area,
        domain: () => area,
        // One that has an ID for what is made from it.
        readBlueprint: async () =>
          "blueprint: {name: a, domain: automation}\nid: !input my_id",
      },
    }),
  } as unknown as ConfigurationProjects;
  const editor = openEditor(
    source.replace("⌖", enter),
    () => {
      const own = ownChanges(fakeMemento());
      registerAfterEnter(own, [givesIds(projects, own)]);
    },
    options,
  );
  return {
    ...editor,
    enter: () => editor.typed(enter, at),
    // Any ID looks the same here.
    result: () => editor.text().replace(madeId, "NEW"),
  };
}

async function afterEnter(...args: Parameters<typeof open>) {
  const editor = open(...args);
  await editor.enter();
  return editor.result();
}

test("a new automation gets its ID after the first line", async () => {
  assert.equal(
    await afterEnter("- alias: Hall⌖", "automation"),
    "- id: NEW\n  alias: Hall\n  ",
  );
  assert.equal(said.length, 1);
  assert.equal(
    await afterEnter(
      "automation:\n  - id: a\n    alias: A\n  - triggers:⌖\n  - id: c",
      "root",
    ),
    "automation:\n  - id: a\n    alias: A\n  - id: NEW\n    triggers:\n  \n  - id: c",
  );
});

test("one undo takes the ID away, and then it stays away", async () => {
  const editor = open("- alias: Hall⌖", "automation");
  await editor.enter();
  await editor.undo();
  assert.equal(editor.result(), "- alias: Hall\n  ");
  await editor.typed("\n  ", "- alias: Hall".length, true);
  assert.equal(editor.result(), "- alias: Hall\n  \n  ");
});

test("it also works right after Auto Save", async () => {
  const editor = open("- alias: Hall⌖", "automation", { saved: true });
  const entered = editor.enter();
  // VS Code tells about the unsaved change a little later.
  setTimeout(() => {
    editor.document.isDirty = true;
  }, 5);
  await entered;
  assert.equal(editor.result(), "- id: NEW\n  alias: Hall\n  ");
});

test("an undo while Spook waits is the end of it", async () => {
  const editor = open("- alias: Hall⌖", "automation", { saved: true });
  const entered = editor.enter();
  await editor.undo();
  editor.document.isDirty = true;
  await entered;
  assert.equal(editor.result(), "- alias: Hall");
});

test("everything else stays as it is", async () => {
  for (const [source, area] of [
    ["- id: hall⌖", "automation"],
    ["- alias: Hall⌖\n  mode: single", "automation"],
    ["- id: a\n  triggers:\n    - trigger: sun⌖", "automation"],
    ["- name: Movie⌖", "scene"],
    ["- sensor:⌖", "template"],
    ["- alias: Hall⌖", undefined],
    // The blueprint can bring its own.
    ["- use_blueprint: {path: a.yaml}⌖", "automation"],
    ["- use_blueprint:⌖", "automation"],
  ] as const)
    assert.equal(
      await afterEnter(source, area),
      source.replace("⌖", "\n  "),
      source,
    );
});

test("the setting for new lines turns it off", async () => {
  settings.set("spook.typing.newLines", false);
  try {
    assert.equal(
      await afterEnter("- alias: Hall⌖", "automation"),
      "- alias: Hall\n  ",
    );
  } finally {
    settings.clear();
  }
});
