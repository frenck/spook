import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import type {
  Diagnostic,
  ExtensionContext,
  TextDocument,
  Uri as VSCodeUri,
} from "vscode";
import type { Remote } from "../../../../src/connection/session.ts";
import type { Draft } from "../../../../src/editor/drafts/draft.ts";
import type { Finding } from "../../../../src/editor/targets/ignore/ignored.ts";
import type { fileItems } from "../../../../src/editor/targets/ignore/items.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, env = {}, languages = {}, window = {}, workspace = {};
  export const ColorThemeKind = {};
  export class Range {}
  export const CodeActionKind = {QuickFix: {value: "quickfix"}};
  export class Hover {
    constructor(contents, range) { Object.assign(this, {contents, range}); }
  }
  export class CodeAction {
    constructor(title, kind) { Object.assign(this, {title, kind}); }
  }
  export class MarkdownString {
    constructor(value = "") { this.value = value; }
    appendText(text) { this.value += text; return this; }
    appendMarkdown(text) { this.value += text; return this; }
  }
  export class Uri { static parse(value) { return value; } }
`);
const { commands, env, languages, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { registerIgnore } =
  await import("../../../../src/editor/targets/ignore/ignore-editor.ts");
const { sayMissing } =
  await import("../../../../src/editor/targets/ignore/missing.ts");
const { calmProblems, sortedProblems } =
  await import("../../../../src/editor/validation/calm/calm-problems.ts");
hooks.deregister();

type Row = Partial<Omit<Finding, "until">> & { until?: string };
type Command = (ticket: unknown) => Promise<void>;
type Dialog = { message: string; detail?: string; buttons: string[] };

const address = "https://home.example.test/";
const range = (line: number) => {
  const whole = {
    line,
    start: { line, character: 0 },
    end: { line, character: 9 },
    contains: (at: { line: number }) => at.line === line,
    intersection: (other: { line: number }) =>
      other.line === line ? whole : undefined,
  };
  return whole;
};

// Home Assistant, with the issues that Spook's panel shows.
function house(...issues: Row[]) {
  const answer = {
    excluded: false,
    findings: issues.map((row) => ({
      finds: "entity",
      issue_id: row.issue ?? "one",
      ids: row.ids ?? ["light.old_lamp"],
      ignored: row.ignored ?? false,
      until: row.until ?? null,
    })),
    off: [] as object[],
    asked: [] as string[][],
    writes: [] as Record<string, unknown>[],
    fails: undefined as string | undefined,
    beforeWrite: undefined as (() => void) | undefined,
  };
  const client = {
    result: { capabilities: ["editor.ignored"] },
    async request(type: string, fields: Record<string, unknown>) {
      if (type === "get_panels") return { spook: { url_path: "spook" } };
      if (answer.fails)
        throw Object.assign(new Error(answer.fails), { code: answer.fails });
      if (type === "spook/editor/ignored") {
        const items = fields.items as { kind: string; key: string }[];
        answer.asked.push(items.map(({ kind, key }) => kind + ":" + key));
        return {
          switched_off: answer.off,
          items: items.map((item) => ({
            ...item,
            excluded: answer.excluded,
            findings: structuredClone(answer.findings),
          })),
        };
      }
      assert.equal(type, "spook/editor/change_ignored");
      answer.writes.push(fields);
      answer.beforeWrite?.();
      answer.beforeWrite = undefined;
      const found = answer.findings.find(
        ({ issue_id, ids }) =>
          issue_id === fields.issue_id &&
          String(ids) === String(fields.findings),
      );
      if (!found)
        throw Object.assign(new Error("changed"), { code: "conflict" });
      found.ignored = fields.ignored as boolean;
      return { ignored: found.ignored };
    },
  };
  const remote = { home: address, name: "Home", client } as unknown as Remote;
  return Object.assign(answer, { remote });
}

function studio(t: TestContext, itemsIn?: typeof fileItems) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const run = new Map<string, Command>();
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const listen = (name: string) => (heard: (event: unknown) => void) => {
    listeners.set(name, [...(listeners.get(name) ?? []), heard]);
    return { dispose() {} };
  };
  const lines = new Map<string, readonly Diagnostic[]>();
  let writes = 0;
  type Provider = {
    provideHover(doc: unknown, at: unknown): { contents: { value: string }[] };
    provideCodeActions(
      doc: unknown,
      at: unknown,
      context: { diagnostics: Diagnostic[] },
    ): {
      title: string;
      diagnostics?: Diagnostic[];
      command: { command: string; arguments: string[] };
    }[];
  };
  let hovers: Provider;
  let bulbs: Provider;
  Object.assign(commands, {
    registerCommand: (id: string, action: Command) => {
      run.set(id, action);
      return { dispose() {} };
    },
  });
  Object.assign(languages, {
    createDiagnosticCollection: () => ({
      set(uri: VSCodeUri, items: readonly Diagnostic[]) {
        lines.set(uri.toString(), items);
        writes++;
      },
      delete: (uri: VSCodeUri) => lines.delete(uri.toString()),
      clear: () => lines.clear(),
      dispose() {},
    }),
    registerHoverProvider(_: unknown, provider: Provider) {
      hovers = provider;
    },
    registerCodeActionsProvider(_: unknown, provider: Provider) {
      bulbs = provider;
    },
  });
  const dialogs: Dialog[] = [];
  const notes: Dialog[] = [];
  const replies: (string | undefined | (() => string | undefined))[] = [];
  const reply = () => {
    const next = replies.shift();
    return typeof next === "function" ? next() : next;
  };
  Object.assign(window, {
    activeTextEditor: undefined,
    onDidChangeTextEditorSelection: listen("select"),
    onDidChangeActiveTextEditor: listen("activate"),
    showWarningMessage: async (
      message: string,
      { modal, detail }: { modal: boolean; detail: string },
      ...buttons: string[]
    ) => {
      assert.ok(modal);
      dialogs.push({ message, detail, buttons });
      return reply();
    },
    showInformationMessage: async (message: string, ...buttons: string[]) => {
      notes.push({ message, buttons });
      return reply();
    },
    showErrorMessage: async (message: string) => {
      notes.push({ message, buttons: [] });
    },
  });
  const docs: TextDocument[] = [];
  Object.assign(workspace, {
    isTrusted: true,
    textDocuments: docs,
    getConfiguration: () => ({ get: () => undefined }),
    onDidChangeTextDocument: listen("edit"),
    onDidSaveTextDocument: listen("save"),
    onDidCloseTextDocument: listen("close"),
  });
  const opened: string[] = [];
  env.openExternal = async (url: string) => opened.push(url) > 0;

  const drafts = new Map<string, Draft>();
  const problems = calmProblems("test");
  const subscriptions: { dispose(): void }[] = [];
  const ignores = registerIgnore(
    { subscriptions } as unknown as ExtensionContext,
    (uri) => drafts.get(uri.toString()),
    (doc) => itemsIn?.({} as never, doc) ?? Promise.resolve(undefined),
  );
  t.after(() => {
    problems.dispose();
    for (const item of subscriptions) item?.dispose();
  });

  function open(key = "hall", text = "light.old_lamp", more: object = {}) {
    const uri = {
      scheme: "spook",
      toString: () => "spook:/" + key,
    } as VSCodeUri;
    const doc = { uri } as TextDocument;
    const draft = {
      home: address,
      kind: "automation",
      key,
      ref: { kind: "automation", id: "automation." + key },
      text: "alias: Hallway lighting\n# " + text,
      original: text,
      ...more,
    } as unknown as Draft;
    drafts.set(uri.toString(), draft);
    return {
      draft,
      uri,
      find(...ids: string[]) {
        problems.set(
          uri,
          ids.map((id, line) =>
            sayMissing(
              { message: id, range: range(line) } as unknown as Diagnostic,
              { finds: "entity", id },
            ),
          ),
        );
      },
      lines: () => (lines.get(uri.toString()) ?? []).map((one) => one.message),
      hover: (line = 0) =>
        hovers
          .provideHover(doc, { line })
          ?.contents.map(({ value }) => value)
          .join("\n"),
      bulb: (line = 0) =>
        bulbs.provideCodeActions(doc, range(line), { diagnostics: [] }) ?? [],
    };
  }
  async function settle(time = 1) {
    t.mock.timers.tick(time);
    await turn();
    await turn();
  }
  return {
    open,
    problems,
    ignores,
    docs,
    run,
    replies,
    dialogs,
    notes,
    opened,
    settle,
    writes: () => writes,
    connect: (home: { remote: Remote }) =>
      ignores.changeHome(home.remote, address),
    // What Home Assistant tells about any change to an issue.
    tell: (domain = "spook") => ignores.changed({ data: { domain } }),
    fire: (name: string, event: unknown) =>
      listeners.get(name)?.forEach((heard) => heard(event)),
    async follow(link: string | undefined) {
      const [, command, args] = link!.match(/\(command:([\w.]+)\?([^)]+)\)/)!;
      const [ticket] = JSON.parse(decodeURIComponent(args));
      await run.get(command)!(ticket);
    },
    async choose([action]: ReturnType<ReturnType<typeof open>["bulb"]>) {
      const { command, arguments: args } = action.command;
      await run.get(command)!(args[0]);
    },
  };
}

test("what the panel ignores has no line, what is new next to it does", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true });
  vscode.connect(home);
  const tab = vscode.open("hall", "light.old_lamp switch.new");
  tab.find("light.old_lamp", "switch.new");

  // Nothing shows that may have to go again a moment later.
  assert.deepEqual(tab.lines(), []);
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["switch.new"]);
  assert.deepEqual(home.asked, [["automation:hall"]]);

  assert.match(tab.hover()!, /Not found\. Ignored in Spook’s panel\./);
  assert.match(tab.hover()!, /\[Stop Ignoring\]/);
  assert.equal(tab.hover(1), undefined);
  // The panel has not found the new one yet, so nobody can ignore it.
  assert.deepEqual(tab.bulb(1), []);
});

test("an ignore elsewhere arrives in an open tab, and nobody asks without a reason", async (t) => {
  const vscode = studio(t);
  const home = house({});
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
  await vscode.settle(3_600_000);
  assert.equal(home.asked.length, 1);

  home.findings[0].ignored = true;
  vscode.tell("hue");
  await vscode.settle(1000);
  assert.equal(home.asked.length, 1);

  // A look of Spook at a big home is thousands of events and one question.
  for (let count = 0; count < 5000; count++) vscode.tell();
  await vscode.settle(500);
  assert.equal(home.asked.length, 2);
  assert.deepEqual(tab.lines(), []);

  // Gone from the home, and back.
  const [finding] = home.findings.splice(0);
  vscode.tell();
  await vscode.settle(500);
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
  home.findings.push(finding);
  vscode.tell();
  await vscode.settle(500);
  assert.deepEqual(tab.lines(), []);
});

test("a snooze is quiet until its time, and says until when", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true, until: "2027-01-01T08:00:00+00:00" });
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(tab.lines(), []);
  assert.match(tab.hover()!, /Until .*2027.*Then it is back\./);

  // Spook ends it in the home, and that is a change like any other.
  Object.assign(home.findings[0], { ignored: false, until: null });
  vscode.tell();
  await vscode.settle(500);
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
});

test("ignoring asks first, names all that goes quiet, and can be undone", async (t) => {
  const vscode = studio(t);
  const home = house({
    ids: ["light.old_lamp", "light.porch", "switch.garage"],
  });
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp", "light.porch");
  await vscode.settle();
  const bulb = tab.bulb();
  assert.deepEqual(
    bulb.map(({ title }) => title),
    ["Ignore in the Whole Home…"],
  );
  // VS Code puts a fix that names its warning first. This repairs nothing.
  assert.equal(bulb[0].diagnostics, undefined);

  // Closing the question changes nothing.
  vscode.replies.push(undefined);
  await vscode.choose(bulb);
  assert.deepEqual(home.writes, []);
  const [{ message, detail, buttons }] = vscode.dialogs;
  assert.equal(message, "Ignore “light.old_lamp” in the whole home?");
  assert.match(
    detail!,
    /This also ignores light\.porch and switch\.garage in Hallway lighting\./,
  );
  assert.deepEqual(buttons, ["Ignore"]);

  vscode.replies.push("Ignore", () => {
    assert.deepEqual(tab.lines(), []);
    return "Undo";
  });
  await vscode.choose(bulb);
  assert.deepEqual(
    home.writes.map(({ issue_id, findings, ignored }) => [
      issue_id,
      findings,
      ignored,
    ]),
    [true, false].map((ignored) => [
      "one",
      ["light.old_lamp", "light.porch", "switch.garage"],
      ignored,
    ]),
  );
  assert.deepEqual(tab.lines(), ["light.old_lamp", "light.porch"]);
});

test("a long list says how many more there are", async (t) => {
  const vscode = studio(t);
  const ids = Array.from({ length: 14 }, (_, at) => "light.gone_" + at);
  const home = house({ ids });
  vscode.connect(home);
  const tab = vscode.open("hall", ids.join(" "));
  tab.find(ids[0]);
  await vscode.settle();
  vscode.replies.push(undefined);
  await vscode.choose(tab.bulb());
  assert.match(vscode.dialogs[0].detail!, /light\.gone_10 and 3 more in /);
  assert.doesNotMatch(vscode.dialogs[0].detail!, /gone_11/);
});

test("a finding that changed in between is not ignored, and is asked about again", async (t) => {
  const vscode = studio(t);
  const home = house({});
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  vscode.replies.push(() => {
    home.findings[0].ids = ["light.old_lamp", "switch.garage"];
    return "Ignore";
  }, undefined);
  await vscode.choose(tab.bulb());
  assert.equal(home.findings[0].ignored, false);
  assert.equal(vscode.dialogs.length, 2);
  assert.doesNotMatch(vscode.dialogs[0].detail!, /garage|changed/);
  assert.match(vscode.dialogs[1].detail!, /^This changed while you were/);
  assert.match(vscode.dialogs[1].detail!, /also ignores switch\.garage/);

  // Gone in between is nothing to ignore.
  vscode.replies.push(() => {
    home.findings.length = 0;
    return "Ignore";
  });
  await vscode.choose(tab.bulb());
  assert.match(vscode.notes[0].message, /^Nothing changed\./);
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
});

test("Stop Ignoring brings the line back", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true });
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  await vscode.follow(tab.hover());
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
  assert.equal(vscode.notes[0].message, "No longer ignored: light.old_lamp.");
  assert.equal(home.writes.length, 1);
});

test("an answer that got lost is never sent again, and nothing is claimed", async (t) => {
  const vscode = studio(t);
  const home = house({});
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  vscode.replies.push(() => {
    home.fails = "timeout";
    return "Ignore";
  });
  await vscode.choose(tab.bulb());
  assert.equal(vscode.dialogs.length, 1);
  assert.match(vscode.notes[0].message, /does not know whether this changed/);
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
});

test("a rule that is off and an item left out say so, and lead to the panel", async (t) => {
  const vscode = studio(t);
  const home = house();
  home.off = [
    { kind: "automation", finds: "entity", rule_id: "automation_entities" },
  ];
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp", "light.just_written");
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.just_written"]);
  assert.match(tab.hover()!, /This check is off in Spook’s panel\./);
  await vscode.follow(tab.hover());

  home.off = [];
  home.excluded = true;
  vscode.tell();
  await vscode.settle(500);
  assert.deepEqual(tab.lines(), ["light.just_written"]);
  assert.match(tab.hover()!, /Spook skips this item\./);
  await vscode.follow(tab.hover());
  assert.deepEqual(vscode.opened, [
    address + "spook/repairs/checks?rule=automation_entities",
    address + "spook/settings?section=skipped",
  ]);
  assert.deepEqual(home.writes, []);
});

test("without an answer the lines are there, like with an older Spook", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true });
  home.fails = "error";
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);

  const old = house({ ignored: true });
  old.remote.client.result.capabilities.length = 0;
  vscode.connect(old);
  tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
  assert.deepEqual(tab.bulb(), []);
  assert.deepEqual(old.asked, []);
});

test("a lost connection changes nothing on screen, another home forgets everything", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true });
  vscode.connect(home);
  const tab = vscode.open("hall", "light.old_lamp switch.new");
  tab.find("light.old_lamp", "switch.new");
  await vscode.settle();
  const writes = vscode.writes();
  vscode.ignores.changeHome(undefined, address);
  await vscode.settle(60_000);
  assert.equal(vscode.writes(), writes);
  assert.deepEqual(tab.lines(), ["switch.new"]);
  // It still says why, and offers nothing it cannot do.
  assert.match(tab.hover()!, /Ignored in Spook’s panel/);
  assert.doesNotMatch(tab.hover()!, /Stop Ignoring/);
  assert.deepEqual(tab.bulb(1), []);

  home.findings[0].ignored = false;
  vscode.connect(home);
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.old_lamp", "switch.new"]);

  const other = "https://other.example.test/";
  vscode.ignores.changeHome(house({ ignored: true }).remote, other);
  tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);
});

const other = "https://other.example.test/";

test("a question that waits is never put to another home", async (t) => {
  const vscode = studio(t);
  const [first, second] = [house(), house()];
  vscode.connect(first);
  vscode.open("only_in_first").find("light.old_lamp");
  vscode.ignores.changeHome(second.remote, other);
  await vscode.settle();
  assert.deepEqual([first.asked, second.asked], [[], []]);

  // The next question of the new home still goes out.
  vscode.open("hall", undefined, { home: other }).find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(second.asked, [["automation:hall"]]);
});

test("where a line in a file belongs is read again in another home", async (t) => {
  let answer!: (at: () => object | undefined) => void;
  let reads = 0;
  const vscode = studio(t, () => {
    reads++;
    return new Promise((resolve) => {
      answer = resolve as typeof answer;
    });
  });
  const [first, second] = [house(), house()];
  vscode.connect(first);
  const uri = {
    scheme: "file",
    toString: () => "file:///automations.yaml",
  } as VSCodeUri;
  vscode.docs.push({
    uri,
    getText: () => "light.old_lamp",
    offsetAt: () => 0,
  } as unknown as TextDocument);
  const find = () =>
    vscode.problems.set(uri, [
      sayMissing({ message: "line", range: range(0) } as never, {
        finds: "entity",
        id: "light.old_lamp",
      }),
    ]);
  const inFirst = () => ({ kind: "automation", key: "hall", name: () => "" });
  find();
  vscode.ignores.changeHome(second.remote, other);
  answer(inFirst);
  await vscode.settle();
  assert.equal(reads, 2);
  answer(() => undefined);
  await vscode.settle();
  assert.deepEqual(second.asked, []);

  // Also what was known already is only known for that home.
  vscode.ignores.changeHome(first.remote, address);
  find();
  answer(inFirst);
  await vscode.settle();
  await vscode.settle();
  assert.deepEqual(first.asked, [["automation:hall"]]);
  vscode.ignores.changeHome(second.remote, other);
  vscode.fire("select", { textEditor: { document: { uri } } });
  vscode.problems.set(uri, [...sortedProblems(uri).shown]);
  await vscode.settle();
  assert.deepEqual(second.asked, []);
});

test("an older answer never replaces a newer one", async (t) => {
  const vscode = studio(t);
  const home = house({});
  const { request } = home.remote.client;
  const waiting: (() => void)[] = [];
  let hold = false;
  home.remote.client.request = (async (
    ...asked: Parameters<typeof request>
  ) => {
    const answer = await request.apply(home.remote.client, asked);
    if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
    return answer;
  }) as typeof request;
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(tab.lines(), ["light.old_lamp"]);

  hold = true;
  vscode.tell();
  await vscode.settle(500);
  home.findings[0].ignored = true;
  vscode.tell();
  await vscode.settle(500);
  const [older, newer] = waiting;
  newer();
  await vscode.settle();
  assert.deepEqual(tab.lines(), []);
  older();
  await vscode.settle();
  assert.deepEqual(tab.lines(), []);
});

test("two windows and two tabs tell the same", async (t) => {
  const vscode = studio(t);
  const home = house({});
  vscode.connect(home);
  const tabs = ["hall", "attic"].map((key) => vscode.open(key));
  for (const tab of tabs) tab.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(home.asked, [["automation:hall", "automation:attic"]]);

  // The other window ignored it. This one offers it from an older answer.
  const bulb = tabs[0].bulb();
  home.findings[0].ignored = true;
  vscode.tell();
  await vscode.settle(500);
  for (const tab of tabs) assert.deepEqual(tab.lines(), []);
  await vscode.choose(bulb);
  assert.match(vscode.notes[0].message, /^Nothing changed\./);
  assert.deepEqual(home.writes, []);

  // Nobody asks about a tab that is closed.
  vscode.problems.delete(tabs[1].uri);
  vscode.fire("close", { uri: tabs[1].uri });
  vscode.tell();
  await vscode.settle(500);
  assert.deepEqual(home.asked.at(-1), ["automation:hall"]);
});

test("a dashboard has its own list, a scene and a new automation have none", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true });
  vscode.connect(home);
  const board = vscode.open("lovelace", undefined, { kind: "dashboard" });
  board.find("light.old_lamp");
  const scene = vscode.open("evening", undefined, { kind: "scene" });
  scene.find("light.old_lamp");
  const fresh = vscode.open("fresh", undefined, { isNew: true });
  fresh.find("light.old_lamp");
  await vscode.settle();
  assert.deepEqual(home.asked, [["dashboard:lovelace"]]);
  assert.deepEqual(board.lines(), []);
  for (const tab of [scene, fresh]) {
    assert.deepEqual(tab.lines(), ["light.old_lamp"]);
    assert.deepEqual(tab.bulb(), []);
  }
});

test("a file goes by the automation a line is in, and unsure keeps the line", async (t) => {
  const vscode = studio(
    t,
    async () => (offset) =>
      offset === 0
        ? { kind: "automation", key: "hall", name: () => "Hall" }
        : undefined,
  );
  const home = house();
  home.excluded = true;
  vscode.connect(home);
  const uri = {
    scheme: "file",
    toString: () => "file:///automations.yaml",
  } as VSCodeUri;
  const doc = {
    uri,
    isDirty: false,
    text: "light.old_lamp\nlight.old_lamp",
    getText: () => doc.text,
    offsetAt: ({ line }: { line: number }) => line,
  };
  vscode.docs.push(doc as unknown as TextDocument);
  const check = async () => {
    vscode.problems.set(
      uri,
      [0, 1].map((line) =>
        sayMissing({ message: "line " + line, range: range(line) } as never, {
          finds: "entity",
          id: "light.old_lamp",
        }),
      ),
    );
    await vscode.settle();
    await vscode.settle();
    return sortedProblems(uri).shown.map(({ message }) => message);
  };
  assert.deepEqual(await check(), ["line 1"]);
  assert.deepEqual(home.asked, [["automation:hall"]]);

  // One more of them that is not saved can be anywhere, so all lines show.
  doc.isDirty = true;
  doc.text += "\nlight.old_lamp";
  assert.deepEqual(await check(), ["line 0", "line 1"]);
  doc.isDirty = false;
  vscode.fire("save", doc);
  assert.deepEqual(await check(), ["line 1"]);
});

test("an untrusted workspace offers no way to change anything", async (t) => {
  const vscode = studio(t);
  const home = house(
    { ignored: true },
    { issue: "two", ids: ["switch.garage"] },
  );
  vscode.connect(home);
  const tab = vscode.open();
  tab.find("light.old_lamp", "switch.garage");
  await vscode.settle();
  const link = tab.hover();
  const bulb = tab.bulb(1);
  assert.equal(bulb.length, 1);
  workspace.isTrusted = false;
  assert.doesNotMatch(tab.hover()!, /Stop Ignoring/);
  assert.deepEqual(tab.bulb(1), []);
  await vscode.follow(link);
  await vscode.choose(bulb);
  assert.deepEqual(home.writes, []);
  assert.deepEqual(vscode.dialogs, []);
});

// Copilot and other extensions can call every command there is. This changes
// what everybody in a home gets to see, so a person has to ask for it.
test("only a person can ignore something, never an AI", async (t) => {
  const vscode = studio(t);
  const home = house({ ignored: true });
  vscode.connect(home);
  vscode.open().find("light.old_lamp");
  await vscode.settle();
  for (const run of vscode.run.values())
    for (const made of [undefined, "one", "automation:hall", { issue: "one" }])
      await run(made);
  assert.deepEqual(home.writes, []);
  assert.deepEqual(vscode.dialogs, []);

  const root = new URL("../../../../", import.meta.url);
  const { contributes } = JSON.parse(
    await readFile(new URL("package.json", root), "utf8"),
  );
  for (const command of vscode.run.keys())
    assert.ok(!JSON.stringify(contributes).includes(command), command);
  assert.doesNotMatch(
    JSON.stringify(contributes.languageModelTools),
    /ignor(e|ing) in|change_ignored/i,
  );

  const source = new URL("src/", root);
  const knows: string[] = [];
  for (const file of await readdir(source, { recursive: true }))
    if (
      file.endsWith(".ts") &&
      (await readFile(new URL(file, source), "utf8")).includes("change_ignored")
    )
      knows.push(file.replaceAll("\\", "/"));
  assert.deepEqual(knows.sort(), [
    "editor/targets/ignore/ignore-editor.ts",
    "protocol/client.ts",
    "protocol/requests.ts",
  ]);
});
