import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export class Disposable {
    constructor(dispose){ this.dispose=dispose }
    static from(...items) { return new Disposable(()=>items.forEach(item=>item.dispose())) }
  }
  export const providers = new Set();
  export const listeners = new Set();
  export const workspace = {
    enabled: undefined,
    getConfiguration(section){
      return { get(key, fallback){
        if(section+"."+key!=="spook.templates.semanticHighlighting") throw Error("Unexpected setting");
        return workspace.enabled ?? fallback;
      } };
    },
    onDidChangeConfiguration(listener){
      listeners.add(listener);
      return new Disposable(()=>listeners.delete(listener));
    },
    set(enabled, name="spook.templates.semanticHighlighting"){
      this.enabled=enabled;
      for(const listener of listeners) listener({affectsConfiguration:setting=>setting===name});
    }
  };
  export const languages = {
    registerDocumentSemanticTokensProvider(selector, provider) {
      const entry={ selector, ...provider };
      providers.add(entry);
      return new Disposable(()=>providers.delete(entry));
    }
  };
  export class SemanticTokensLegend {}
  export class SemanticTokensBuilder {
    tokens = [];
    push(...args) { this.tokens.push(args) }
    build() { return this.tokens }
  }
`);
const { providers, workspace, listeners } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, ctx);
  },
});
const { registerConfigurationHighlighting } =
  await import("../../../../src/editor/configuration/highlighting/provider.ts");
hooks.deregister();

function registered() {
  return [...providers][0] as {
    selector: unknown;
    provideDocumentSemanticTokens(
      doc: unknown,
      token: unknown,
    ): Promise<number[][] | undefined>;
  };
}

test("managed selectors require YAML on Spook schemes", (t) => {
  const disposable = registerConfigurationHighlighting();
  t.after(() => disposable.dispose());
  assert.deepEqual(
    registered().selector,
    [
      "spook",
      "spook-merge",
      "spook-saved",
      "spook-trace",
      "spook-run-diff",
    ].flatMap((scheme) =>
      ["yaml", "spook-yaml"].map((language) => ({ scheme, language })),
    ),
  );
});

test("local tokens require a current configuration source", async (t) => {
  const selector = { scheme: "file", pattern: "/home/scripts.yaml" };
  let current = false;
  const disposable = registerConfigurationHighlighting({
    selector,
    source: async () =>
      current
        ? { data: { area: () => "root", domain: () => undefined } }
        : undefined,
  } as unknown as ConfigurationFile);
  t.after(() => disposable.dispose());
  const provider = registered();
  assert.equal(provider.selector, selector);
  const doc = {
    getText: () => 'a: "{{ ok }}"',
    positionAt: (character: number) => ({ line: 0, character }),
    version: 1,
  };
  const read = provider.provideDocumentSemanticTokens;
  assert.equal(await read(doc, {}), undefined);
  current = true;
  assert.equal(await read(doc, { isCancellationRequested: true }), undefined);
  assert.deepEqual(
    (await read(doc, {}))?.map((t) => t.slice(0, 3)),
    [
      [0, 4, 2],
      [0, 7, 2],
      [0, 10, 2],
    ],
  );
});

test("the setting releases both providers and re-enables each once without reloading", () => {
  workspace.set(false);
  const managed = registerConfigurationHighlighting();
  const local = registerConfigurationHighlighting({
    selector: { scheme: "file" },
  } as ConfigurationFile);
  try {
    assert.equal(providers.size, 0);
    workspace.set(true, "spook.templates.preview");
    assert.equal(providers.size, 0);
    workspace.set(true);
    workspace.set(true);
    assert.equal(providers.size, 2);
    workspace.set(false);
    assert.equal(providers.size, 0);
    local.dispose();
    workspace.set(true);
    assert.equal(providers.size, 1);
    assert.ok(Array.isArray(registered().selector));
  } finally {
    managed.dispose();
    local.dispose();
    workspace.set(undefined);
  }
  assert.equal(listeners.size, 0);
  assert.equal(providers.size, 0);
});

test("disabling highlighting during a local project read discards old tokens even after re-enabling", async (t) => {
  const disposable = registerConfigurationHighlighting({
    selector: { scheme: "file" },
    async source() {
      workspace.set(false);
      workspace.set(true);
      return {};
    },
  } as unknown as ConfigurationFile);
  t.after(() => {
    disposable.dispose();
    workspace.set(undefined);
  });
  const previous = registered();
  const doc = {
    version: 1,
    getText: () => assert.fail("Should not scan a stale document"),
  };
  assert.equal(
    await previous.provideDocumentSemanticTokens(doc, {}),
    undefined,
  );
  assert.notEqual(registered(), previous);
  assert.equal(providers.size, 1);
});
