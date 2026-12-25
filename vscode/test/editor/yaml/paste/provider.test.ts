import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ResolveSource } from "../../../../src/editor/completion/source.ts";
import type { Edit } from "../../../../src/editor/yaml/spans.ts";
import type { OwnChanges } from "../../../../src/editor/yaml/typing/own-changes.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {};
  export const workspace = {getConfiguration: () => ({get: () => true})};
  export const DocumentDropOrPasteEditKind = {
    Empty: {append: () => ({contains: () => true})},
  };
  export class DocumentPasteEdit {}
  export class Range {}
  export class WorkspaceEdit {
    replace(uri, range, text) {this.text = text}
  }
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerYamlPaste } =
  await import("../../../../src/editor/yaml/paste/provider.ts");
hooks.deregister();

test("pasting again where somebody undid it leaves the text as it is", async () => {
  const text = "alias: Hall\nactions:\n  ";
  const doc = {
    uri: { scheme: "spook" },
    version: 1,
    offsetAt: Number,
    positionAt: Number,
  };
  const resolve: ResolveSource = async () => ({
    text,
    start: 0,
    kind: "automation",
    current: () => true,
  });
  const offers: Edit[] = [];
  let undone = false;
  const own = {
    undone: () => undone,
    offerPaste: (_: unknown, edit: Edit) => offers.push(edit),
  } as unknown as OwnChanges;
  let provider!: {
    provideDocumentPasteEdits(...args: unknown[]): Promise<unknown[]>;
  };
  languages.registerDocumentPasteEditProvider = (
    _: unknown,
    registered: typeof provider,
  ) => {
    provider = registered;
  };
  registerYamlPaste(resolve, own);
  const paste = () =>
    provider.provideDocumentPasteEdits(
      doc,
      [{ start: text.length, end: text.length }],
      { get: () => ({ asString: async () => "action: light.turn_on" }) },
      {},
      {},
    );

  assert.equal((await paste()).length, 1);
  assert.equal(offers.length, 1);
  assert.match(offers[0].text, /- action: light\.turn_on/);

  undone = true;
  assert.equal(await paste(), undefined);
  assert.equal(offers.length, 1);
});
