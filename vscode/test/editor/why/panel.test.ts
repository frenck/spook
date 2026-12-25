import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";

import { knowSavedHomes } from "../../../src/connection/home-name.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import {
  changed,
  device,
  labels,
  motion,
  ran,
  whyFacts,
  whyNotFacts,
} from "./answers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window = {}, commands = {};
  export const ViewColumn = { One: 1, Beside: -2 };
`);
const { window, commands } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { shortCircuit: true, url: api } : next(name, context),
});
const { registerWhy } = await import("../../../src/editor/why/register.ts");
hooks.deregister();

type Piece = string | { name: string; target: number };
type View = {
  home: string;
  heading: string;
  question: string;
  rows: { text: Piece[]; buttons: { label: string; target: number }[] }[];
  notes: string[];
  version: number;
  focus: boolean;
  status: string;
  about: string;
  time: string;
  back: boolean;
  other: boolean;
  asking: boolean;
  offline: boolean;
  left?: object;
  mood?: string;
  main: string;
};

function host() {
  const requests: [string, Record<string, unknown>][] = [];
  const answers: {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
  }[] = [];
  const did: string[] = [];
  const warned: string[] = [];
  const makeRemote = (home = "https://home.test/") =>
    ({
      home,
      name: "Home",
      timeZone: "Europe/Amsterdam",
      client: {
        result: { capabilities: ["entity.why", "automation.why_not"] },
        request(type: string, fields: Record<string, unknown>) {
          requests.push([type, fields]);
          return new Promise((resolve, reject) =>
            answers.push({ resolve, reject }),
          );
        },
      },
    }) as unknown as Remote;

  function makePanel() {
    let gone!: () => void;
    const panel = {
      title: "",
      viewColumn: 2,
      views: [] as View[],
      reveals: 0,
      disposed: false,
      send: (_: unknown) => {},
      reveal() {
        panel.reveals++;
      },
      dispose() {
        panel.disposed = true;
        gone();
      },
      onDidDispose: (run: () => void) => (gone = run),
      webview: {
        html: "",
        onDidReceiveMessage: (run: (message: unknown) => void) =>
          (panel.send = run),
        postMessage: (view: View) => panel.views.push(view),
      },
    };
    return panel;
  }
  const panels: ReturnType<typeof makePanel>[] = [];
  window.createWebviewPanel = (type: string) => {
    assert.equal(type, "spook.why");
    panels.push(makePanel());
    return panels.at(-1);
  };
  window.showWarningMessage = (message: string) => warned.push(message);
  window.showErrorMessage = (message: string) => warned.push(message);
  commands.executeCommand = async (id: string) => did.push(id);

  let current: Remote | undefined = makeRemote();
  const first = current;
  let failing: Error | undefined;
  const why = registerWhy(() => current, {
    data: () => ({ stateLabels: async () => labels }) as unknown as HomeData,
    async line(_remote, place) {
      if (failing) throw failing;
      did.push("line " + place.id + " " + place.path);
    },
    async open(_remote, { id, run }) {
      did.push("run " + id + " " + run.id);
    },
  });
  return {
    why,
    requests,
    panels,
    did,
    warned,
    remote: first,
    makeRemote,
    fail: (error: Error) => (failing = error),
    view: () => panels.at(-1)!.views.at(-1)!,
    async answer(value: unknown) {
      const answer = answers.shift()!;
      if (value instanceof Error) answer.reject(value);
      else answer.resolve(value);
      await settle();
    },
    async send(message: object) {
      panels.at(-1)!.send(message);
      await settle();
    },
    async connect(next?: Remote, away?: string) {
      current = next;
      why.changeHome(next, away);
      await settle();
    },
  };
}

const chain = whyFacts([changed, ran, motion], device);
const plain = (view: View) =>
  view.rows.map(({ text }) =>
    text
      .map((piece) => (typeof piece === "string" ? piece : piece.name))
      .join(""),
  );
const targetOf = (view: View, name: string) =>
  view.rows
    .flatMap(({ text }) => text)
    .find((piece) => typeof piece !== "string" && piece.name === name) as {
    target: number;
  };
const spaced = (text: string) => text.replace(/\s/g, " ");

test("a question opens one tab, says it is asking, and becomes the answer", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway", {
    name: "Hallway light",
    entity: { state: "on" },
  } as Parameters<typeof h.why.ask>[2]);
  assert.deepEqual(h.requests, [
    ["spook/editor/why", { entity_id: "light.hallway" }],
  ]);
  assert.equal(h.panels[0].title, "Why Is This On?");
  assert.equal(h.view().heading, "Hallway light");
  assert.equal(h.view().status, "Asking your home…");
  assert.equal(h.view().asking, true);

  await h.answer(chain);
  assert.equal(spaced(h.view().heading), "Hallway light is on, since 11:14 PM");
  assert.equal(
    plain(h.view())[0],
    "Turned on by the automation Hallway lighting.",
  );
  assert.match(h.view().status, /^Asked at /);
  assert.equal(h.view().asking, false);
  assert.equal(h.view().focus, false, "an answer that arrives moves nobody");

  h.why.askNot(h.remote, "automation.lighting");
  assert.equal(h.panels.length, 1);
  assert.equal(h.panels[0].reveals, 1);
  assert.equal(h.panels[0].title, "Why Did This Not Run?");
  assert.deepEqual(h.requests[1], [
    "spook/editor/why_not",
    { entity_id: "automation.lighting", hours: 24 },
  ]);
  await h.answer(whyNotFacts([]));
  assert.match(spaced(h.view().about), /^Looked from .*2026.* to 11:40 PM\.$/);
  assert.equal(h.view().time, "Last 24 hours…");
});

test("the chain can be followed, and Back shows it again without asking", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  const before = h.view();
  const { target } = targetOf(before, "Hallway motion");
  await h.send({ target, version: before.version });
  assert.deepEqual(h.requests[1], [
    "spook/editor/why",
    { entity_id: "binary_sensor.motion" },
  ]);
  assert.equal(h.view().question, "Why Did This Change?");
  assert.equal(h.view().back, true);
  assert.deepEqual(
    h.panels[0].views.slice(-2).map(({ focus }) => focus),
    [true, false],
    "the page follows once",
  );

  await h.send({ action: "back" });
  assert.equal(h.view().heading, before.heading);
  assert.equal(h.view().back, false);
  assert.equal(h.view().asking, false);
  await h.answer(whyFacts([motion], device));
  assert.equal(
    h.view().heading,
    before.heading,
    "an answer nobody waits for is not shown",
  );
  assert.equal(h.requests.length, 2);
});

test("an automation in the chain offers the other question", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  assert.equal(h.view().other, false);
  const { target } = targetOf(h.view(), "Hallway lighting");
  await h.send({ target, version: h.view().version });
  assert.equal(h.view().other, true);
  await h.answer(whyFacts([{ ...changed, entity_id: "automation.lighting" }]));
  await h.send({ action: "other" });
  assert.deepEqual(h.requests.at(-1), [
    "spook/editor/why_not",
    { entity_id: "automation.lighting", hours: 24 },
  ]);
});

test("Show Line and Open Run open next to the answer", async () => {
  const h = host();
  h.why.askNot(h.remote, "automation.lighting");
  await h.answer(
    whyNotFacts([
      {
        finding: "condition_said_no",
        when: "2026-12-20T23:14:04+01:00",
        run_id: "run",
        at_step: "condition/0",
      },
    ]),
  );
  const { rows, version } = h.view();
  const [line, run] = rows[0].buttons;
  assert.deepEqual([line.label, run.label], ["Show Line", "Open Run"]);
  await h.send({ target: line.target, version });
  h.panels[0].viewColumn = 1;
  await h.send({ target: run.target, version });
  assert.deepEqual(h.did, [
    "workbench.action.focusFirstEditorGroup",
    "line automation.lighting condition/0",
    "workbench.action.focusSecondEditorGroup",
    "run automation.lighting run",
  ]);

  h.fail(new Error("It is gone."));
  await h.send({ target: line.target, version });
  assert.deepEqual(h.warned, ["It is gone."]);
  assert.equal(h.panels[0].reveals, 1, "back at the answer it was asked from");
});

test("a button of an older answer does nothing", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  const { version, rows } = h.view();
  await h.send({ action: "again" });
  assert.equal(h.view().version, version, "the answer stays while asking");
  assert.equal(h.view().status, "Asking your home…");
  await h.answer(
    whyFacts([motion, device].slice(0, 1), device, {
      entity_id: "light.hallway",
    }),
  );
  await h.send({ target: rows[0].buttons[0].target, version });
  await h.send({ target: 999, version: h.view().version });
  await h.send({ target: "0", version: h.view().version });
  assert.deepEqual(h.did, []);
});

test("asking again keeps the older answer when it fails, with its time", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  const { heading, status } = h.view();
  await h.send({ action: "again" });
  await h.send({ action: "again" });
  assert.equal(h.requests.length, 2, "one at a time");
  await h.answer(new Error("private words of the home"));
  assert.equal(h.view().heading, heading);
  assert.equal(h.view().status, status);
  assert.deepEqual(h.warned, [
    "Could not ask again. This is still the answer from before.",
  ]);
});

test("not being able to read it is not the same as nothing there", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer({ entity_id: "light.other" });
  assert.deepEqual(plain(h.view()), [
    "Spook could not read the answer. That says nothing about what happened.",
  ]);
  await h.send({ action: "again" });
  await h.answer(chain);
  assert.equal(h.view().rows.length, 3);
});

test("a lost connection keeps the answer, and asks nothing by itself", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  const { heading, version } = h.view();
  await h.connect(undefined, h.remote.home);
  assert.equal(h.panels[0].disposed, false);
  assert.equal(h.view().heading, heading);
  assert.equal(h.view().version, version);
  assert.match(h.view().status, /^Disconnected · Asked at /);
  assert.equal(h.view().offline, true);
  await h.send({ action: "again" });
  await h.send({ target: 0, version });

  await h.connect(h.makeRemote());
  assert.equal(h.view().offline, false);
  assert.equal(h.view().version, version);
  assert.equal(h.requests.length, 1);
  await h.send({ action: "again" });
  assert.equal(h.requests.length, 2);
});

test("a question that was cut off says so, and is not asked again", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.connect(undefined, h.remote.home);
  assert.deepEqual(plain(h.view()), [
    "The connection was lost before there was an answer.",
  ]);
  await h.answer(chain);
  assert.equal(h.view().rows.length, 1);
  await h.connect(h.makeRemote());
  assert.equal(h.requests.length, 1);
  assert.equal(h.view().asking, false);
});

test("another home, or signing out, closes it", async () => {
  for (const next of ["https://other.test/", undefined]) {
    const h = host();
    h.why.ask(h.remote, "light.hallway");
    await h.connect(next ? h.makeRemote(next) : undefined);
    assert.equal(h.panels[0].disposed, true);
    await h.answer(chain);
    assert.equal(h.panels[0].views.length, 2);
  }
});

test("another moment is a question of its own, and shows which one", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  window.showQuickPick = async (items: unknown[]) => items.at(-1);
  window.showInputBox = async () => "2026-12-20 23:14";
  await h.send({ action: "time" });
  await settle();
  assert.deepEqual(h.requests.at(-1), [
    "spook/editor/why",
    { entity_id: "light.hallway", when: "2026-12-20T23:14:59.999" },
  ]);
  assert.equal(h.view().about, "Around 2026-12-20 23:14");
  await h.answer(chain);
  assert.equal(h.view().about, "This is how it was around 2026-12-20 23:14.");
  assert.equal(h.view().back, true);

  window.showQuickPick = async () => undefined;
  await h.send({ action: "time" });
  assert.equal(h.requests.length, 2);
});

test("Back knows what somebody chose, and how far down they were", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  const { target } = targetOf(h.view(), "Hallway motion");
  await h.send({ target, version: h.view().version, scroll: 240 });
  assert.equal(h.view().left, undefined);
  await h.answer(whyFacts([motion], device));
  await h.send({ action: "back", scroll: 3 });
  assert.deepEqual(h.view().left, { target, scroll: 240 });
  assert.equal(h.view().focus, false, "the name gets it, not the heading");
  assert.deepEqual(targetOf(h.view(), "Hallway motion").target, target);

  // Only on the way back: a page that was hidden starts as it was.
  await h.send({ action: "ready" });
  assert.equal(h.view().left, undefined);

  // The other question goes back to its own button.
  h.why.ask(h.remote, "automation.lighting");
  await h.answer(whyFacts([{ ...changed, entity_id: "automation.lighting" }]));
  await h.send({ action: "other", scroll: 12 });
  await h.answer(whyNotFacts([]));
  await h.send({ action: "back" });
  assert.deepEqual(h.view().left, { action: "other", scroll: 12 });

  // Asked from somewhere else, there is nothing on the page to go back to.
  await h.send({ action: "back" });
  assert.equal(h.view().left, undefined);
  assert.equal(h.view().focus, true);
});

test("Spook looks while it asks, and does not know when the home does not", async () => {
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  assert.ok(
    h.panels[0].views.every(({ mood, main }) => mood === "looking" && !main),
  );
  await h.answer(chain);
  assert.equal(h.view().mood, undefined);
  assert.equal(h.view().main, "", "an answer has no next step of its own");
  await h.send({ action: "again" });
  assert.equal(h.view().mood, undefined, "there is an answer to read");

  const unknown = host();
  unknown.why.ask(unknown.remote, "light.hallway");
  await unknown.answer(whyFacts([], undefined, { problem: "not_on_record" }));
  assert.equal(unknown.view().mood, "puzzled");
});

test("next to what went wrong there is no ghost, and Ask Again stands out", async () => {
  const failed = host();
  failed.why.ask(failed.remote, "light.hallway");
  await failed.answer(new Error("private words of the home"));
  assert.deepEqual(
    [failed.view().mood, failed.view().main],
    [undefined, "again"],
  );

  const slow = host();
  slow.why.ask(slow.remote, "light.hallway");
  await slow.answer(whyFacts([], undefined, { problem: "too_slow" }));
  assert.deepEqual([slow.view().mood, slow.view().main], [undefined, "again"]);

  const lost = host();
  lost.why.ask(lost.remote, "light.hallway");
  await lost.connect(undefined, lost.remote.home);
  assert.equal(lost.view().mood, undefined);
});

test("an open answer follows the name of the home, and moves nobody", async (t) => {
  t.after(() => knowSavedHomes([]));
  const h = host();
  h.why.ask(h.remote, "light.hallway");
  await h.answer(chain);
  const before = h.view();
  assert.equal(before.home, "Home");
  const { home } = h.remote;
  knowSavedHomes([{ home, name: "Home", chosenName: "Cabin" }]);
  const after = h.view();
  assert.deepEqual(after, { ...before, home: "Cabin", focus: false });
  assert.equal(h.panels[0].reveals, 0);
  assert.equal(h.requests.length, 1);
});
