import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { knowSavedHomes } from "../../../src/connection/home-name.ts";
import { scratchPage } from "../../../src/editor/scratchpad/page.ts";
import { fakePage, focus } from "../answer/fake-page.ts";
import { editor } from "./window.ts";

const listeners = (more = {}) => ({
  all: false,
  entities: ["light.hall"],
  domains: [],
  time: false,
  ...more,
});

async function opened(
  t: TestContext,
  text: string,
  options: Parameters<typeof editor>[1] = {},
) {
  const h = editor(t, options);
  await h.run("openScratchpad");
  await h.write(h.active, text);
  await h.pass(600);
  return h;
}
type Open = Awaited<ReturnType<typeof opened>>;

async function answer(h: Open, result: unknown, more = {}) {
  h.questions.at(-1)!.emit({ result, listeners: listeners(more) });
  return h.view();
}
const running = (h: Open) => h.questions.filter(({ ended }) => !ended).length;

test("the result shows its value, its type and what it listens to", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  assert.equal(h.questions.at(-1)!.template, "{{ 5 }}");
  let view = await answer(h, 5);
  assert.equal(view.status, "Live");
  assert.match(view.from, /^From \d/);
  // "Live" says enough, and who wants to can still run it.
  assert.equal(view.say, "");
  assert.equal(view.canRun, true);
  assert.equal(view.byHand, false);
  assert.equal(view.result?.type, "Number");
  assert.equal(view.result?.text, "5");
  assert.deepEqual(view.result?.listens, ["Entities · light.hall"]);
  assert.equal(view.result?.old, false);

  view = await answer(h, "5");
  assert.equal(view.result?.type, "Text · 1 character");
  view = await answer(h, null);
  assert.equal(view.result?.type, "Nothing");
  assert.equal(view.result?.text, "None");
  view = await answer(h, "");
  assert.equal(view.result?.text, "");
  assert.equal(view.result?.note, "This text is empty.");
  assert.equal(running(h), 1);
});

test("a home that changes all the time draws calmly and is not read aloud", async (t) => {
  const h = await opened(t, "{{ now() }}");
  await answer(h, "0");
  const { views } = h.panels[0];
  const before = views.length;
  for (let i = 1; i <= 100; i++) {
    h.questions.at(-1)!.emit({ result: String(i), listeners: listeners() });
    await h.pass(10);
  }
  const view = await h.view();
  assert.ok(views.length - before <= 6, String(views.length - before));
  assert.equal(view.result?.text, "100");
  assert.deepEqual(
    [...new Set(views.slice(before).map(({ status }) => status))],
    ["Live"],
  );
});

test("a mistake leaves the last good result, which says it is older", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  await answer(h, 5);
  await h.write(h.active, "{{ 5 ");
  await h.pass(600);
  h.questions
    .at(-1)!
    .emit({ error: "TemplateSyntaxError: unexpected end", level: "ERROR" });
  const view = await h.view();
  assert.equal(view.status, "Mistake");
  assert.match(view.mistake, /unexpected end/);
  assert.equal(view.result?.text, "5");
  assert.equal(view.result?.old, true);
  assert.match(view.from, /^From before/);
  assert.match(view.say, /from before this mistake/);
  assert.equal(running(h), 1);
});

test("nobody who can see it means no subscription", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  await answer(h, 5);
  h.panels[0].see(false);
  await h.pass(60_000);
  assert.equal(running(h), 0);
  h.panels[0].see(true);
  await h.send({ action: "ready" });
  await h.pass(600);
  assert.equal(running(h), 1);

  h.close(h.scratches());
  await h.pass(60_000);
  assert.equal(h.panels[0].gone, true);
  assert.equal(running(h), 0);
});

test("everything in a home runs less often, and says so", async (t) => {
  const h = await opened(t, "{{ states | count }}");
  const view = await answer(h, 900, { all: true });
  assert.equal(view.status, "Once a minute");
  assert.match(view.say, /listens to everything/);
  assert.equal(view.byHand, true);
});

