import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { QuickPickItem, QuickPickOptions } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(name,handler){this[name]=handler}};
 export const languages={registerReferenceProvider(){}};
 export class Range {}
 export class Location {}
 export const ProgressLocation={Window:1},QuickPickItemKind={Separator:-1};
 export const window={withProgress:(_,run)=>run()};
 export const workspace={textDocuments:[],isTrusted:true};
`);
const { commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerSearch } =
  await import("../../../src/editor/search/search-editor.ts");
hooks.deregister();

const id = "light.hall";
const location = {
  uri: "file:///home/scripts.yaml",
  range: { start: { line: 6, character: 10 }, end: { line: 6, character: 20 } },
};
function host() {
  const state = {
    linked: true,
    text: id,
    managedFailure: false,
    choice: "scripts.yaml",
    afterRead: () => {},
    afterPick: () => {},
    afterOpen: () => {},
  };
  const inspected: unknown[] = [];
  const shown: unknown[] = [];
  const opened: unknown[] = [];
  const messages: string[] = [];
  const titles: string[] = [];
  const labels: string[] = [];
  const remote = {
    home: "https://house.test/",
    name: "House",
    client: {
      result: { capabilities: ["editor.search", "xray.browse"] },
      async request(type: string) {
        if (type === "spook/xray/impact")
          return {
            thing: { entity_id: id },
            uses: {
              dashboard: [
                {
                  id: "hall-main",
                  name: "Hall",
                  roles: ["shows"],
                  entities: [id],
                },
              ],
            },
          };
        if (type !== "spook/editor/search" || state.managedFailure)
          throw new Error("offline");
        return {
          files: [
            {
              kind: "script",
              id: "script.wake",
              key: "wake",
              revision: "one",
              config: {
                sequence: [
                  { action: "light.turn_on", target: { entity_id: id } },
                ],
              },
            },
          ],
          truncated: false,
        };
      },
    },
  };
  let current = remote;
  const switchHome = () => {
    current = { ...remote, home: "https://other.test/" };
  };
  const node = { id };
  const doc = {
    getText(range: unknown) {
      assert.equal(range, location.range);
      return state.text;
    },
  };
  workspace.openTextDocument = async (uri: unknown) => {
    opened.push(uri);
    state.afterOpen();
    return doc;
  };
  window.showTextDocument = (document: unknown, options: unknown) =>
    shown.push([document, options]);
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showErrorMessage = (message: string) => assert.fail(message);
  window.showQuickPick = (
    items: QuickPickItem[],
    options: QuickPickOptions,
  ) => {
    titles.push(options.title!);
    labels.push(...items.map((item) => item.label));
    state.afterPick();
    return items.find((item) => item.label === state.choice);
  };
  const sources = {
    files: { copies: async () => [] },
    linked: {
      async collectReferences() {
        state.afterRead();
        return {
          hits: [
            { folder: "Home", path: "scripts.yaml", location, role: "Action" },
          ],
          truncated: false,
          current: () => state.linked,
        };
      },
    },
    selected: (value: unknown) => (value === node ? id : undefined),
    inspect: async (...args: unknown[]) => {
      inspected.push(args);
    },
  };
  const args = [
    { subscriptions: [] },
    () => current,
    () => undefined,
    () => undefined,
    () => assert.fail("Unexpected managed selection"),
    sources,
  ] as unknown as Parameters<typeof registerSearch>;
  registerSearch(...args);
  return {
    state,
    remote,
    switchHome,
    inspected,
    opened,
    shown,
    messages,
    titles,
    labels,
    doc,
    run: () => commands["spook.entityReferences"](node),
  };
}

test("unified references reveal a linked selection only while both its source and text still match", async () => {
  const h = host();
  await h.run();
  assert.deepEqual(h.opened, [location.uri]);
  assert.deepEqual(h.shown, [
    [h.doc, { preview: false, selection: location.range }],
  ]);
  assert.ok(h.labels.includes("script.wake"));
  assert.ok(h.labels.includes("Hall"));
  assert.doesNotMatch(h.titles[0], /Partial/);
  for (const when of ["picker", "opening", "text"]) {
    const stale = host();
    if (when === "picker")
      stale.state.afterPick = () => {
        stale.state.linked = false;
      };
    if (when === "opening")
      stale.state.afterOpen = () => {
        stale.state.linked = false;
      };
    if (when === "text") stale.state.text = "light.room";
    await stale.run();
    assert.equal(stale.opened.length, when === "picker" ? 0 : 1);
    assert.deepEqual(stale.shown, []);
    assert.match(stale.messages[0], /changed/i);
  }
});

test("X-ray selection inspects its destination even when other sources are incomplete", async () => {
  const h = host();
  h.state.choice = "Hall";
  h.state.managedFailure = true;
  h.state.linked = false;
  await h.run();
  assert.match(h.titles[0], /Partial/);
  assert.ok(!h.labels.includes("scripts.yaml"));
  assert.ok(!h.labels.includes("script.wake"));
  assert.deepEqual(h.inspected, [[h.remote, "hall-main", "dashboard"]]);
  assert.deepEqual(h.opened, []);
});

test("a home switch discards late results, picker choices and linked document opens", async () => {
  for (const phase of ["afterRead", "afterPick", "afterOpen"] as const) {
    const h = host();
    h.state[phase] = h.switchHome;
    if (phase === "afterPick") h.state.choice = "Hall";
    await h.run();
    assert.equal(h.titles.length, phase === "afterRead" ? 0 : 1);
    assert.equal(h.opened.length, phase === "afterOpen" ? 1 : 0);
    assert.deepEqual(h.inspected, []);
    assert.deepEqual(h.shown, []);
    assert.deepEqual(h.messages, []);
  }
});
