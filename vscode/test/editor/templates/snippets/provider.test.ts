import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { DocumentKind } from "../../../../src/editor/drafts/draft.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const languages={registerCompletionItemProvider(selector,provider){this.provider=provider;return {dispose(){}}}};
 export class CompletionItem {constructor(label,kind){this.label=label;this.kind=kind}}
 export const CompletionItemKind={Snippet:27};
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class SnippetString {constructor(value){this.value=value}}
`);
const { languages } = await import(api);
const hooks = registerHooks({
  resolve(id, context, next) {
    return id === "vscode"
      ? { url: api, shortCircuit: true }
      : next(id, context);
  },
});
const { registerTemplateSnippets } =
  await import("../../../../src/editor/templates/snippets/provider.ts");
hooks.deregister();

type Item = {
  filterText: string;
  keepWhitespace: boolean;
  range: { start: { offset: number }; end: { offset: number } };
  insertText: { value: string };
};

async function suggestions(
  source: string,
  kind: DocumentKind | "other" = "script",
  current = true,
  cancelled = false,
): Promise<Item[]> {
  const prefix = "script:\r\n  room:\r\n";
  const offset = source.indexOf("⌖") + prefix.length;
  const text = source.replace("⌖", "");
  const full = prefix + text;
  const start = full.lastIndexOf("\n", offset - 1) + 1;
  const position = { offset, character: offset - start };
  const doc = {
    uri: { path: "/config/scripts.yaml" },
    lineAt: () => ({ text: full.slice(start).split(/\r?\n/)[0] }),
    offsetAt: () => offset,
    positionAt: (offset: number) => ({ offset }),
  };
  const disposable = registerTemplateSnippets(async () => ({
    kind: kind === "other" ? undefined : kind,
    start: prefix.length,
    text,
    current: () => current,
  }));
  try {
    return (
      (await languages.provider.provideCompletionItems(doc, position, {
        isCancellationRequested: cancelled,
      })) ?? []
    );
  } finally {
    disposable.dispose();
  }
}

test("Ctrl+Space offers six complete Jinja snippets inside an empty literal block", async () => {
  const items = await suggestions(
    "sequence:\n  - action: notify.send_message\n    data:\n      message: |-\n        ⌖",
  );
  assert.deepEqual(
    items.map((item) => item.filterText),
    ["if", "ifelse", "for", "set", "expression", "comment"],
  );
  assert.ok(
    items.every(
      (item) =>
        item.keepWhitespace &&
        item.insertText.value.endsWith("$0") &&
        item.insertText.value.includes("${1:"),
    ),
  );
  assert.equal(
    items[2].insertText.value,
    "{% for ${1:item} in ${2:items} %}\n          {{ $1 }}\n        {% endfor %}$0",
  );
  assert.equal(items[4].insertText.value, "{{ ${1:value} }}$0");
  assert.equal(items[5].insertText.value, "{# ${1:comment} #}$0");
});

test("replace the prefix only and preserve the linked automation's indentation and CRLF", async () => {
  const text =
    "    conditions:\r\n      - condition: template\r\n        value_template: >- # template\r\n          ife⌖\r\n    actions: []";
  const [item] = await suggestions(text, "automation");
  assert.equal(item.filterText, "ifelse");
  assert.equal(item.range.end.offset - item.range.start.offset, 3);
  assert.equal(
    item.range.end.offset,
    "script:\r\n  room:\r\n".length + text.indexOf("⌖"),
  );
  assert.equal(
    item.insertText.value,
    "{% if ${1:condition} %}\r\n            ${2:yes}\r\n          {% else %}\r\n            ${3:no}\r\n          {% endif %}$0",
  );
});

test("allow nested snippets after complete tags with quoted delimiters", async () => {
  const source = `variables:
  result: |-
    {% raw %}{{ {% endraw %}
    {# comment #}
    {% if check('}}', '%}') %}
      se⌖
    {% endif %}`;
  assert.deepEqual(
    (await suggestions(source)).map((item) => item.filterText),
    ["set"],
  );
});

test("skip Jinja interiors, unrelated positions, stale sources and cancelled requests", async () => {
  const base = "sequence:\n  - wait_template: >\n      ";
  for (const opener of [
    "{{ helper(",
    "{% if",
    "{# comment",
    "{%- raw -%}",
    "{{ '}}' ~",
    "{% if '%}' and",
  ])
    assert.deepEqual(
      await suggestions(base + opener + "\n      if⌖"),
      [],
      opener,
    );
  for (const text of [
    "description: |-\n  if⌖",
    "sequence:\n  - delay: if⌖",
    "sequence:\n  - wait_template: >\n  if⌖",
    "sequence:\n  - wait_template: 'hello\n      if⌖'",
    base + "if⌖ tail",
    base + "text if⌖",
    base + "other⌖",
    "use_blueprint: {}\n" + base + "if⌖",
  ])
    assert.deepEqual(await suggestions(text), [], text);
  const line = base + "if⌖";
  assert.deepEqual(await suggestions(line, "dashboard"), []);
  assert.deepEqual(await suggestions(line, "other"), []);
  assert.deepEqual(await suggestions(line, "script", false), []);
  assert.deepEqual(await suggestions(line, "script", true, true), []);
});