test("a template that listens to nothing is not called live", async (t) => {
  const h = await opened(t, "{{ 1 + 1 }}");
  const view = await answer(h, 2, { entities: [] });
  assert.match(view.status, /^Ran at/);
  assert.match(view.say, /listens to nothing/);
  assert.equal(view.byHand, true);
  // The status has the time already.
  assert.equal(view.from, "");
  assert.deepEqual(view.result?.listens, ["Nothing in your home"]);
});

test("with live feedback off it only runs when somebody asks", async (t) => {
  const h = editor(t, { feedback: "off" });
  await h.run("openScratchpad");
  await h.pass(600);
  assert.equal(h.questions.length, 1);
  await answer(h, 1);
  assert.equal(running(h), 0);

  await h.write(h.active, "{{ 2 }}");
  await h.pass(60_000);
  assert.equal(h.questions.length, 1);
  let view = await h.view();
  assert.equal(view.result?.old, true);
  assert.match(view.say, /Run Now/);
  assert.equal(view.byHand, true);
  assert.equal(view.status, "");
  assert.match(view.from, /^From before/);
  await h.send({ action: "run" });
  view = await answer(h, 2);
  assert.match(view.status, /^Ran at/);
  assert.equal(h.questions.length, 2);
  assert.equal(view.result?.old, false);
  assert.equal(running(h), 0);

  await h.settings("decorations");
  await h.pass(600);
  assert.equal(running(h), 1);
});

test("without a connection writing goes on and the result stays", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  await answer(h, 5);
  const { home, name } = h.makeRemote();
  await h.connect(undefined, { home, name, state: "reconnecting" });
  await h.write(h.active, "{{ 6 }}");
  let view = await h.view();
  assert.equal(view.status, "Disconnected");
  assert.match(view.say, /Home is not connected/);
  assert.equal(view.help, "Try Again");
  assert.equal(view.canRun, false);
  assert.equal(view.byHand, false);
  assert.equal(view.result?.text, "5");
  assert.equal(view.result?.old, true);

  await h.connect(h.makeRemote());
  await h.pass(600);
  assert.equal(h.questions.at(-1)!.template, "{{ 6 }}");
  view = await answer(h, 6);
  assert.equal(view.result?.old, false);
});

test("another home clears the result, and an answer of the old one is too late", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  await answer(h, 5);
  const [old] = h.questions.slice(-1);
  await h.send({ action: "samples", text: "a: 1" });
  await h.connect(h.makeRemote("Cabin"));
  old.emit({ result: "private", listeners: listeners() });
  const view = await h.view();
  assert.equal(view.result, undefined);
  assert.equal(view.samples.text, "");
  assert.equal(h.active.text, "{{ 5 }}");
  assert.equal(running(h), 1);
});

test("sample values that come late do not go to another scratch or home", async (t) => {
  const h = await opened(t, "{{ a }}");
  const { about } = await h.view();
  const late = { action: "samples", text: "a: private", about };

  await h.run("scratches");
  h.pickers[0].handlers.button({});
  await h.pass(600);
  await h.send(late);
  assert.equal((await h.view()).samples.text, "");

  const second = (await h.view()).about;
  await h.connect(h.makeRemote("Cabin"));
  await h.send({ ...late, about: second });
  await h.pass(600);
  assert.equal((await h.view()).samples.text, "");
  assert.doesNotMatch(JSON.stringify(h.questions), /private/);
});

test("a workspace that is not trusted sends nothing and says what helps", async (t) => {
  const h = await opened(t, "{{ 5 }}", { trusted: false });
  const view = await h.view();
  assert.equal(h.questions.length, 0);
  assert.equal(view.status, "Restricted Mode");
  await h.send({ action: "help" });
  assert.deepEqual(h.ran.at(-1), ["workbench.trust.manage"]);
  await h.trust();
  await h.pass(600);
  assert.equal(h.questions.length, 1);
});

