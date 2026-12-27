// VS Code restores a dirty editor after a window reload from its own backup.
// TextFileEditorModel.doResolve returns after resolveFromBackup, so the file
// system provider never sees a readFile for that tab. It only gets stat.
import assert from "node:assert/strict";
import test from "node:test";

import type { Uri } from "vscode";

import { type DocumentRef, render } from "../../../src/editor/drafts/draft.ts";
import { waitFor } from "../../wait-for.ts";
import {
  draftHouse,
  home,
  openTab,
  Uri as MockUri,
  window,
  workspace,
} from "../drafts/draft-window.ts";

const ref = { kind: "automation", id: "automation.hall" } as const;
const night = { kind: "script", id: "script.night" } as const;

type Files = ReturnType<ReturnType<typeof draftHouse>["start"]>["files"];

// Everything that goes to storage waits in one line, and so does this question.
const stored = (files: Files) => files.localChanges();

// After a reload the typing is back first, and its draft follows.
const recovered = (files: Files, uri: Uri) =>
  waitFor("the draft of the typing", () => files.lookup(uri));

async function typedThenReloaded(home_: ReturnType<typeof draftHouse>) {
  const first = home_.start();
  const uri: Uri = await first.files.attach(home, ref, home_.saved());
  const doc = await workspace.openTextDocument(uri);
  await stored(first.files);
  // The backup keeps the file stamp from when the tab was read. A moment
  // earlier, so whatever comes after it is newer.
  const meta = await workspace.provider.stat(uri);
  meta.mtime--;
  const backup = render(home_.saved().config).replace("Hall", "My edit");
  doc.type(backup);
  await stored(first.files);
  return { uri, backup, meta };
}

test("unsaved typing in a managed draft can still be saved after a window reload", async () => {
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);

  const { files } = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.revision, "r1");
  assert.ok(await doc.save());
  assert.equal((await files.localChanges()).found.length, 1);
});

test("an open tab with typing goes along when its home was joined with another one", async () => {
  const kept = "https://kept.example/";
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  house.state.set("spook.joinedHomes", { [home]: kept });

  const { files } = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.home, kept);
  assert.equal(files.lookup(uri)?.revision, "r1");
  assert.ok(await doc.save());
  const { found } = await files.localChanges();
  assert.deepEqual(
    found.map((draft) => draft.home),
    [kept],
  );

  // Opening the item from the home that stays finds this same tab.
  const again = await files.attach(kept, ref, house.saved());
  assert.equal(again.toString(), uri.toString());
  assert.equal(doc.getText(), backup);
});

test("the same item typed in for both homes stays apart when they are joined", async () => {
  const kept = "https://kept.example/";
  const house = draftHouse();
  const { files } = house.start();
  const docs = [];
  for (const [from, name] of [
    [home, "Old"],
    [kept, "Kept"],
  ]) {
    const uri = await files.attach(from, ref, house.saved());
    const doc = await workspace.openTextDocument(uri);
    await stored(files);
    doc.type(render(house.saved().config).replace("Hall", name));
    docs.push(doc);
  }
  // Something else that is typed in stays as it is.
  const other = await files.attach(home, night, {
    ...house.saved(),
    key: "night",
  });
  const elsewhere = await workspace.openTextDocument(other);
  await stored(files);
  elsewhere.type("alias: Night\n");

  assert.equal(await files.keepBoth(home, kept), true);
  assert.deepEqual(
    [...docs, elsewhere].map((doc) => doc.isDirty),
    [false, false, true],
  );
  house.state.set("spook.joinedHomes", { [home]: kept });
  workspace.textDocuments = [];

  const { files: after } = house.start();
  const { found } = await after.localChanges();
  assert.deepEqual(
    found.map((draft) => [draft.home, draft.name ?? draft.ref.id]).sort(),
    [
      [home, ref.id],
      [kept, ref.id],
    ].sort(),
  );
  assert.match(window.messages.at(-1), /has a draft from both addresses/);
});

test("typing that cannot be kept is told, and stays in its tab", async () => {
  const kept = "https://kept.example/";
  const house = draftHouse();
  const { files } = house.start();
  const docs = [];
  for (const from of [home, kept]) {
    const uri = await files.attach(from, ref, house.saved());
    const doc = await workspace.openTextDocument(uri);
    await stored(files);
    doc.type("alias: " + from + "\n");
    doc.save = async () => false;
    docs.push(doc);
  }
  assert.equal(await files.keepBoth(home, kept), false);
  assert.ok(docs.every((doc) => doc.isDirty));
});

