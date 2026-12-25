import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { Draft, render } from "../../../../src/editor/drafts/draft.ts";
import type { DraftFiles } from "../../../../src/editor/workspace/draft-files.ts";

const stub = "data:text/javascript,export const workspace={}";
const { workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name === "vscode") return { shortCircuit: true, url: stub };
    return next(name, ctx);
  },
});
const { managedLinks } =
  await import("../../../../src/editor/dashboards/editing/managed-links.ts");
hooks.deregister();

const path = "/my-wall/day";
function saved(id: string, url = path) {
  return {
    id,
    key: id,
    kind: "dashboard",
    revision: "saved",
    config: { views: [{ subview: true, back_path: url }] },
  };
}
const link = render(saved("linked").config);
const other = render(saved("other", path + "light").config);

function fixture() {
  workspace.textDocuments = [];
  const home = "one";
  const copies = new Map<string, string | undefined>();
  const drafts = new Map<string, Draft>();
  const opened: string[] = [];
  const response = { files: [saved("saved")], truncated: false };
  const state = {
    current: true,
    capabilities: ["editor.search"],
    search: () => response,
    opened: (_id: string) => {},
  };
  const remote = {
    home,
    address: home,
    client: { result: state, request: async () => state.search() },
  } as unknown as Remote;
  function add(id: string, text = link, source = home) {
    const uri = { scheme: "spook", path: id, toString: () => id };
    const draft = new Draft(
      source,
      { kind: "dashboard", id },
      { key: id, snapshot: { revision: "saved", text, base: text } },
    );
    drafts.set(id, draft);
    const doc = {
      uri,
      version: 1,
      isClosed: false,
      isDirty: false,
      getText: () => text,
    };
    workspace.textDocuments.push(doc);
    return doc;
  }
  workspace.openTextDocument = async (uri: { path: string }) => {
    const id = uri.path;
    opened.push(id);
    const doc = add(id, copies.get(id));
    state.opened(id);
    return doc;
  };
  const files = {
    lookup: (uri) => drafts.get(uri.path),
    dashboardCopies: async (source, skip) => {
      assert.equal(source, home);
      return new Map([...copies].filter(([id]) => !skip.has(id)));
    },
    referenceUri: async (source, ref, key) => {
      assert.equal(source, home);
      assert.deepEqual(ref, { kind: "dashboard", id: key });
      return {
        scheme: "spook",
        path: key,
        toString: () => key,
      } as import("vscode").Uri;
    },
  } satisfies Pick<DraftFiles, "lookup" | "dashboardCopies" | "referenceUri">;
  const collect = (url = path) =>
    managedLinks(remote, url, files, () => state.current);
  return { add, collect, copies, drafts, opened, response, state };
}

test("open buffers and recovery override saved links without opening unrelated tabs", async () => {
  const { add, collect, copies, opened, response } = fixture();
  response.files.push(
    saved("my-wall"),
    saved("removed"),
    saved("local"),
    saved("near", path + "light"),
  );
  add("my-wall");
  add("foreign", link, "two");
  const removed = add("removed");
  removed.isDirty = true;
  removed.getText = () => other;
  const added = add("added", other);
  added.isDirty = true;
  added.getText = () => link;
  copies.set("local", other);
  copies.set("recovered", link.replace(path, path + "?x=1"));
  const docs = await collect();
  assert.deepEqual(docs.map((doc) => doc.uri.path).sort(), [
    "added",
    "recovered",
    "saved",
  ]);
  assert.deepEqual(opened, ["saved", "recovered"]);
  assert.equal(
    docs.find((doc) => doc.uri.path === "added"),
    added,
  );
});

test("incomplete searches or unreadable local copies cannot produce partial edits", async () => {
  for (const reason of [
    "old",
    "truncated",
    "failed",
    "unreadable",
    "invalid",
  ]) {
    const { collect, copies, response, state, opened } = fixture();
    if (reason === "old") state.capabilities = [];
    if (reason === "truncated") response.truncated = true;
    if (reason === "failed")
      state.search = () => {
        throw new Error("private");
      };
    if (reason === "unreadable") copies.set("broken", undefined);
    if (reason === "invalid") copies.set("saved", "views: [");
    await assert.rejects(collect(), /newer Spook|Could not/);
    assert.deepEqual(opened, []);
  }
});

test("a stale search cannot open additional dashboards", async () => {
  for (const reason of ["home", "version", "new", "busy", "access"]) {
    const { add, collect, drafts, state, opened, response } = fixture();
    const doc = add("editor");
    state.search = () => {
      if (reason === "home") state.current = false;
      if (reason === "version") doc.version++;
      if (reason === "new") add("another");
      if (reason === "busy") drafts.get("editor")!.busy = true;
      if (reason === "access")
        drafts.get("editor")!.accessIssue = "inaccessible";
      return response;
    };
    await assert.rejects(collect(), /changed/);
    assert.deepEqual(opened, []);
  }
});

test("verify the loaded content, identity and earlier buffers after opening", async () => {
  for (const reason of ["text", "identity", "earlier", "home"]) {
    const { add, collect, drafts, state, opened, response } = fixture();
    response.files.push(saved("next"));
    const doc = add("editor");
    state.opened = (id) => {
      if (reason === "text")
        workspace.textDocuments.at(-1).getText = () => other;
      if (reason === "identity") drafts.get(id)!.ref.id = "replacement";
      if (reason === "earlier") doc.version++;
      if (reason === "home") state.current = false;
    };
    await assert.rejects(collect(), /changed/);
    assert.deepEqual(opened, ["saved"]);
  }
});

test("an out-of-date clean editor cannot mask a saved link", async () => {
  const { add, collect, opened } = fixture();
  add("saved", other);
  await assert.rejects(collect(), /changed/);
  assert.deepEqual(opened, []);
});

test("reject unsafe paths and failed reads without exposing their details", async () => {
  const { collect, opened } = fixture();
  await assert.rejects(collect("/my-wall/day?private"), /path/);
  assert.deepEqual(opened, []);
  workspace.openTextDocument = async () => {
    throw new Error("private");
  };
  await assert.rejects(collect(), /Could not open a linked dashboard/);
});