test("a name without a value leads to where it is filled in", async (t) => {
  const h = await opened(t, "{{ trigger.to_state }}");
  h.questions
    .at(-1)!
    .emit({ error: "UndefinedError: 'trigger' is undefined", level: "ERROR" });
  let view = await h.view();
  assert.match(view.say, /“trigger” has no value/);
  assert.equal(view.fill, "Fill In trigger");
  assert.equal(view.main, "fill");
  assert.equal(view.canRun, true);
  assert.equal(view.byHand, false);
  h.panels[0].views.length = 0;
  await h.send({ action: "fill" });
  await h.pass(1000);
  assert.ok(h.panels[0].views.some(({ goto }) => goto));
  view = await h.view();
  assert.equal(view.samples.text, "trigger: ");

  await h.send({ action: "samples", text: "trigger: {to_state: on}" });
  await h.pass(600);
  assert.deepEqual(h.questions.at(-1)!.variables, {
    trigger: { to_state: "on" },
  });
  view = await answer(h, "on");
  assert.equal(view.samples.title, "Sample Values (1)");
  assert.deepEqual(h.scratchpad.sourceOf(h.active as never).samples, {
    trigger: { to_state: "on" },
  });
});

test("sample values go when the tab closes and are never kept", async (t) => {
  const h = await opened(t, "{{ a }}");
  await h.save(h.active);
  await h.send({ action: "samples", text: "a: private" });
  await h.pass(600);
  h.close(h.scratches());
  await h.run("openScratchpad");
  assert.equal((await h.view()).samples.text, "");
  assert.doesNotMatch(JSON.stringify([...h.kept.kept]), /private/);
});

test("a long result is cut with a count, and copied whole", async (t) => {
  const h = await opened(t, "{{ x }}");
  const lines = Array.from({ length: 10_000 }, (_, i) => "日本 " + i);
  const view = await answer(h, lines.join("\n"));
  assert.equal(view.result?.text.split("\n").length, 500);
  assert.equal(view.result?.note, "Cut here. 9,500 more lines.");
  await h.send({ action: "copy" });
  assert.equal(h.clipboard, lines.join("\n"));
});

test("values of a run only come where a run can be", async (t) => {
  const uri = "file:///house/lights.yaml";
  const text = `- alias: Hall\n  actions: "{{ trigger.entity_id }}"\n`;
  const h = editor(t, { files: { [uri]: text } });
  await h.run("openScratchpad");
  assert.equal((await h.view()).samples.take, false);

  await h.open(uri);
  h.place(text.indexOf("{{") + 3);
  await h.run("tryInScratchpad");
  assert.equal((await h.view()).samples.take, true);
  h.record({
    domain: "automation",
    clock: {},
    inputs: new Map([["trigger.entity_id", "light.hall"]]),
    run: { start: 0, id: "run", outcome: "Finished", failed: false },
  } as never);
  await h.send({ action: "samples", text: "other: 1" });
  await h.send({ action: "take" });
  const view = await h.view();
  assert.equal(
    view.samples.text,
    "other: 1\ntrigger:\n  entity_id: light.hall\n",
  );
  assert.match(view.samples.note, /^From the run of/);
});

test("the page shows a result as text, and keeps the focus where it is", async (t) => {
  const h = await opened(t, "{{ trigger }}");
  h.questions
    .at(-1)!
    .emit({ error: "UndefinedError: 'trigger' is undefined", level: "ERROR" });
  const page = fakePage(scratchPage("Home"));
  Object.assign(page.get("samples"), { setSelectionRange() {} });
  page.receive(await h.view());
  const fill = page.get("fill");
  assert.equal(fill.hidden, false);
  fill.focus();
  page.receive(await answer(h, "<img src=x onerror=alert(1)>\n  b"));
  // The button that had it is gone, so it goes to the top.
  assert.equal(focus(), page.get("page"));
  assert.equal(
    page.get("text").textContent,
    "<img src=x onerror=alert(1)>\n  b",
  );
  assert.deepEqual(page.get("text").all("*"), []);
  assert.equal(page.get("listening").hidden, false);

  // Without knowing what it listens to, there is nothing to say about it.
  h.questions.at(-1)!.emit({ result: 1 });
  page.receive(await h.view());
  assert.equal(page.get("listening").hidden, true);

  page.receive(await answer(h, ""));
  assert.equal(page.get("note").textContent, "This text is empty.");
  page.get("value").focus();
  await h.write(h.active, " ");
  await h.pass(600);
  page.receive(await h.view());
  assert.equal(page.get("blank").hidden, false);
  assert.equal(page.get("result").hidden, true);
  assert.equal(focus(), page.get("page"));
  assert.equal(page.get("ghost").getAttribute("aria-hidden"), "true");
  assert.equal(page.get("run").hidden, false);
  assert.equal(page.get("run").getAttribute("aria-disabled"), "true");
  assert.equal(page.get("copy").getAttribute("aria-disabled"), "true");
  assert.equal(page.get("type").textContent, "");
  // Only the word for how it goes is read aloud, never a result.
  assert.equal(scratchPage("Home").match(/role="status"/g)?.length, 1);
});