test("opening it again from Home Assistant keeps the typing and the tab", async () => {
  const house = draftHouse();
  const { files } = house.start();
  const uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  const typed = doc.getText().replace("Hall", "My edit");
  doc.type(typed);

  // Also when somebody saved another version in the meantime.
  house.remoteEdit({ alias: "Theirs", triggers: [] });
  const again = await files.attach(home, ref, house.saved());

  assert.equal(again.toString(), uri.toString());
  assert.equal(await files.openRegistered(again), doc);
  assert.equal(doc.getText(), typed);
  assert.ok(doc.isDirty);
  assert.equal(files.lookup(uri)?.revision, "r1");
});

test("saving right after the reload waits for the draft", async () => {
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  house.start();
  const doc = openTab(uri, backup, true);
  assert.ok(await doc.save());
});

for (const [label, at] of [
  ["same size", "08:00:00"],
  ["other size", "08:00:00.5"],
])
  test(
    "reopening the item from the sidebar must not hide a remote change, " +
      label,
    async () => {
      const house = draftHouse();
      const { uri, backup, meta } = await typedThenReloaded(house);

      // Somebody moves the trigger in the Home Assistant UI meanwhile.
      house.remoteEdit({ alias: "Hall", triggers: [{ trigger: "time", at }] });

      const { files, save } = house.start();
      const doc = openTab(uri, backup, true);
      doc.meta = meta;

      // openReference in documents.ts: api.open, attach, openRegistered.
      const item = await house.api.open(home, ref);
      const attached = await files.attach(home, ref, item);
      assert.equal(await files.openRegistered(attached), doc);
      const draft = files.lookup(uri)!;
      assert.equal(
        draft.revision,
        "r1",
        "the text keeps the revision it started from",
      );
      const outcome = await save(doc, draft).then(
        () => "saved without any conflict",
        (error: Error) => error.message,
      );
      assert.deepEqual(
        house.saved().config.triggers,
        [{ trigger: "time", at }],
        outcome +
          "; Home Assistant now has " +
          JSON.stringify(house.saved().config),
      );
    },
  );

test("an undo while Auto Save is writing also undoes the local draft", async () => {
  const house = draftHouse();
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  const before = await workspace.provider.stat(uri);
  const original = doc.getText();

  doc.type(original.replace("Hall", "My edit"));
  await doc.undoDuringSave();
  await stored(files);

  assert.equal(files.lookup(uri)?.text, original);
  assert.equal(files.lookup(uri)?.snapshot, undefined);
  assert.equal((await files.localChanges()).found.length, 0);
  const after = await workspace.provider.stat(uri);
  assert.equal(after.size, before.size);

  // The next edit is a normal one again.
  doc.type(original.replace("Hall", "Another edit"));
  doc.meta = after;
  assert.ok(await doc.save());
  assert.match(files.lookup(uri)!.text, /Another edit/);
});

test("saving leaves a draft alone that an action has changed", async () => {
  const house = draftHouse();
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  const replaced = doc.getText().replace("Hall", "Merged");
  files.lookup(uri)!.text = replaced;

  workspace.saved(doc);
  assert.equal(files.lookup(uri)?.text, replaced);
});

const moved = { trigger: "time", at: "08:00:00" };

test("a search that reads the file first does not decide what the typing started from", async () => {
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  house.remoteEdit({ alias: "Hall", triggers: [moved] });

  const { files: first } = house.start();
  await workspace.provider.readFile(uri);
  const read = first.lookup(uri);
  openTab(uri, backup, false).dirty();
  await waitFor(
    "the draft of the typing, instead of what was read",
    () => first.lookup(uri) !== read,
  );
  await stored(first);

  // The second reload trusts what the first one stored.
  const { files, save } = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.revision, "r1");
  await assert.rejects(() => save(doc, files.lookup(uri)!), /changed/);
  assert.deepEqual(house.saved().config.triggers, [moved]);
});

test("a restored tab that turns unsaved after it opened gets its draft", async () => {
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  const { files } = house.start();
  const doc = openTab(uri, backup, false);
  assert.equal(files.lookup(uri), undefined);
  doc.dirty();
  await recovered(files, uri);
  assert.equal(files.lookup(uri)?.revision, "r1");
});

test("Revert File after a reload brings back what Home Assistant has", async () => {
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  house.remoteEdit({ alias: "Hall", triggers: [moved] });
  const { files, save } = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(files, uri);
  await doc.revert();
  assert.equal(doc.getText(), render(house.saved().config));
  assert.equal((await files.localChanges()).found.length, 0);

  // The next edit starts from there, so it saves without a conflict.
  doc.type(doc.getText().replace("Hall", "Landing"));
  await save(doc, files.lookup(uri)!);
  assert.equal(house.saved().config.alias, "Landing");
});

test("Don't Save after a reload leaves no local draft", async () => {
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  const { files } = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(files, uri);
  doc.close();
  assert.equal(await files.hasDrafts(home), false);
});

