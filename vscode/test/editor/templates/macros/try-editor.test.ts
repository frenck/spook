import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export class EventEmitter {
    listeners = new Set();
    event = (listener) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value) { for (const listener of [...this.listeners]) listener(value); }
    dispose() {}
  }
  export class Uri {
    constructor(parts) { Object.assign(this, parts); }
    static from(parts) { return new Uri(parts); }
    static parse(text) {
      const [, scheme, authority, path] = /^(.*?):\\/\\/(.*?)(\\/.*)$/.exec(text);
      return new Uri({ scheme, authority, path });
    }
    toString() { return this.scheme + "://" + (this.authority ?? "") + this.path; }
  }
  export class ThemeIcon { constructor(id) { this.id = id; } }
  export const ViewColumn = { Beside: -2 };
  export const QuickInputButtons = { Back: { back: true } };
  export const InputBoxValidationSeverity = { Error: 3 };
  export const said = [];
  export const shown = [];
  export const boxes = [];
  export const asked = { box: undefined, pick: undefined };
  export const registered = new Map();
  export const content = {};
  export const closing = new EventEmitter();
  export const commands = {
    registerCommand(name, run) { registered.set(name, run); return { dispose() {} }; },
    executeCommand: async () => {},
  };
  export const workspace = {
    isTrusted: true,
    openTextDocument: async (uri) => workspace.doc,
    onDidCloseTextDocument: closing.event,
    registerTextDocumentContentProvider(scheme, provider) {
      content.of = (uri) => provider.provideTextDocumentContent(uri);
      return { dispose() {} };
    },
  };
  function input() {
    const accept = new EventEmitter(), hide = new EventEmitter();
    const button = new EventEmitter(), change = new EventEmitter();
    return {
      onDidAccept: accept.event, onDidHide: hide.event,
      onDidTriggerButton: button.event, onDidChangeValue: change.event,
      onDidTriggerItemButton: () => {},
      type(value) { this.value = value; change.fire(value); },
      accept: () => accept.fire(), hide: () => hide.fire(),
      press: (which) => button.fire(which),
      dispose() {},
    };
  }
  export const window = {
    showInformationMessage: async (text) => { said.push(text); },
    showErrorMessage: async (text) => { said.push(text); },
    showTextDocument: async (uri) => { shown.push(uri); },
    showQuickPick: async (items) => asked.pick(items),
    createInputBox() {
      const box = input();
      box.show = () => { boxes.push(box); setImmediate(() => asked.box(box)); };
      return box;
    },
    createQuickPick() {
      const picker = input();
      picker.show = () => setImmediate(() => {
        picker.activeItems = [picker.items[0]];
        picker.accept();
      });
      return picker;
    },
  };
`);
const host = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { registerTryMacro } =
  await import("../../../../src/editor/templates/macros/try-editor.ts");
hooks.deregister();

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
  for (const list of [host.said, host.shown, host.boxes]) list.length = 0;
  host.workspace.isTrusted = true;
  const doc = {
    uri: new host.Uri({
      scheme: "file",
      path: "/config/custom_templates/tools.jinja",
    }),
    isClosed: false,
    getText: () => text,
  };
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
  state.remote ??= {
    name: "Home",
    home: "home",
    address: "home",
    client: {
      async subscribe(
        _: string,
        { template }: { template: string },
        tell: (event: object) => void,
      ) {
        templates.push(template);
        tell(state.answer(template));
        return () => {};
      },
    },
  } as unknown as Remote;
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
    run: (name?: string) =>
      host.registered.get("spook.tryMacro")(doc.uri, name),
    result: () => host.content.of(host.shown[0]),
  };
}

const enter = (box: Box) => box.accept();
const problem = (box: Box) => box.validationMessage?.message;

test("asks a value for every argument, starting with its default", async (context) => {
  const { run, templates, result } = setUp(context);
  host.asked.box = (box: Box) => {
    if (box.title.endsWith("name")) box.type("'you'");
    box.accept();
  };
  await run("greet");
  assert.deepEqual(
    host.boxes.map(({ title, value }: Box) => [title, value]),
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
  host.asked.box = (box: Box) => {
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
  host.asked.pick = async (items: object[]) => items[0];
  host.asked.box = (box: Box) => {
    if (!first) return box.accept();
    first = false;
    box.press(box.buttons.at(-1));
  };
  await run("greet");
  assert.equal(host.boxes[1].value, "states('light.hall')");
  assert.match(templates[0], /greet\(name=states\('light\.hall'\)\)/);
});

test("Back goes to the value before, as it was", async (context) => {
  const { run } = setUp(context);
  let step = 0;
  host.asked.box = (box: Box) => {
    step++;
    if (step === 1) box.type("1");
    if (step === 2) return box.press(host.QuickInputButtons.Back);
    box.accept();
  };
  await run("greet");
  assert.deepEqual(
    host.boxes.map(({ value }: Box) => value),
    ["1", "'!'", "1", "'!'"],
  );
});

test("Back keeps what was typed so far", async (context) => {
  const { run, templates } = setUp(context);
  let step = 0;
  host.asked.box = (box: Box) => {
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
  host.asked.box = (box: Box) => {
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
  host.asked.box = enter;
  state.linked = false;
  await run("greet");
  state.linked = true;
  host.workspace.isTrusted = false;
  await run("greet");
  host.workspace.isTrusted = true;
  state.remote = undefined;
  await run("greet");
  assert.deepEqual(host.said, [text, text, text]);
  assert.deepEqual([templates.length, host.boxes.length], [0, 0]);
});

test("says that the home is away, before and during the questions", async (context) => {
  const { run, state, templates } = setUp(context);
  host.asked.box = (box: Box) => {
    state.away = { home: "https://home.test/", name: "Home" };
    state.remote = undefined;
    box.type("1");
    box.accept();
  };
  await run("greet");
  await run("greet");
  assert.equal(host.said.length, 2);
  for (const text of host.said) assert.match(text, /^Home is not connected/);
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
