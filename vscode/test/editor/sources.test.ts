import assert from "node:assert/strict";
import test from "node:test";

import { fakeDocument } from "../document.ts";
import { fakeVscode } from "../fake-vscode.ts";

fakeVscode({});
const { draftSources, templateSources } =
  await import("../../src/editor/sources.ts");

const opened = (scheme: string, path: string, text = "text") =>
  fakeDocument(text, { uri: { scheme, path } });

// One window with one home. A test changes what it knows.
function editor() {
  const known: any = { draft: { kind: "automation" }, data: { name: "house" } };
  const linked = {
    at: async (_: unknown, offset: number) => ({ text: "a file", offset }),
    template: async () => ({ text: "a template file", jinja: true }),
  } as any;
  const drafts = draftSources(
    { current: () => known.remote, dataFor: () => known.data },
    () => known.draft,
    linked,
  );
  const templates = templateSources({
    data: () => known.data,
    resolveSource: drafts.resolveSource,
    linked,
    samplesOf: () => ({ trigger: "sun" }) as any,
  });
  return { known, ...drafts, ...templates };
}

test("a draft counts until its text, its home or a script changes", async () => {
  const changes: Record<
    string,
    (window: ReturnType<typeof editor>, doc: any) => void
  > = {
    "a letter more": (_, doc) => doc.version++,
    "a closed editor": (_, doc) => (doc.isClosed = true),
    "another home": ({ known }) => (known.data = { name: "cabin" }),
    "another draft at the same address": ({ known }) => (known.draft = {}),
    "a script with other fields": ({ scriptsChanged }) => scriptsChanged(),
  };
  for (const [name, change] of Object.entries(changes)) {
    const window = editor();
    const doc = opened("spook", "/hall.yaml", "alias: Hall");
    const source: any = await window.resolveSource(doc, 0);
    assert.equal(source.text, "alias: Hall");
    assert.equal(source.kind, "automation");
    assert.equal(source.data, window.known.data);
    assert.ok(source.current(), name);

    change(window, doc);
    assert.ok(!source.current(), name);
  }
});

test("a draft that is gone has no source, and a file asks its folder", async () => {
  const { known, resolveSource } = editor();
  known.draft = undefined;
  assert.equal(
    await resolveSource(opened("spook", "/hall.yaml"), 0),
    undefined,
  );
  assert.deepEqual(await resolveSource(opened("file", "/hall.yaml"), 7), {
    text: "a file",
    offset: 7,
  });
});

test("only what knows templates gets to see one without YAML around it", async () => {
  const { known, resolveSource, resolveScratch, resolveTemplate } = editor();
  const template = opened("file", "/custom_templates/hall.jinja");
  assert.equal((await resolveTemplate(template, 0))?.text, "a template file");
  assert.equal((await resolveScratch(template, 0))?.text, "a file");

  // A scratch ends in .jinja too. It works with the home that is connected.
  const scratch = opened(
    "spook-scratch",
    "/Template Scratchpad/Scratch.jinja",
    "{{ 1 }}",
  );
  assert.equal((await resolveSource(scratch, 0))?.text, "a file");
  for (const resolve of [resolveScratch, resolveTemplate]) {
    const source: any = await resolve(scratch, 0);
    assert.equal(source.text, "{{ 1 }}");
    assert.equal(source.data, known.data);
    assert.deepEqual(source.samples, { trigger: "sun" });
    assert.ok(source.current());
  }

  const source: any = await resolveTemplate(scratch, 0);
  known.data = undefined;
  assert.ok(!source.current(), "The home it was about is gone");
});