test("typing while Home Assistant saves is no conflict after a reload", async () => {
  const house = draftHouse();
  const { files, save } = house.start();
  const uri = await files.attach(home, ref, house.saved());
  const doc: any = await workspace.openTextDocument(uri);
  await stored(files);
  doc.type(doc.getText().replace("Hall", "One"));
  const send = house.api.save;
  house.api.save = async (...request) => {
    doc.type(doc.getText().replace("One", "Two"));
    return send(...request);
  };
  await save(doc, files.lookup(uri)!);
  house.api.save = send;
  await stored(files);

  const next = house.start();
  const restored = openTab(uri, doc.getText(), true);
  await recovered(next.files, uri);
  await next.save(restored, next.files.lookup(uri)!);
  assert.equal(house.saved().config.alias, "Two");
});

// What an early version kept of a home that was open as a folder of drafts. All
// tabs of that folder have the same authority.
function oldFolder(t: { after(fn: () => void): void }) {
  const house = draftHouse();
  const root = MockUri.from({
    scheme: "spook",
    authority: "Canal House",
    path: "/house.example",
  });
  const roots = [{ home, uri: root.toString(), label: "Canal House" }];
  house.state.set("spook.workspaceRoots", roots);
  workspace.workspaceFolders = [{ uri: root }];
  t.after(() => (workspace.workspaceFolders = undefined));

  function tab(path: string, document: DocumentRef, key: string) {
    const uri: Uri = MockUri.joinPath(root, path);
    house.state.set("spook.tab." + uri.toString(), {
      uri: uri.toString(),
      home,
      ref: document,
      key,
      revision: "r1",
      scoped: true,
    });
    return uri;
  }
  return { house, root, roots, tab };
}

test("the folder of drafts from an early version has nothing in it anymore", async (t) => {
  const { house, root, roots } = oldFolder(t);
  const asked: string[] = [];
  house.api.open = async (_home, { id }) => {
    asked.push(id);
    return house.saved();
  };
  house.start();

  const gone = { code: "FileNotFound" };
  for (const path of ["", "automations", "automations/hall.yaml"]) {
    const uri = MockUri.joinPath(root, path);
    await assert.rejects(async () => workspace.provider.stat(uri), gone);
    await assert.rejects(
      async () => workspace.provider.readDirectory(uri),
      gone,
    );
    await assert.rejects(async () => workspace.provider.readFile(uri), gone);
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(house.state.get("spook.workspaceRoots"), roots);
});

test("tabs from the folder of an early version keep their typing and their own item", async (t) => {
  const { house, tab } = oldFolder(t);
  const hall = tab("automations/hall.yaml", ref, "42");
  const bedtime = tab("scripts/script.night.yaml", night, "night");
  const typed = render(house.saved().config).replace("Hall", "My edit");

  const first = house.start();
  openTab(hall, typed, true);
  openTab(bedtime, "alias: Bedtime\n", true);
  await recovered(first.files, hall);
  await recovered(first.files, bedtime);
  await stored(first.files);

  // Once more, now with what this version kept of them.
  const { files, save } = house.start();
  const doc = openTab(hall, typed, true);
  const other = openTab(bedtime, "alias: Bedtime\n", true);
  await recovered(files, hall);
  await recovered(files, bedtime);
  assert.equal(files.lookup(hall)?.key, "42");
  assert.equal(files.lookup(bedtime)?.key, "night");
  assert.equal(files.lookup(bedtime)?.revision, "r1");

  assert.ok(await other.save());
  await save(doc, files.lookup(hall)!);
  assert.equal(house.saved().config.alias, "My edit");
  assert.equal(files.lookup(bedtime)?.text, "alias: Bedtime\n");
});

test("the sidebar finds an old tab whose typing is still coming back", async (t) => {
  const { house, tab } = oldFolder(t);
  const uri = tab("automations/hall.yaml", ref, "42");
  const { files } = house.start();
  openTab(uri, "alias: Unsaved\n", true);

  const found = await files.attach(home, ref, house.saved());
  assert.equal(found.toString(), uri.toString());
  assert.equal(files.lookup(found)?.text, "alias: Unsaved\n");
});

test("a tab without typing from the folder of an early version opens its item", async (t) => {
  const { house, tab } = oldFolder(t);
  const uri = tab("automations/hall.yaml", ref, "42");
  const { files } = house.start();
  const doc = await workspace.openTextDocument(uri);
  assert.equal(doc.getText(), render(house.saved().config));

  // The sidebar finds that same tab.
  const again = await files.attach(home, ref, house.saved());
  assert.equal(again.toString(), uri.toString());
});

test("a draft from the folder of an early version is still a local draft", async (t) => {
  const { house, tab } = oldFolder(t);
  const uri = tab("automations/hall.yaml", ref, "42");
  house.start();
  const before = await workspace.openTextDocument(uri);
  before.type("alias: My edit\n");
  assert.ok(await before.save());

  const { files } = house.start();
  const { found } = await files.localChanges();
  assert.deepEqual(
    found.map((draft) => draft.ref),
    [ref],
  );
  assert.equal(await files.hasDrafts(home), true);
  const doc = await files.reopenLocal(found[0]);
  assert.equal(doc.getText(), "alias: My edit\n");
});

const monday = Date.parse("2026-12-07T09:00:00");
const hour = 3_600_000;

async function editTimes(
  files: ReturnType<ReturnType<typeof draftHouse>["start"]>,
) {
  const { found } = await files.files.localChanges(new Map());
  return found.map(({ edited }) => edited);
}

test("only typing changes when a draft was edited", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = draftHouse();
  const first = house.start();
  const uri: Uri = await first.files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  doc.type(render(house.saved().config).replace("Hall", "My edit"));
  assert.deepEqual(await editTimes(first), [monday]);

  // Auto Save keeps the draft an hour later, and once more without an edit.
  t.mock.timers.setTime(monday + hour);
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(first), [monday]);
  doc.dirty();
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(first), [monday]);

  // Another window, or this one after a reload, reads the same draft.
  t.mock.timers.setTime(monday + 2 * hour);
  const second = house.start();
  assert.deepEqual(await editTimes(second), [monday]);
  const [entry] = (await second.files.localChanges()).found;
  const reopened = await second.files.reopenLocal(entry);
  assert.deepEqual(await editTimes(second), [monday]);

  (reopened as unknown as typeof doc).type("alias: Another edit\n");
  assert.deepEqual(await editTimes(second), [monday + 2 * hour]);
});

