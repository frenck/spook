import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, Uri } from "vscode";

import type { Draft } from "../../../src/editor/drafts/draft.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import { attributeTarget } from "../../../src/editor/hover/attribute-link.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {};
  export class Range {
    constructor(start, end) { this.start = start; this.end = end; }
  }
  export class Hover {
    constructor(contents, range) { this.contents = contents; this.range = range; }
  }
  export class MarkdownString {
    constructor(value) { this.value = value; }
    appendText(text) { this.value += text; return this; }
    appendMarkdown(text) { this.value += text; return this; }
  }
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerAliasHover } =
  await import("../../../src/editor/why/alias-hover.ts");
hooks.deregister();

const text = `alias: Hall
actions:
  - alias: Lamp
    action: light.turn_on
`;

function fixture({ kind = "automation", isNew = false, answers = true } = {}) {
  const state = { current: true };
  const home = {
    attributeLinks: new Map<string, string>(),
    answersWhyNot: answers,
  } as HomeData;
  let provider!: {
    provideHover(
      ...args: unknown[]
    ): Promise<
      | { contents: { value: string }; range: { start: number; end: number } }
      | undefined
    >;
  };
  languages.registerHoverProvider = (
    selector: unknown,
    own: typeof provider,
  ) => {
    assert.deepEqual(selector, { scheme: "spook" });
    provider = own;
  };
  registerAliasHover(
    { subscriptions: [] } as unknown as ExtensionContext,
    (async () => ({
      data: home,
      current: () => state.current,
    })) as unknown as Parameters<typeof registerAliasHover>[1],
    () =>
      ({ kind, isNew, ref: { kind, id: kind + ".hall" } }) as unknown as Draft,
  );
  const doc = {
    uri: {} as Uri,
    getText: () => text,
    offsetAt: (position: number) => position,
    positionAt: (offset: number) => offset,
  };
  return {
    home,
    state,
    hover: (needle: string) =>
      provider.provideHover(doc, text.indexOf(needle) + 1, {}),
  };
}

test("the alias of an automation asks why it did not run", async () => {
  const h = fixture();
  const shown = await h.hover("Hall");
  assert.match(shown!.contents.value, /Why Did This Not Run\?/);
  const query = /whyNotRun\?([^)]+)/.exec(shown!.contents.value)![1];
  const [handle] = JSON.parse(decodeURIComponent(query));
  assert.equal(attributeTarget(handle, h.home), "automation.hall");
  assert.equal(
    await h.hover("Lamp"),
    undefined,
    "the alias of a step is not the automation",
  );
});

test("a script, a new automation, an older Spook and a home that left ask nothing", async () => {
  for (const options of [
    { kind: "script" },
    { isNew: true },
    { answers: false },
  ])
    assert.equal(await fixture(options).hover("Hall"), undefined);
  const h = fixture();
  h.state.current = false;
  assert.equal(await h.hover("Hall"), undefined);
});
