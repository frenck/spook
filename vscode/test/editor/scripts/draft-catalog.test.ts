import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument, Uri } from "vscode";

import { Draft } from "../../../src/editor/drafts/draft.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { draftCatalog } from "../../../src/editor/scripts/draft-catalog.ts";
import { scriptIdentities } from "../../../src/editor/scripts/identities.ts";

const home = "https://one.test";
const identity = {
  entity_id: "script.renamed",
  script_key: "greet",
  ownership: "managed",
};
const edited = "fields: {guest: {required: true}}\nsequence: []";
const stored = { name: "Greet", fields: { person: { name: "Person" } } };

function setup() {
  const documents: TextDocument[] = [];
  const drafts = new Map<Uri, Draft>();
  function open(address = home) {
    const draft = new Draft(
      address,
      { kind: "script", id: identity.entity_id },
      {
        key: identity.script_key,
        config: { fields: { person: {} }, sequence: [] },
        ownership: "managed",
        revision: "A",
      },
    );
    const doc = {
      uri: { scheme: "spook" } as Uri,
      version: 1,
      isClosed: false,
      text: edited,
      getText() {
        return this.text;
      },
    };
    documents.push(doc as unknown as TextDocument);
    drafts.set(doc.uri, draft);
    return { doc, draft };
  }
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      return { script: { greet: stored } } as T;
    },
  });
  const rows = [identity];
  data.scripts = async () => scriptIdentities(rows);
  const local = draftCatalog(
    data,
    home,
    () => documents,
    (uri) => drafts.get(uri),
  );
  return { data, local, rows, open, drafts };
}

test("current buffer fields override only the direct action of the renamed script on this home", async () => {
  const { data, local, open } = setup();
  const saved = await data.actions();
  open("https://two.test");
  assert.equal(await local.actions(), saved);
  const { doc, draft } = open();
  draft.text = "sequence: []\nfields: {staged: {}}";
  const result = await local.actions();
  assert.deepEqual(result.services, {
    script: { greet: { name: "Greet", fields: { guest: { required: true } } } },
  });
  assert.deepEqual(result.draftScripts, new Set(["script.greet"]));
  const missing = new Map([["script.greet", new Set(["person"])]]);
  assert.deepEqual(result.removedScriptFields, missing);
  assert.equal((await data.actions()).removedScriptFields, undefined);
  assert.deepEqual((await data.actions()).services, {
    script: { greet: stored },
  });
  doc.version++;
  doc.text = "sequence: []";
  const removed = await local.actions();
  assert.deepEqual(removed.services, {
    script: { greet: { name: "Greet", fields: {} } },
  });
  assert.ok(removed.draftScripts?.has("script.greet"));
  assert.deepEqual(removed.removedScriptFields, missing);
  doc.isClosed = true;
  assert.equal(await local.actions(), saved);
});

test("unchanged declarations and unsafe edits preserve the server metadata", async () => {
  const { data, local, open } = setup();
  const saved = await data.actions();
  const { doc, draft } = open();
  for (const text of [
    draft.original!,
    "sequence: [{delay: 1}]\nfields: {person: {}}",
    "sequence: [",
    "sequence: []\nfields:",
    "sequence: []\nfields: {guest: {}, guest: {}}",
    "sequence: []\nfield: {guest: {}}",
    "sequence: []\nfields: {guest: {name: !secret name}}",
  ]) {
    doc.version++;
    doc.text = text;
    assert.equal(await local.actions(), saved);
  }
});

test("only report removals confirmed by both the draft baseline and current service fields", async () => {
  const { local, open } = setup();
  const { doc, draft } = open();
  assert.ok((await local.actions()).removedScriptFields?.has("script.greet"));
  // The text and version are unchanged, but the original has moved on.
  draft.reset({
    key: identity.script_key,
    config: { fields: { former: {} }, sequence: [] },
    ownership: "managed",
    revision: "B",
  });
  const result = await local.actions();
  assert.ok(result.draftScripts?.has("script.greet"));
  assert.equal(result.removedScriptFields, undefined);
  doc.text = "sequence: []\nfields: {former: {required: true}}";
  doc.version++;
  assert.equal((await local.actions()).removedScriptFields, undefined);
});

test("duplicate buffers, inaccessible scripts and ambiguous or mismatched identities fall back", async () => {
  const { data, local, open, rows } = setup();
  const saved = await data.actions();
  const { draft } = open();
  const duplicate = open();
  assert.equal(await local.actions(), saved);
  duplicate.doc.isClosed = true;
  draft.accessIssue = "inaccessible";
  assert.equal(await local.actions(), saved);
  draft.accessIssue = undefined;
  rows.push({ ...identity, entity_id: "script.other" });
  assert.equal(await local.actions(), saved);
  rows.shift();
  assert.equal(await local.actions(), saved);
  rows.length = 0;
  assert.equal(await local.actions(), saved);
});

test("closing or replacing the draft during ownership lookup discards the overlay", async () => {
  for (const close of [true, false]) {
    const { data, local, open, drafts } = setup();
    const saved = await data.actions();
    const { doc } = open();
    data.scripts = async () => {
      if (close) doc.isClosed = true;
      else drafts.delete(doc.uri);
      return scriptIdentities([identity]);
    };
    assert.equal(await local.actions(), saved);
  }
});

test("failed ownership reads leave saved fields available", async () => {
  const { data, local, open } = setup();
  open();
  data.scripts = async () => {
    throw new Error("Disconnected");
  };
  assert.equal(await local.actions(), await data.actions());
});