test("typing that comes back after a window reload keeps its time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);

  t.mock.timers.setTime(monday + 24 * hour);
  const second = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(second.files, uri);
  assert.deepEqual(await editTimes(second), [monday]);
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(second), [monday]);
});

test("typing that comes back without a time has no time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = draftHouse();
  const { uri, backup } = await typedThenReloaded(house);
  for (const [key, value] of house.state)
    if (value && typeof value === "object" && "edited" in value) {
      const { edited: _, ...rest } = value;
      house.state.set(key, rest);
    }

  const second = house.start();
  const doc = openTab(uri, backup, true);
  await recovered(second.files, uri);
  assert.deepEqual(await editTimes(second), [undefined]);
  assert.ok(await doc.save());
  assert.deepEqual(await editTimes(second), [undefined]);
});

test("a new version from Home Assistant is not an edit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: monday });
  const house = draftHouse();
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  await stored(files);
  const draft = files.lookup(uri)!;
  house.remoteEdit({ alias: "Changed elsewhere", triggers: [] });
  assert.ok(draft.receive(house.saved(), doc.getText(), false));
  await doc.revert();
  assert.equal(files.lastEdited(doc, draft), undefined);
});

test("only what somebody changed is a difference with a draft from before", async () => {
  const house = draftHouse();
  const trigger = { trigger: "state", entity_id: "light.hall", to: "on" };
  house.remoteEdit({ alias: "Hall", triggers: [trigger] });
  const { files } = house.start();
  const uri: Uri = await files.attach(home, ref, house.saved());
  const doc = await workspace.openTextDocument(uri);
  assert.match(doc.getText(), /to: "on"/);
  const before = doc.getText().replace('"on"', "on");
  doc.type(before.replace("Hall", "My edit"));

  const read = (saved: Uri) =>
    workspace.comparisons.provideTextDocumentContent(saved);
  assert.equal(read(files.comparison(uri, house.saved())), before);
  // Next to another text, it is that one that counts.
  assert.equal(
    read(files.comparison(uri, house.saved(), 'triggers: [{to: "on"}]')),
    render(house.saved().config),
  );
});

test("undoing the typing in a draft from before leaves nothing changed", async () => {
  const house = draftHouse();
  const trigger = { trigger: "state", entity_id: "light.hall", to: "on" };
  house.remoteEdit({ alias: "Hall", triggers: [trigger] });
  const { uri, backup } = await typedThenReloaded(house);
  const before = render(house.saved().config).replace('"on"', "on");

  const { files } = house.start();
  const doc = openTab(uri, before, false);
  doc.type(backup);
  await recovered(files, uri);
  await workspace.provider.readFile(uri);
  doc.back();
  assert.equal(files.lookup(uri)?.snapshot, undefined);
  assert.equal(files.lookup(uri)?.text, before);
});