test("what somebody types in the sample values is not written over", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = fakePage(scratchPage("Home"));
  const field = page.get("samples");
  const samples = {
    text: "a: 1",
    title: "",
    note: "",
    wrong: false,
    take: false,
  };
  const view = {
    about: 1,
    home: "Home",
    heading: "",
    status: "",
    from: "",
    say: "",
    mistake: "",
    fill: "",
    help: "",
    blank: true,
    canRun: false,
    byHand: false,
    goto: false,
    samples,
  };
  page.receive(view);
  assert.equal(field.value, "a: 1");
  field.value = "a: 12";
  field.listeners.get("input")!({});
  page.receive(view);
  assert.equal(field.value, "a: 12");
  t.mock.timers.tick(300);
  const sent = { action: "samples", text: "a: 12", about: 1 };
  assert.deepEqual(page.sent.at(-1), sent);

  // Another scratch comes while somebody types.
  field.value = "a: 123";
  field.listeners.get("input")!({});
  page.receive({ ...view, about: 2, samples: { ...samples, text: "b: 1" } });
  assert.equal(field.value, "b: 1");
  t.mock.timers.tick(300);
  assert.deepEqual(page.sent.at(-1), sent);
});

test("the page names the home only when there are more", async (t) => {
  t.after(() => knowSavedHomes([]));
  const home = { home: "https://home.test/", chosenName: "Cabin" };
  knowSavedHomes([home]);
  const h = await opened(t, "{{ 5 }}");
  assert.equal((await answer(h, 5)).home, "");
  const asked = h.questions.length;

  // The page follows the names without asking again.
  knowSavedHomes([home, { home: "https://other.test/", name: "Boat" }]);
  const view = await h.view();
  assert.equal(view.home, "Cabin");
  assert.equal(view.result?.text, "5");
  assert.equal(h.questions.length, asked);
});

test("no answer can be asked for again", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  const remote = h.makeRemote();
  remote.client.subscribe = async () => {
    throw Object.assign(new Error("too late"), { code: "timeout" });
  };
  await h.connect(remote);
  const view = await h.view();
  assert.equal(view.status, "No answer");
  assert.equal(view.byHand, true);
});

test("Run Now is always there once, and keeps the focus", async (t) => {
  const h = await opened(t, "{{ 5 }}");
  const page = fakePage(scratchPage("Home"));
  const quiet = page.get("run");
  const clear = page.get("run-by-hand");
  page.receive(await answer(h, 5));
  assert.deepEqual([quiet.hidden, clear.hidden], [false, true]);
  assert.equal(quiet.getAttribute("aria-label"), "Run Now");
  assert.equal(quiet.getAttribute("title"), "Run Now");
  assert.equal(quiet.getAttribute("aria-disabled"), null);

  quiet.focus();
  page.receive(await answer(h, 5, { all: true }));
  assert.deepEqual([quiet.hidden, clear.hidden], [true, false]);
  assert.equal(focus(), clear);
  page.receive(await answer(h, 5));
  assert.deepEqual([quiet.hidden, clear.hidden], [false, true]);
  assert.equal(focus(), quiet);
});

test("without a home, an empty page says what is in the way", async (t) => {
  const h = await opened(t, " ");
  assert.equal((await h.view()).blank, true);
  await h.connect(undefined);
  const view = await h.view();
  assert.equal(view.blank, false);
  assert.equal(view.mood, undefined);
  assert.equal(view.main, "help");
});
