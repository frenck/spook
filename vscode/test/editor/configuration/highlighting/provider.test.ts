import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {
    registerDocumentSemanticTokensProvider(selector, provider) {
      return { selector, ...provider };
    }
  };
  export class SemanticTokensLegend {}
  export class SemanticTokensBuilder {
    tokens = [];
    push(...args) { this.tokens.push(args) }
    build() { return this.tokens }
  }
`);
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

function register(local?: ConfigurationFile) {
  return registerConfigurationHighlighting(local) as unknown as {
    selector: unknown;
    provideDocumentSemanticTokens(
      doc: unknown,
      token: unknown,
    ): Promise<number[][] | undefined>;
  };
}

test("managed selectors require YAML on Spook schemes", () => {
  assert.deepEqual(
    register().selector,
    [
      "spook",
      "spook-merge",
      "spook-saved",
      "spook-trace",
      "spook-run-diff",
    ].map((scheme) => ({ scheme, language: "yaml" })),
  );
});

test("local tokens require a current configuration source", async () => {
  const selector = { scheme: "file", pattern: "/home/scripts.yaml" };
  let current = false;
  const provider = register({
    selector,
    source: async () => (current ? {} : undefined),
  } as unknown as ConfigurationFile);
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
