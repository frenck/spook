import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { Uri } from "vscode";

import type { Draft } from "../../../../src/editor/drafts/draft.ts";
import {
  type Candidate,
  proposals,
} from "../../../../src/editor/targets/refactor/changes.ts";
import { appliedText } from "../../../../src/editor/targets/text-edits.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const workspace={};
 export class Range {constructor(start,end){Object.assign(this,{start,end});}}
 export class WorkspaceEdit {
   edits=[];
   replace(uri,range,text){this.edits.push({uri,range,text});}
 }
`);
const { workspace } = await import(api);
const hooks = registerHooks({
  resolve(id, context, next) {
    return id === "vscode"
      ? { url: api, shortCircuit: true }
      : next(id, context);
  },
});
const { applyChanges } =
  await import("../../../../src/editor/targets/refactor/apply.ts");
hooks.deregister();

const ref = { kind: "entity", id: "light.old", start: 0, end: 9 } as const;
const text =
  "sequence:\n  - action: light.turn_on\n    target:\n      entity_id: light.old # light.old\n";
async function fixture() {
  const documents = new Map<
    Uri,
    {
      uri: Uri;
      version: number;
      getText: () => string;
      positionAt: (i: number) => number;
    }
  >();
  const edits: unknown[][] = [];
  let active = true;
  const candidates: Candidate[] = ["hall", "study"].map((key) => {
    const uri = { toString: () => key } as Uri;
    documents.set(uri, {
      uri,
      version: 1,
      getText: () => text,
      positionAt: (i: number) => i,
    });
    return {
      uri,
      label: key,
      description: "script",
      current: () => active,
      kind: "script",
      text,
      managed: { ref: { kind: "script", id: "script." + key }, key, text },
    };
  });
  const result = await proposals(candidates, ref, "light.new", () => false);
  assert.ok(result);
  workspace.openTextDocument = async (uri: Uri) => documents.get(uri);
  workspace.applyEdit = async (edit: { edits: unknown[] }) => {
    edits.push(edit.edits);
    return true;
  };
  const state: Pick<Draft, "accessIssue"> = {};
  const run = (verify = async () => true, home = "test") =>
    applyChanges(
      result.files,
      "test",
      (uri) =>
        ({
          key: uri.toString(),
          kind: "script",
          home,
          ...(uri.toString() === "study" && state),
        }) as Draft,
      () => active,
      verify,
    );
  return {
    result,
    state,
    edits,
    run,
    first: documents.get(candidates[0].uri)!,
    disconnect: () => {
      active = false;
    },
  };
}
test("a single text edit applies only selected replacement spans and matches the diff", async () => {
  const { result, edits, run } = await fixture();
  assert.equal(
    appliedText(result.files[0].text, result.files[0].changes),
    text.replace("light.old", "light.new"),
  );
  await run();
  assert.equal(edits.length, 1);
  assert.equal(edits[0].length, 2);
});
test("reject every file together if a document, home or registry changes during review", async () => {
  for (const scenario of [
    "version",
    "text",
    "home",
    "disconnect",
    "registry",
  ]) {
    const { first, edits, run, disconnect } = await fixture();
    await assert.rejects(
      run(
        async () => {
          if (scenario === "version") first.version++;
          if (scenario === "text") first.getText = () => text + "# changed";
          if (scenario === "disconnect") disconnect();
          return scenario !== "registry";
        },
        scenario === "home" ? "other" : "test",
      ),
      /review/i,
    );
    assert.deepEqual(edits, []);
  }
});

test("an unavailable second draft aborts the entire reviewed edit", async () => {
  for (const reason of ["inaccessible", "replaced"] as const) {
    const { state, run, edits } = await fixture();
    await assert.rejects(
      run(async () => {
        state.accessIssue = reason;
        return true;
      }),
      /review/i,
    );
    assert.deepEqual(edits, []);
  }
});
