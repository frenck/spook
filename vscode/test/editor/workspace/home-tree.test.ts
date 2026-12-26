import assert from "node:assert/strict";
import test from "node:test";

import type {
  ExplorerFile,
  ExplorerFolder,
} from "../../../src/editor/workspace/explorer-model.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";

fakeVscode({ commands: { executeCommand: async () => {} } });
const { HomeTree } = await import("../../../src/editor/workspace/home-tree.ts");

const remote = fakeRemote();
const nameOf = (index: number) => "automation.test_" + index;

// A home with this many automations. The first one is pinned and was open
// lately, and it has two labels.
function home(automations: number) {
  let looks = 0;
  const children = Array.from({ length: automations }, (_, index) => {
    const ref = { kind: "automation", id: nameOf(index) } as const;
    const file = {
      remote,
      label: "Test " + index,
      filename: "test.yaml",
      icon: "mdi:robot",
      fallback: "zap",
      activity: { state: "on" },
    };
    return Object.defineProperty(file, "ref", {
      enumerable: true,
      get() {
        looks++;
        return ref;
      },
    }) as unknown as ExplorerFile;
  });
  children[0].labels = ["Night", "Outside"];
  const folder = {
    kind: "automation",
    label: "Automations",
    remote,
    categories: [],
    children,
  } as unknown as ExplorerFolder;

  const first = { kind: "automation", id: nameOf(0) } as const;
  const tree = new HomeTree({
    pins: () => [first],
    list: () => [first],
  } as any);
  tree.remote = remote;
  tree.folders = [folder];
  const drawn: (string[] | undefined)[] = [];
  tree.onDidChangeTreeData((rows) =>
    drawn.push(rows?.map((row) => (row as ExplorerFile).ref.id)),
  );

  return {
    tree,
    children,
    // What is drawn again after this automation went off.
    off(index: number) {
      drawn.length = 0;
      looks = 0;
      const stale = tree.patch(new Map([[nameOf(index), { state: "off" }]]));
      return { stale, looks, drawn: [...drawn] };
    },
    async lookAt(rows: ExplorerFile[]) {
      for (const row of rows) await tree.getTreeItem(row);
    },
  };
}

test("news of one automation costs the same in a home of any size", async () => {
  const looks = [];
  for (const automations of [100, 1000]) {
    const { tree, children, lookAt, off } = home(automations);
    tree.draw("");
    await lookAt(children);

    const result = off(automations - 1);
    assert.deepEqual(result.drawn, [[nameOf(automations - 1)]]);
    looks.push(result.looks);
  }
  assert.equal(looks[1], looks[0]);
});

test("every copy of a row follows the news", async () => {
  const { tree, lookAt, off } = home(3);
  tree.groupByLabel(true);
  tree.draw("");
  const [pinned, folder] = tree.getChildren() as any[];
  const rows: ExplorerFile[] = [
    ...pinned.children,
    ...folder.categories.flatMap((group: ExplorerFolder) => group.children),
  ].filter(({ ref }) => ref.id === nameOf(0));
  assert.equal(rows.length, 3);
  await lookAt(rows);

  const { drawn, stale } = off(0);

  assert.equal(stale, false);
  assert.deepEqual(drawn, [[nameOf(0), nameOf(0), nameOf(0)]]);
  assert.deepEqual(
    rows.map(({ activity }) => activity?.state),
    ["off", "off", "off"],
  );
});

test("a word that a filter can match has all rows drawn again", async () => {
  const { tree, children, lookAt, off } = home(3);
  tree.draw("test");
  await lookAt(children);
  const { stale, drawn } = off(1);
  assert.equal(stale, true);
  assert.deepEqual(drawn, [], "the caller draws all of them");

  // It was off already.
  assert.equal(off(1).stale, false);
});
