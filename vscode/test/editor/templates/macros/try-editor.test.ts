import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { fakeDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";
import { fakeRemote } from "../../../home.ts";
import { EventEmitter } from "../../../vscode.ts";

const said: any[] = [];
const shown: any[] = [];
const boxes: any[] = [];
const asked: any = {};
const content: any = {};
const closing = new EventEmitter();
function input(): any {
  const accept = new EventEmitter<void>();
  const hide = new EventEmitter<void>();
  const button = new EventEmitter();
  const change = new EventEmitter();
  return {
    onDidAccept: accept.event,
    onDidHide: hide.event,
    onDidTriggerButton: button.event,
    onDidChangeValue: change.event,
    onDidTriggerItemButton: () => {},
    type(value: any) {
      this.value = value;
      change.fire(value);
    },
    accept: () => accept.fire(),
    hide: () => hide.fire(),
    press: (which: any) => button.fire(which),
    dispose() {},
  };
}
const host = fakeVscode({
  commands: {
    executeCommand: async () => {},
  },
  workspace: {
    isTrusted: true,
    openTextDocument: async () => host.workspace.doc,
    onDidCloseTextDocument: closing.event,
    registerTextDocumentContentProvider(_, provider) {
      content.of = (uri: any) => provider.provideTextDocumentContent(uri);
      return { dispose() {} };
    },
  },
  window: {
    showInformationMessage: async (text) => {
      said.push(text);
    },
    showErrorMessage: async (text) => {
      said.push(text);
    },
    showTextDocument: async (uri) => {
      shown.push(uri);
    },
    showQuickPick: async (items) => asked.pick(items),
    createInputBox() {
      const box = input();
      box.show = () => {
        boxes.push(box);
        setImmediate(() => asked.box(box));
      };
      return box;
    },
    createQuickPick() {
      const picker = input();
      picker.show = () =>
        setImmediate(() => {
          picker.activeItems = [picker.items[0]];
          picker.accept();
        });
      return picker;
    },
  },
});

const { registerTryMacro } =
  await import("../../../../src/editor/templates/macros/try-editor.ts");

type Box = {
  title: string;
  value: string;
  validationMessage?: { message: string };
  type(value: string): void;
  accept(): void;
  hide(): void;
  press(button: unknown): void;
  buttons: unknown[];
};

const source = `{% macro greet(name, last='!') %}
  Hi {{ name }}{{ last }}
{% endmacro %}`;

function setUp(context: TestContext, text = source, options = {}) {
  for (const list of [said, shown, boxes]) list.length = 0;
  host.workspace.isTrusted = true;
  const doc = fakeDocument(() => text, {
    uri: host.Uri.file("/config/custom_templates/tools.jinja"),
  });
  host.workspace.doc = doc;
  const templates: string[] = [];
  const state = {
    linked: true,
    away: undefined as object | undefined,
    answer: (template: string): object => ({
      result: /"(spook-[^"]+:)"/.exec(template)![1] + '"\\n  Hi\\n"',
    }),
    remote: undefined as Remote | undefined,
    ...options,
  };
  state.remote ??= fakeRemote({
    name: "Home",
    home: "home",
    async subscribe(
      _: string,
      { template }: { template: string },
      tell: (event: object) => void,
    ) {
      templates.push(template);
      tell(state.answer(template));
      return () => {};
    },
  });
  const tries = registerTryMacro({
    current: () => state.remote,
    away: () => state.away as never,
    resolve: async () => ({ data: state.linked ? {} : undefined }) as never,
    entities: async () =>
      [{ id: "light.hall", name: "Hall", state: "on" }] as never,
  });
  context.after(() => tries.dispose());
  return {
    doc,
    state,
    templates,
    tries,
    change: (next: string) => (text = next),
    run: (name?: string) => host.commands["spook.tryMacro"](doc.uri, name),
    result: () => content.of(shown[0]),
  };
}

const enter = (box: Box) => box.accept();
const problem = (box: Box) => box.validationMessage?.message;

test("asks a value for every argument, starting with its default", async (context) => {
  const { run, templates, result } = setUp(context);
  asked.box = (box: Box) => {
    if (box.title.endsWith("name")) box.type("'you'");
    box.accept();
  };
  await run("greet");
  assert.deepEqual(
    boxes.map(({ title, value }: Box) => [title, value]),
    [
      ["greet · name", "'you'"],
      ["greet · last", "'!'"],
    ],
  );
  assert.ok(templates[0].startsWith(source + "\n"));
  // The default stays the one of the macro itself.
  assert.match(templates[0], /\ngreet\(name='you'\)\n/);
  assert.ok(result().endsWith("\n\n\n  Hi\n"));
});

