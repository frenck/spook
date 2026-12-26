import assert from "node:assert/strict";
import test from "node:test";

import { device, editor, otherWindow } from "./window.ts";

const yamlAt = "file:///house/lights.yaml";
const yaml = `- alias: Hall
  actions:
    - action: notify.notify
      data:
        message: "{{ states('sun.sun') }}"
- alias: Other
`;
const inYaml = yaml.indexOf("{{") + 4;
const lamp = (text: string) => yaml.replace("states('sun.sun')", text);

test("the first time there is an example, and later the last one is back", async (t) => {
  const first = editor(t);
  await first.run("openScratchpad");
  const doc = first.active;
  assert.match(doc.text, /states\.light/);
  assert.match(doc.uri.path, /^\/Template Scratchpad\/Scratch\.jinja$/);
  await first.write(doc, "{{ 1 }}");
  await first.save(doc);
  // The tab closes, and VS Code asks nothing: there is nothing to save.
  assert.equal(doc.isDirty, false);
  first.close(first.scratches());

  const later = editor(t, { kept: first.kept });
  await later.run("openScratchpad");
  assert.equal(later.active.text, "{{ 1 }}");
  assert.equal(later.scratches().length, 1);
});

test("a new one leaves the last one in the list", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  await h.write(h.active, "{{ mine }}");
  await h.save(h.active);
  await h.run("scratches");
  const [picker] = h.pickers;
  assert.deepEqual(
    picker.items.map(({ label }) => label),
    ["{{ mine }}", "$(add) New Scratch"],
  );
  picker.selectedItems = [picker.items[1]];
  picker.handlers.accept();
  await h.pass();
  assert.equal(h.active.text, "");
  assert.equal(h.scratches().length, 2);

  await h.run("scratches");
  assert.ok(h.pickers[1].items.some(({ label }) => label === "{{ mine }}"));
});

test("a template from Home Assistant is a scratch of its own", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  const mine = h.active;
  await h.write(mine, "{{ mine }}");
  await h.save(mine);

  await h.scratchpad.openText("{{ 1 }}\r\n{{ 2 }}");
  assert.equal(h.active.text, "{{ 1 }}\n{{ 2 }}");
  assert.equal(mine.text, "{{ mine }}");
  assert.equal(h.scratches().length, 2);
  assert.equal((await h.view()).heading, "Scratch");

  // The same again is the same scratch, also after its tab closed.
  h.close(h.scratches());
  await h.scratchpad.openText("{{ 1 }}\r\n{{ 2 }}");
  assert.equal(h.active.text, "{{ 1 }}\n{{ 2 }}");
  const kept = await otherWindow(h.kept).list();
  assert.deepEqual(kept.map(({ text }) => text).sort(), [
    "{{ 1 }}\n{{ 2 }}",
    "{{ mine }}",
  ]);

  // It is what somebody wrote, so the next one does not take its place.
  h.close(h.scratches());
  await h.scratchpad.openText("{{ 3 }}");
  assert.equal((await otherWindow(h.kept).list()).length, 3);
});

test("an empty template tool opens the scratchpad as it was left", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  await h.write(h.active, "{{ mine }}");
  await h.save(h.active);
  h.close(h.scratches());

  await h.scratchpad.openText(" \n");
  assert.equal(h.active.text, "{{ mine }}");
  assert.equal((await otherWindow(h.kept).list()).length, 1);
});

test("a name shows in the tab, and one name is for one scratch", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  await h.write(h.active, "{{ 1 }}");
  assert.ok((await h.lenses(h.active)).includes("Keep with a Name…"));
  h.names.push("Lights / hall");
  await h.run("nameScratch");
  assert.equal(h.scratches().length, 1);
  const { path } = h.scratches()[0].input.uri;
  assert.equal(path, "/Template Scratchpad/Lights ∕ hall.jinja");
  // What was typed last is there too.
  assert.equal(h.active.text, "{{ 1 }}");
  assert.ok(!(await h.lenses(h.active)).includes("Keep with a Name…"));
  // The result goes on where it was.
  assert.equal(h.panels.length, 1);
  assert.equal(h.panels[0].gone, false);
  assert.equal((await h.view()).heading, "Lights ∕ hall");

  await otherWindow(h.kept).add({ text: "{{ 2 }}", name: "Kitchen" });
  h.names.push("KITCHEN");
  await h.run("nameScratch");
  assert.match(h.refusedName ?? "", /already a scratch with this name/);
  assert.match(h.scratches()[0].input.uri.path, /Lights/);
});

test("deleting one closes its tab, and Undo brings all of it back", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  await h.write(h.active, "{{ typed last }}");
  await h.run("scratches");
  const [picker] = h.pickers;
  const [item] = picker.items;
  h.answers.push("Undo");
  picker.handlers.itemButton({ item, button: item.buttons![1] });
  await h.pass();
  assert.equal(h.scratches().length, 0);
  assert.deepEqual(h.asked, [
    { message: "Deleted “{{ typed last }}”.", choices: ["Undo"] },
  ]);
  const [back] = await otherWindow(h.kept).list();
  assert.equal(back.text, "{{ typed last }}");
});

