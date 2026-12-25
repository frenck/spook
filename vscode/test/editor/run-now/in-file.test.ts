import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, workspace = {}, env = {};
  export const ProgressLocation = { Window: 10 };
  export class Uri {
    constructor(text) { this.text = text; this.scheme = text.split(":")[0]; }
    toString() { return this.text; }
  }
`);
const { Uri, window } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { itemInFile, underCursor } =
  await import("../../../src/editor/run-now/in-file.ts");
const { documentSections } =
  await import("../../../src/editor/configuration/sections.ts");
const { configurationIndex } =
  await import("../../../src/editor/navigation/configuration-symbols.ts");
hooks.deregister();

const PACKAGE = `automation:
  - id: "hall"
    alias: Hall light
    triggers: []
    actions:
      - action: light.turn_on
        data:
          brightness: 20
  - id: secret
    alias: With a secret
    triggers: []
    actions:
      - action: notify.phone
        data:
          message: !secret message
  - id: other
    alias: Read another way
    triggers: []
    actions:
      - action: switch.set
        data:
          state: on
  - id: phone
    alias: With a password in it
    triggers: []
    actions:
      - action: rest_command.call
        data:
          password: "fakeexample"
  - alias: No ID
    triggers: []
    actions: []
  - triggers: [] # nameless
    actions: []
  - id: made
    alias: From a blueprint
    use_blueprint:
      path: spook/light.yaml
script:
  night:
    alias: Good night
    sequence:
      - action: light.turn_off
`;

function symbols(text: string, path: string, domain?: string) {
  const index = configurationIndex(text, domain, path, false);
  return index.symbols.map((symbol) => ({
    ...symbol,
    path,
    from: index.lines.linePos(symbol.start),
    to: index.lines.linePos(symbol.end),
  }));
}

function at(
  marker: string,
  {
    text = PACKAGE,
    domain,
    others = [],
    limited = false,
  }: {
    text?: string;
    domain?: string;
    others?: ReturnType<typeof symbols>;
    limited?: boolean;
  } = {},
) {
  const doc = { version: 1, getText: () => text };
  const offset = text.indexOf(marker);
  assert.ok(offset >= 0, marker);
  return itemInFile({
    symbols: [...symbols(text, "hall.yaml", domain), ...others],
    path: "hall.yaml",
    limited,
    doc,
    sections: documentSections(doc, domain),
    offset,
    line: text.slice(0, offset).split("\n").length - 1,
  });
}

test("finds the item by its key, with its text where that reads the same", () => {
  assert.deepEqual(at("light.turn_on"), {
    kind: "automation",
    name: "Hall light",
    key: "hall",
    config: {
      id: "hall",
      alias: "Hall light",
      triggers: [],
      actions: [{ action: "light.turn_on", data: { brightness: 20 } }],
    },
  });
  assert.deepEqual(at("light.turn_off"), {
    kind: "script",
    name: "Good night",
    key: "night",
    config: {
      alias: "Good night",
      sequence: [{ action: "light.turn_off" }],
    },
  });
});

test("has no text to compare when that should stay here, or reads another way", () => {
  // A secret, a value that YAML 1.1 takes for a yes, a password, and a
  // blueprint.
  for (const [marker, key] of [
    ["notify.phone", "secret"],
    ["switch.set", "other"],
    ["rest_command.call", "phone"],
    ["spook/light.yaml", "made"],
  ]) {
    const found = at(marker);
    assert.equal(found.key, key);
    assert.equal(found.config, undefined, marker);
  }
});

test("does not run what it cannot tell apart for sure", () => {
  const again = symbols(
    '- id: "hall"\n  alias: Again\n',
    "b.yaml",
    "automation",
  );
  for (const [found, says] of [
    [at("automation:"), /place the cursor inside one/],
    [at("No ID"), /this automation needs an id that Spook can read\./],
    [at("# nameless"), /this automation needs an id that Spook can read\./],
    [
      at("light.turn_on", { others: again }),
      /^Hall light was not run: your YAML has more than one with this ID/,
    ],
    [
      at("light.turn_on", { limited: true }),
      /^Hall light was not run: Spook could not read all of your YAML files/,
    ],
    [
      at("sequence", {
        text: "alias: Alone\nsequence: []\n",
        domain: "script",
      }),
      /does not say the key of this script/,
    ],
  ] as const) {
    assert.match(found.refused ?? "", says);
    assert.equal(found.key, undefined);
  }
});

function editor(marker = "light.turn_on") {
  const offset = PACKAGE.indexOf(marker);
  const doc = {
    uri: new Uri("file:///config/hall.yaml"),
    version: 1,
    isClosed: false,
    getText: () => PACKAGE,
    offsetAt: () => offset,
  };
  window.activeTextEditor = {
    document: doc,
    selection: {
      active: { line: PACKAGE.slice(0, offset).split("\n").length - 1 },
    },
  };
  const state = { current: true, linked: true };
  const remote = { home: "https://home.example.test/" };
  const source = {
    folder: {},
    path: "hall.yaml",
    current: () => state.current,
    data: {
      symbols: symbols(PACKAGE, "hall.yaml"),
      limited: false,
      area: () => "package",
      domain: () => undefined,
    },
  };
  const find = underCursor(
    { get: async () => source } as unknown as Parameters<typeof underCursor>[0],
    { linked: () => state.linked },
    () => remote as never,
  );
  return {
    doc,
    state,
    find: (target?: unknown) => find(remote as never, target as undefined),
  };
}

test("only takes the file in front, of a folder linked to this home", async () => {
  const { doc, state, find } = editor();
  const found = await find();
  assert.ok(found && "config" in found);
  assert.equal(found.key, "hall");
  assert.ok(await find(doc.uri));
  assert.equal(await find(new Uri("file:///config/other.yaml")), undefined);
  // A row of the Home view is not about the file in front.
  assert.equal(await find({ ref: {}, remote: {} }), undefined);

  state.linked = false;
  assert.equal(await find(), undefined);
  state.linked = true;
  state.current = false;
  await assert.rejects(find(), /changed\. Try again/);

  doc.uri = new Uri("spook://home/automations/hall.yaml");
  assert.equal(await find(), undefined);
});

test("text that was edited since is not the text somebody was asked about", async () => {
  const { doc, find } = editor();
  const found = await find();
  assert.ok(found && "config" in found);
  assert.ok(found.config());
  doc.version++;
  assert.equal(found.config(), undefined);
});
