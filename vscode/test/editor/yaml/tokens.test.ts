import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import yaml, { isScalar, LineCounter, parseDocument } from "yaml";

import { fakeModule, fakeVscode } from "../../fake-vscode.ts";

// How many characters were read for real, instead of taken from before.
let characters = 0;
fakeVscode();
fakeModule("yaml", {
  ...yaml,
  Lexer: class extends yaml.Lexer {
    override *lex(text: string, incomplete?: boolean) {
      characters += text.length;
      yield* super.lex(text, incomplete);
    }
  },
});

const { parseRaw, parseWith, parseYaml } =
  await import("../../../src/editor/yaml/parse.ts");
const { forgetTokens, tokensOf } =
  await import("../../../src/editor/yaml/tokens.ts");
const { parseTyped, placeholders } =
  await import("../../../src/editor/configuration/tags.ts");
const { parseDraft } = await import("../../../src/editor/drafts/draft.ts");

const script = (actions: number) =>
  "sequence:\n" + "  - action: light.turn_on\n".repeat(actions);

beforeEach(() => {
  forgetTokens();
  characters = 0;
});

function freeze(value: unknown) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  Object.values(value).forEach(freeze);
}

test("a text is read once, however many ways it is looked at", () => {
  for (const actions of [100, 1000]) {
    const text = script(actions);
    characters = 0;

    parseYaml(text);
    parseYaml(text, { customTags: placeholders });
    parseRaw(text);
    parseTyped(text);
    parseDraft(text, "script");

    assert.equal(characters, text.length);
  }
});

test("every reader has a tree of its own, made in its own way", () => {
  const text = script(100) + "  - delay: 010\n  - event: !input name\n";
  const first = parseYaml(text);
  const last = (doc: ReturnType<typeof parseYaml>) =>
    doc.getIn(["sequence", 100, "delay"]);

  first.setIn(["sequence", 100, "delay"], "changed");

  assert.equal(last(parseYaml(text)), 10);
  assert.equal(last(parseTyped(text) as typeof first), 8);
  assert.equal(last(parseRaw(text) as typeof first), "010");
  assert.equal(parseYaml(text).warnings.length, 1);
  assert.equal(
    parseYaml(text, { customTags: placeholders }).warnings.length,
    0,
  );
});

test("a tree is the one that the package makes, and leaves the tokens alone", () => {
  const long = "# " + "-".repeat(1000) + "\n";
  const texts = [
    "",
    "a: 1\r\nb: [1, {c: d}]\r\n",
    "%YAML 1.1\n---\n# Before\na: yes # Behind\n...\n",
    "a: &x\n  - b\nc: *x\nd: |\n  text\n\n  more\n",
    "a: 1\na: 2\n",
    "a: [1\nb: }",
    "a:\n\t- b\n",
    "a: 1\n---\nb: 2\n",
    "- !input name\n- !!int 5\n",
  ];
  for (const text of texts.flatMap((text) => [text, long + text]))
    for (const options of [
      {},
      { stringKeys: true },
      { version: "1.1" as const },
    ]) {
      const lines = new LineCounter();
      const expected = parseDocument(text, {
        prettyErrors: false,
        ...options,
        lineCounter: lines,
      });
      freeze(tokensOf(text).tokens);

      // The second time, the tokens are those of the first.
      for (let turn = 0; turn < 2; turn++) {
        const found = new LineCounter();
        const doc = parseWith(text, { ...options, lineCounter: found });
        assert.deepEqual(doc.contents, expected.contents);
        assert.deepEqual(doc.errors, expected.errors);
        assert.deepEqual(doc.warnings, expected.warnings);
        assert.deepEqual(doc.range, expected.range);
        assert.equal(doc.commentBefore, expected.commentBefore);
        assert.deepEqual(found.lineStarts, lines.lineStarts);
      }
    }
});

test("nothing is kept of a short text, or once it is forgotten", () => {
  const text = script(100);
  assert.equal(tokensOf(text), tokensOf(text));
  assert.notEqual(tokensOf("a: 1"), tokensOf("a: 1"));

  const before = tokensOf(text);
  forgetTokens();
  assert.notEqual(tokensOf(text), before);
});

// Zeros in a list take the most memory of all.
const zeros = (count: number, name = "") =>
  `# ${name}\n[${"0,".repeat(count)}]`;

test("what is kept has an end, and starts with what was not used for a while", () => {
  // Two of these fit.
  const texts = ["a", "b", "c"].map((name) => zeros(25_000, name));
  const [first, second] = texts.map(tokensOf);
  // The third one took the place of the first.
  assert.equal(tokensOf(texts[1]), second);
  assert.notEqual(tokensOf(texts[0]), first);
  // Now the second one is still the one that was used last but one.
  assert.equal(tokensOf(texts[1]), second);
});

test("a text that takes too much is not kept, and pushes nothing out", () => {
  const text = script(100);
  const before = tokensOf(text);

  const dense = zeros(300_000);
  assert.notEqual(tokensOf(dense), tokensOf(dense));
  assert.equal(tokensOf(text), before);
});

test("a file and an automation in it fit, of twenty thousand lines each", () => {
  const step = (index: number) =>
    `    - action: light.turn_on
      data:
        brightness: "{{ 1 if lamp else 2 }}"
      target:
        entity_id: light.room_${index}
`;
  const steps = Array.from({ length: 4_000 }, (_, index) => step(index));
  const texts = ["automation:\n", "script:\n"].map(
    (start) => start + steps.join(""),
  );
  const [file, automation] = texts.map(tokensOf);
  assert.equal(tokensOf(texts[0]), file);
  assert.equal(tokensOf(texts[1]), automation);
});

test("who gets the source tokens cannot change them for the next reader", () => {
  const text = script(100);
  const read = () => {
    const doc = parseYaml(text, { keepSourceTokens: true });
    const action = doc.getIn(["sequence", 0, "action"], true);
    assert.ok(isScalar(action) && action.srcToken && doc.contents?.srcToken);
    return { doc, action, token: action.srcToken };
  };
  parseYaml(text);
  const { doc, token } = read();
  Object.assign(token, { source: "changed" });
  Object.assign(doc.contents!.srcToken!, { items: [] });

  assert.equal(read().action.value, "light.turn_on");
  assert.equal(
    parseYaml(text).getIn(["sequence", 0, "action"]),
    "light.turn_on",
  );
});

test("more than one document is only read by the package", () => {
  let resolved = 0;
  const tag = {
    tag: "!room",
    resolve(value: string) {
      resolved++;
      return value;
    },
  };
  const read = (text: string) => {
    resolved = characters = 0;
    const { errors } = parseYaml(text, { customTags: [tag] });
    assert.equal(resolved, 1);
    return { errors: errors.map(({ code }) => code), own: characters > 0 };
  };

  const long = "# " + "-".repeat(1000) + "\n";
  const more = { errors: ["MULTIPLE_DOCS"], own: false };
  assert.deepEqual(read(long + "a: !room b\n---\nc: 1\n"), more);
  assert.deepEqual(read(long + "---\na: !room b\n---\nc: 1\n"), more);
  assert.deepEqual(read(long + "a: !room b\n...\nc: 1\n"), more);

  // These have one, also when a line in a block of text looks like the next.
  const one = { errors: [], own: true };
  assert.deepEqual(read(long + "a: !room b\n"), one);
  assert.deepEqual(read(long + "---\na: !room b\n"), one);
  assert.deepEqual(read(long + "a: !room b\nc: |\n ---\n"), one);
});