test("two windows never write over each other without a word", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  const doc = h.active;
  await h.write(doc, "{{ start }}");
  await h.save(doc);
  const there = otherWindow(h.kept);
  const id = doc.uri.authority;

  // Somebody types here while the other window saves.
  h.change(doc, 0, doc.text.length, "{{ here }}");
  await there.write(id, "{{ there }}", "{{ start }}");
  await h.pass();
  assert.equal(await h.read(doc), "{{ start }}");
  await h.save(doc);
  assert.match(h.said.at(-1)!, /also changed in another window/);
  const texts = (await there.list()).map(({ text }) => text).sort();
  assert.deepEqual(texts, ["{{ here }}", "{{ there }}"]);

  // With nothing typed here, what the other one wrote simply arrives, and the
  // time that VS Code looks at goes with it.
  const before = await h.stat(doc);
  t.mock.timers.tick(10);
  await there.write(id, "{{ there again }}", "{{ here }}");
  await h.pass();
  assert.equal(await h.read(doc), "{{ there again }}");
  assert.ok((await h.stat(doc)).mtime > before.mtime);
  assert.equal(h.asked.length, 1);
});

test("signing out and another home delete nothing", async (t) => {
  const h = editor(t);
  await h.run("openScratchpad");
  await h.write(h.active, "{{ mine }}");
  await h.save(h.active);
  await h.connect(undefined);
  await h.connect(h.makeRemote("Cabin"));
  assert.equal(h.scratches().length, 1);
  assert.equal((await otherWindow(h.kept).list())[0].text, "{{ mine }}");
});

test("what cannot be read is said, and never written over", async (t) => {
  const kept = device();
  kept.kept.set("spook.scratches", "{broken: {{ private }}");
  const h = editor(t, { kept });
  await h.run("openScratchpad");
  assert.match(h.said[0], /cannot read the scratches/);
  assert.doesNotMatch(h.said[0], /private/);
  assert.equal(h.asked[0].choices.at(-1), "Start Over…");
  assert.equal(kept.kept.get("spook.scratches"), "{broken: {{ private }}");
});

test("a template goes to the scratchpad and back as one change", async (t) => {
  const h = editor(t, { files: { [yamlAt]: yaml } });
  const doc = await h.open(yamlAt);
  h.place(inYaml);
  await h.run("tryInScratchpad");
  const scratch = h.active;
  assert.equal(scratch.text, "{{ states('sun.sun') }}");
  assert.equal(
    scratch.uri.path,
    "/Template Scratchpad/Scratch · lights.yaml.jinja",
  );
  assert.ok((await h.lenses(scratch)).includes("Put It Back in lights.yaml"));

  await h.write(scratch, `{{ states("sun.sun") }}`);
  await h.run("putItBack");
  assert.equal(doc.text, lamp(`states(\\"sun.sun\\")`));
  assert.equal(doc.changes, 1);
  // It is written, and not saved.
  assert.equal(doc.isDirty, true);
  assert.equal(h.active, doc);

  // Another go, about what stands there now.
  await h.open(String(scratch.uri));
  await h.write(scratch, "{{ 2 }}");
  await h.run("putItBack");
  assert.equal(doc.text, lamp("2"));
  assert.equal(h.asked.length, 0);

  // Trying it once more goes on in the same scratch.
  await h.open(yamlAt);
  h.place(inYaml);
  await h.run("tryInScratchpad");
  assert.equal(h.active, scratch);
});

test("a place that changed is compared first", async (t) => {
  const h = editor(t, { files: { [yamlAt]: yaml } });
  const doc = await h.open(yamlAt);
  h.place(inYaml);
  await h.run("tryInScratchpad");
  const scratch = h.active;
  await h.write(scratch, "{{ mine }}");
  const theirs = "states('sun.moon')";
  h.change(doc, 0, doc.text.length, lamp(theirs));
  await h.run("putItBack");
  assert.equal(doc.text, lamp(theirs));
  const [command, left, right] = h.ran.at(-1)! as [string, never, never];
  assert.equal(command, "vscode.diff");
  assert.equal(h.compared(left), "{{ states('sun.moon') }}");
  assert.equal(right, scratch.uri);
  assert.deepEqual(h.asked.at(-1)!.choices, [
    "Put It Back Anyway",
    "Copy Template",
  ]);

  await h.open(String(scratch.uri));
  h.answers.push("Put It Back Anyway");
  await h.run("putItBack");
  assert.equal(doc.text, lamp("mine"));
});

test("a place that is gone says so and offers a copy", async (t) => {
  const h = editor(t, { files: { [yamlAt]: yaml } });
  const doc = await h.open(yamlAt);
  h.place(inYaml);
  await h.run("tryInScratchpad");
  await h.write(h.active, "{{ mine }}");
  const other = "- alias: Other\n";
  h.change(doc, 0, doc.text.length, other);
  h.answers.push("Copy Template");
  await h.run("putItBack");
  assert.match(h.asked.at(-1)!.message, /is gone/);
  assert.equal(h.clipboard, "{{ mine }}");
  assert.equal(doc.text, other);
});

test("a file that cannot change says so and keeps the template", async (t) => {
  const h = editor(t, { files: { [yamlAt]: yaml } });
  await h.open(yamlAt);
  h.place(inYaml);
  await h.run("tryInScratchpad");
  await h.write(h.active, "{{ mine }}");
  h.readOnly();
  await h.run("putItBack");
  assert.match(h.asked.at(-1)!.message, /Could not change lights\.yaml/);
});

test("an input and a secret stay where they are, and it says why", async (t) => {
  const text = "a: !input lamp\nb: \"{{ '!secret x' }}\"\nc: 1\n";
  const h = editor(t, { files: { [yamlAt]: text } });
  await h.open(yamlAt);
  for (const [at, why] of [
    [text.indexOf("lamp"), /fills in this input/],
    [text.indexOf("{{"), /without secrets/],
    [text.indexOf("1"), /with a template/],
  ] as const) {
    h.place(at);
    await h.run("tryInScratchpad");
    assert.match(h.said.at(-1)!, why);
  }
  assert.equal(h.scratches().length, 0);
});