test("does not go on without a value the macro needs", async (context) => {
  const { run, templates } = setUp(context);
  const said: (string | undefined)[] = [];
  asked.box = (box: Box) => {
    box.accept();
    said.push(problem(box));
    box.type("hall");
    assert.equal(problem(box), undefined);
    box.accept();
    said.push(problem(box));
    box.hide();
  };
  await run("greet");
  assert.deepEqual(said, [
    "This macro needs a value for “name”.",
    "Text goes between quotes: 'hall'.",
  ]);
  assert.equal(templates.length, 0);
});

test("takes a value from an entity, and shows it before it is used", async (context) => {
  const { run, templates } = setUp(context);
  let first = true;
  asked.pick = async (items: object[]) => items[0];
  asked.box = (box: Box) => {
    if (!first) return box.accept();
    first = false;
    box.press(box.buttons.at(-1));
  };
  await run("greet");
  assert.equal(boxes[1].value, "states('light.hall')");
  assert.match(templates[0], /greet\(name=states\('light\.hall'\)\)/);
});

test("Back goes to the value before, as it was", async (context) => {
  const { run } = setUp(context);
  let step = 0;
  asked.box = (box: Box) => {
    step++;
    if (step === 1) box.type("1");
    if (step === 2) return box.press(host.QuickInputButtons.Back);
    box.accept();
  };
  await run("greet");
  assert.deepEqual(
    boxes.map(({ value }: Box) => value),
    ["1", "'!'", "1", "'!'"],
  );
});

test("Back keeps what was typed so far", async (context) => {
  const { run, templates } = setUp(context);
  let step = 0;
  asked.box = (box: Box) => {
    step++;
    if (step === 1) box.type("'you'");
    if (step === 2) {
      box.type("'?'");
      return box.press(host.QuickInputButtons.Back);
    }
    box.accept();
  };
  await run("greet");
  assert.match(templates[0], /\ngreet\(name='you', last='\?'\)\n/);
});

test("uses the text on the screen, also when it changed during the questions", async (context) => {
  const { run, change, templates } = setUp(context);
  asked.box = (box: Box) => {
    change(source.replace("Hi", "Hello"));
    box.type("1");
    box.accept();
  };
  await run("greet");
  assert.match(templates[0], /Hello/);
});

test("shows an error as Home Assistant says it, with the line", async (context) => {
  const { run, result } = setUp(
    context,
    "{% macro a() %}\n{{ nope }}\n{% endmacro %}",
    {
      answer: () => ({
        error: "UndefinedError: 'nope' is undefined",
        level: "ERROR",
      }),
    },
  );
  await run("a");
  assert.match(
    result(),
    /UndefinedError: 'nope' is undefined\n\nLine 2 of tools\.jinja/,
  );
});

test("needs the home of the file, a trusted folder and a connection", async (context) => {
  const text =
    "Connect to the home linked to this document in a trusted workspace.";
  const { run, state, templates } = setUp(context);
  asked.box = enter;
  state.linked = false;
  await run("greet");
  state.linked = true;
  host.workspace.isTrusted = false;
  await run("greet");
  host.workspace.isTrusted = true;
  state.remote = undefined;
  await run("greet");
  assert.deepEqual(said, [text, text, text]);
  assert.deepEqual([templates.length, boxes.length], [0, 0]);
});

test("says that the home is away, before and during the questions", async (context) => {
  const { run, state, templates } = setUp(context);
  asked.box = (box: Box) => {
    state.away = { home: "https://home.test/", name: "Home" };
    state.remote = undefined;
    box.type("1");
    box.accept();
  };
  await run("greet");
  await run("greet");
  assert.equal(said.length, 2);
  for (const text of said) assert.match(text, /^Home is not connected/);
  assert.equal(templates.length, 0);
});

test("another home takes the results away", async (context) => {
  const { run, result, tries } = setUp(
    context,
    "{% macro a() %}{% endmacro %}",
  );
  await run("a");
  assert.notEqual(result(), "");
  tries.clear();
  assert.equal(result(), "");
});
