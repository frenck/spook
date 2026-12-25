import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { Away } from "../../src/connection/away.ts";
import { knowSavedHomes } from "../../src/connection/home-name.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, commands = {};
  export const ProgressLocation = { Window: 10 };
`);
const { window, commands } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { sidebarVoice, tellAway, tellSidebar } =
  await import("../../src/editor/away-notice.ts");
const { takingItsTime } = await import("../../src/editor/taking-its-time.ts");
hooks.deregister();

const lost: Away = {
  home: "https://house.example/",
  name: "My Home",
  since: 0,
  state: "reconnecting",
};

function view(t: TestContext, rank: number, rows = true) {
  let changed!: () => void;
  const tree = {
    visible: true,
    message: undefined as string | undefined,
    rows,
    onDidChangeVisibility(run: () => void) {
      changed = run;
      return { dispose() {} };
    },
    show(visible: boolean) {
      tree.visible = visible;
      changed();
    },
  };
  const voice = sidebarVoice(
    tree as unknown as Parameters<typeof sidebarVoice>[0],
    rank,
    () => tree.rows,
  );
  t.after(() => {
    voice.dispose();
    tellSidebar();
  });
  return { tree, voice };
}

test("one view tells that the home is away, and another takes over when it is hidden", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const second = view(t, 1).tree;
  const first = view(t, 0).tree;
  tellSidebar(lost);
  t.mock.timers.tick(2000);
  assert.match(first.message!, /^Reconnecting. This is how it was at/);
  assert.equal(second.message, undefined);

  tellSidebar({ ...lost, state: "unanswered" });
  assert.match(first.message!, /^My Home is not answering/);

  first.show(false);
  assert.equal(first.message, undefined);
  assert.match(second.message!, /^My Home is not answering/);

  tellSidebar();
  assert.equal(second.message, undefined);
});

test("a short hiccup never moves the rows", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { tree } = view(t, 0);
  tellSidebar(lost);
  t.mock.timers.tick(1900);
  assert.equal(tree.message, undefined);
  tellSidebar();
  t.mock.timers.tick(5000);
  assert.equal(tree.message, undefined);
});

test("a view without rows stays quiet, and a view keeps its own words", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const empty = view(t, 0, false).tree;
  const { tree, voice } = view(t, 1);
  voice.say("Filtered: Errors");
  tellSidebar(lost);
  t.mock.timers.tick(2000);
  assert.equal(empty.message, undefined);
  assert.match(tree.message!, /^Reconnecting.*Filtered: Errors$/);
  tellSidebar();
  assert.equal(tree.message, "Filtered: Errors");
});

test("something that needs the home offers to try again", async () => {
  const run: string[] = [];
  commands.executeCommand = async (id: string) => run.push(id);
  window.showInformationMessage = async () => undefined;
  await tellAway(lost);
  assert.deepEqual(run, []);
  window.showInformationMessage = async (message: string, again: string) => {
    assert.match(message, /My Home is not connected/);
    return again;
  };
  await tellAway(lost);
  assert.deepEqual(run, ["spook.tryAgain"]);
});

test("only a selected action that takes long shows progress", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: { title: string; work: Promise<unknown> }[] = [];
  window.withProgress = (
    { title }: { title: string },
    task: () => Promise<unknown>,
  ) => shown.push({ title, work: task() });

  assert.equal(await takingItsTime(Promise.resolve("quick")), "quick");
  t.mock.timers.tick(5000);
  assert.equal(shown.length, 0);

  let fail!: (error: Error) => void;
  const slow = takingItsTime(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  t.mock.timers.tick(2900);
  assert.equal(shown.length, 0);
  t.mock.timers.tick(100);
  assert.equal(shown[0].title, "Your home is taking its time");
  fail(new Error("gone"));
  await assert.rejects(slow, /gone/);
  // The progress ends quietly. The error belongs to who asked.
  await shown[0].work;
});

test("the notice follows the name of the home", (t) => {
  t.after(() => knowSavedHomes([]));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { tree } = view(t, 0);
  tellSidebar({ ...lost, state: "unanswered" });
  t.mock.timers.tick(2000);
  assert.match(tree.message!, /^My Home is not answering/);
  knowSavedHomes([{ home: lost.home, chosenName: "Cabin" }]);
  assert.match(tree.message!, /^Cabin is not answering/);
});
