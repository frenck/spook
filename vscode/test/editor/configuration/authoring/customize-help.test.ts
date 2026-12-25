import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CancellationToken, TextDocument } from "vscode";

import type { HomeData } from "../../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const CompletionItemKind={}, ColorThemeKind={}, window={}, commands={}, env={}, Uri={}, workspace={isTrusted:true};
  export class CompletionItem { constructor(label){this.label=label} }
  export class Range { constructor(start,end){Object.assign(this,{start,end})} }
  export class MarkdownString {
    constructor(value){this.value=value}
    appendText(text){this.value+=text;return this}
    appendMarkdown(text){return this.appendText(text)}
  }
  export class Hover { constructor(contents,range){this.contents=[].concat(contents);this.range=range} }
`);
const { workspace, Range } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: api }
      : next(name, context);
  },
});
const { customizeHelp } =
  await import("../../../../src/editor/configuration/authoring/customize-help.ts").finally(
    () => hooks.deregister(),
  );

function fixture(source: string, area = "customize") {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const doc = {
    version: 1,
    isClosed: false,
    getText: () => text,
    positionAt: (n: number) => n,
  };
  const token = { isCancellationRequested: false };
  const state = {
    linked: true,
    source: true,
    home: true,
    lookups: 0,
    requests: 0,
    pending: () => {},
  };
  const data = {
    async entities() {
      state.requests++;
      await Promise.resolve();
      state.pending();
      return [
        { id: "light.hall", name: "Hall light", state: "on" },
        { id: "light.desk", state: "off" },
        { id: "sensor.porch", state: "20" },
      ];
    },
  };
  async function help(hover = false) {
    return customizeHelp(
      doc as unknown as TextDocument,
      offset,
      area,
      token as CancellationToken,
      async () => {
        state.lookups++;
        if (state.linked)
          return {
            data: data as unknown as HomeData,
            current: () => state.home,
          };
      },
      () => state.source,
      hover,
    );
  }
  return { help, state, doc, token };
}

test("complete and hover linked entity keys inside quotes, preserving siblings", async () => {
  const prefix = "homeassistant:\n  customize:\n    light.desk: {}\n    '";
  const { help } = fixture(prefix + "light.h⌖all': {}", "root");
  const items = await help();
  assert.ok(Array.isArray(items));
  assert.deepEqual(items.map((item) => item.label).sort(), [
    "light.hall",
    "sensor.porch",
  ]);
  const hall = items.find((item) => item.label === "light.hall")!;
  const range = new Range(prefix.length, prefix.length + "light.hall".length);
  assert.deepEqual(hall.range, range);
  assert.equal(hall.insertText, "light.hall");
  assert.match(hall.detail!, /Hall light/);
  const hover = await help(true);
  assert.ok(hover && !Array.isArray(hover));
  assert.deepEqual(hover.range, range);
  assert.match(JSON.stringify(hover.contents), /Hall light/);
});

test("domain completions and hover report the connected entity count", async () => {
  const { help } = fixture('"lig⌖ht": {}', "customize_domain");
  const items = await help();
  assert.ok(Array.isArray(items));
  assert.equal(
    items.find((item) => item.label === "light")?.detail,
    "2 entities",
  );
  assert.equal(
    items.find((item) => item.label === "sensor")?.detail,
    "1 entity",
  );
  const hover = await help(true);
  assert.ok(hover && !Array.isArray(hover));
  assert.match(JSON.stringify(hover.contents), /2 entities/);
});

test("unrelated and untrusted positions never look up the home", async () => {
  for (const f of [
    fixture("light.hall:\n  icon: mdi:⌖lamp"),
    fixture("light.h⌖all: {}", "customize_glob"),
    fixture("script:\n  customize:\n    light.h⌖all: {}", "root"),
  ]) {
    assert.equal(await f.help(), undefined);
    assert.equal(f.state.lookups, 0);
  }
  const { state, help } = fixture("light.h⌖all: {}");
  workspace.isTrusted = false;
  try {
    assert.equal(await help(), undefined);
    assert.equal(state.lookups, 0);
  } finally {
    workspace.isTrusted = true;
  }
  state.linked = false;
  assert.equal(await help(), undefined);
  assert.equal(state.requests, 0);
});

test("discard late replies on loss of trust, cancellation, edits or a changed source or home", async () => {
  for (const hover of [false, true]) {
    const { state, doc, token, help } = fixture("light.h⌖all: {}");
    for (const change of [
      () => {
        workspace.isTrusted = false;
      },
      () => {
        token.isCancellationRequested = true;
      },
      () => {
        doc.version++;
      },
      () => {
        doc.isClosed = true;
      },
      () => {
        state.source = false;
      },
      () => {
        state.home = false;
      },
    ]) {
      state.pending = change;
      const before = state.requests;
      try {
        assert.equal(await help(hover), undefined);
        assert.equal(state.requests, before + 1);
      } finally {
        workspace.isTrusted = true;
        token.isCancellationRequested = false;
        doc.isClosed = false;
        state.source = state.home = true;
      }
    }
  }
});

test("start an indented attribute block only on a fresh line", async () => {
  for (const [suffix, expected] of [
    ["\r\n", "light.hall:\n      "],
    [" # note", "light.hall:"],
  ]) {
    const { help } = fixture(
      "homeassistant:\r\n  customize:\r\n    light.h⌖" + suffix,
      "root",
    );
    const items = await help();
    assert.ok(Array.isArray(items));
    const hall = items.find((item) => item.label === "light.hall")!;
    assert.equal(hall.insertText, expected);
    assert.equal(!!hall.keepWhitespace, suffix === "\r\n");
    assert.equal(!!hall.command, suffix === "\r\n");
  }
});

test("indents the attributes of an entity on a blank first line", async () => {
  const items = await fixture("⌖\n").help();
  assert.ok(Array.isArray(items));
  const hall = items.find((item) => item.label === "light.hall")!;
  assert.equal(hall.insertText, "light.hall:\n  ");
});
