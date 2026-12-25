import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ConfigurationFile } from "../../../src/editor/configuration/file-providers.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace = {
    onDidChangeConfiguration(fn) {
      this.change = fn;
      return {dispose:()=>delete this.change};
    }
  };
  export const languages = {
    registrations: new Set(),
    registerColorProvider(selector, provider) {
      this.selector = selector;
      this.provider = provider;
      const registration = {dispose:()=>this.registrations.delete(registration)};
      this.registrations.add(registration);
      return registration;
    }
  };
  export class Color {
    constructor(red, green, blue, alpha) { Object.assign(this, {red, green, blue, alpha}); }
  }
  export class ColorInformation {
    constructor(range, color) { Object.assign(this, {range, color}); }
  }
  export class ColorPresentation {
    constructor(label) { this.label = label; }
  }
  export class Range {
    constructor(start, end) { Object.assign(this, {start, end}); }
  }
  export const TextEdit = { replace: (range, newText) => ({range, newText}) };
`);
const { languages, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { registerColors } =
  await import("../../../src/editor/yaml/colors.ts").finally(() =>
    hooks.deregister(),
  );

const theme = "Night:\r\n  primary-color: '#ABC' # keep\r\n";
type Span = { start: number; end: number };
type Swatch = {
  range: Span;
  color: { red: number; green: number; blue: number; alpha: number };
};

function fixture(text = theme, managed = false) {
  const path = "includes/appearance.yaml";
  const doc = {
    uri: { scheme: managed ? "spook" : "file" },
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (offset: number) => offset,
    offsetAt: (position: number) => position,
  };
  const token = { isCancellationRequested: false };
  const state = {
    area: "themes",
    current: true,
    enabled: undefined as boolean | undefined,
    reads: 0,
  };
  workspace.getConfiguration = (section: string, uri: unknown) => {
    assert.equal(section, "spook.colors");
    assert.equal(uri, doc.uri);
    return {
      get(key: string, fallback: boolean) {
        assert.equal(key, "preview");
        return state.enabled ?? fallback;
      },
    };
  };
  const selector = { scheme: "file", pattern: path };
  const local = {
    doc,
    selector,
    async source(target: unknown) {
      assert.equal(target, doc);
      state.reads++;
      return {
        path,
        data: {
          area(file: string) {
            assert.equal(file, path);
            return state.area;
          },
        },
        current: () => state.current,
      };
    },
  } as unknown as ConfigurationFile;
  const registration = registerColors(managed ? undefined : local);
  assert.deepEqual(
    languages.selector,
    managed ? { scheme: "spook" } : selector,
  );

  return {
    doc,
    state,
    registration,
    token,
    colors: (): Promise<Swatch[]> =>
      languages.provider.provideDocumentColors(doc, token),
    edits: (
      range: Span,
      alpha = 1,
    ): Promise<{ textEdit: { range: Span; newText: string } }[]> =>
      languages.provider.provideColorPresentations(
        { red: 0, green: 1, blue: 170 / 255, alpha },
        { document: doc, range },
        token,
      ),
  };
}

test("theme colors follow the current include area even when the editor version stays fixed", async () => {
  const h = fixture();
  h.state.area = "script";
  assert.deepEqual(await h.colors(), []);
  h.state.area = "themes";
  const [hex] = await h.colors();
  assert.ok(hex, "expected a theme hex swatch");
  assert.equal(hex.color.red, 170 / 255);
  assert.equal(hex.color.green, 187 / 255);
  assert.equal(hex.color.blue, 204 / 255);
  assert.equal(theme.slice(hex.range.start, hex.range.end), "'#ABC'");
  assert.deepEqual((await h.edits(hex.range))[0].textEdit, {
    range: hex.range,
    newText: "'#0FA'",
  });
  h.state.area = "script";
  assert.deepEqual(await h.edits(hex.range), []);
  assert.deepEqual(await h.colors(), []);
  assert.equal(h.doc.version, 1);
});

test("editing RGB in a theme preserves the original rgba alpha, separators, quotes and comment", async () => {
  const text = 'Night:\n  primary-color: "rgba(10,  20, 30, 0.35)" # keep\n';
  const h = fixture(text);
  const [rgba] = await h.colors();
  assert.ok(rgba, "expected a theme rgba swatch");
  assert.equal(rgba.color.alpha, 0.35);
  const [{ textEdit }] = await h.edits(rgba.range, rgba.color.alpha);
  assert.deepEqual(textEdit.range, rgba.range);
  const updated =
    text.slice(0, textEdit.range.start) +
    textEdit.newText +
    text.slice(textEdit.range.end);
  assert.equal(updated, text.replace("10,  20, 30", "0,  255, 170"));
});

test("cached swatches and edits are discarded when the project or document changes during lookup", async () => {
  for (const change of [
    "source",
    "version",
    "closed",
    "cancelled",
    "disabled",
  ]) {
    const h = fixture("color: '#abc'");
    const [swatch] = await h.colors();
    const colors = h.colors();
    const edits = h.edits(swatch.range);
    if (change === "source") h.state.current = false;
    if (change === "version") h.doc.version++;
    if (change === "disabled") h.state.enabled = false;
    if (change === "closed") h.doc.isClosed = true;
    if (change === "cancelled") h.token.isCancellationRequested = true;
    assert.deepEqual(await colors, [], change);
    assert.deepEqual(await edits, [], change);
  }
});

test("managed YAML keeps ordinary color support without interpreting theme variables", async () => {
  const text = theme + "  color: '#123'\r\n";
  const colors = await fixture(text, true).colors();
  assert.deepEqual(
    colors.map(({ range }) => text.slice(range.start, range.end)),
    ["'#123'"],
  );
});

test("turning off previews clears only Spook's swatches and edits without further project lookups", async () => {
  for (const managed of [false, true]) {
    const others = [...languages.registrations];
    const h = fixture("color: '#abc'", managed);
    const [swatch] = await h.colors();
    const before = [...languages.registrations].at(-1);
    const reads = h.state.reads;
    const change = () =>
      workspace.change({
        affectsConfiguration: (key: string) => key === "spook.colors.preview",
      });
    h.state.enabled = false;
    change();
    assert.equal(languages.registrations.has(before), false);
    assert.deepEqual(await h.colors(), []);
    assert.deepEqual(await h.edits(swatch.range), []);
    assert.equal(h.state.reads, reads);
    h.state.enabled = true;
    change();
    assert.deepEqual(await h.colors(), [swatch]);
    h.registration.dispose();
    assert.equal(workspace.change, undefined);
    assert.deepEqual([...languages.registrations], others);
  }
});
