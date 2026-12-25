import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../../../src/connection/session.ts";
import { applyEdits } from "../../../../src/editor/dashboards/live-preview/text-change.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export class Position{constructor(line,character){Object.assign(this,{line,character})}}
 export class Range{constructor(start,end){Object.assign(this,{start,end})}}
 export class Selection extends Range{constructor(anchor,active){super(anchor,active);this.active=active}}
 export class WorkspaceEdit{edits=[];replace(uri,range,text){this.edits.push({range,text})}}
 export class TabInputText{constructor(uri){this.uri=uri}}
 export class TabInputTextDiff{}
 export const TextEditorRevealType={InCenterIfOutsideViewport:2},ViewColumn={Beside:-2};
 export const Uri={parse:(href)=>({href})};
 export const fake={};
 const on=(name)=>(fn)=>{(fake[name]??=new Set()).add(fn);return{dispose(){fake[name].delete(fn)}}};
 export const fire=(name,value)=>{for(const fn of [...(fake[name]??[])])fn(value)};
 export const commands={registerCommand(id,fn){fake.run=fn;return{dispose(){}}},
  getCommands:async()=>{await fake.beforeCommands?.();return fake.commands},
  executeCommand:async(id,options)=>{if(fake.broken)throw Error("no tab");fake.opened.push(options);fake.addTab()}};
 export const env={language:"en",openExternal:async(uri)=>{fake.outside.push(uri.href);return true}};
 export const window={onDidChangeTextEditorSelection:on("selection"),
  showTextDocument:async(doc,options)=>{fake.focused.push(options);return fake.editor},
  createWebviewPanel(){fake.panel={visible:true,webview:{html:"",postMessage(){},onDidReceiveMessage(fn){fake.press=fn;return{dispose(){}}}},onDidChangeViewState:()=>({dispose(){}}),onDidDispose(fn){this.gone=fn},dispose(){fake.panel=undefined;this.gone()}};return fake.panel}};
 export const workspace={isTrusted:true,onDidChangeTextDocument:on("change"),onDidOpenTextDocument:on("open"),onDidCloseTextDocument:on("close"),
applyEdit:(edit)=>fake.apply(edit)};
`);
const vscode = await import(stub);
const { fake, fire, window } = vscode;
const hooks = registerHooks({
  resolve: (name, ctx, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, ctx),
});
const { registerDashboardPreview } =
  await import("../../../../src/editor/dashboards/live-preview/live-preview.ts");
hooks.deregister();

const board = `views:
  - title: Hall
    cards:
      # Above the couch
      - type: tile
        entity: light.couch
  - title: Attic
    cards:
      - type: markdown
        content: Boxes
`;
const address = "https://home.example/";

type Sent = Record<string, any>;

// A draft, the page that shows it, and a Home Assistant between the two.
function preview(
  t: TestContext,
  {
    text = board,
    uri = "spook://home/dashboard.yaml",
    saved = undefined as string | undefined,
    loaded = {} as Record<string, unknown>,
  } = {},
) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: Sent[] = [];
  let hear: ((event: unknown) => void) | undefined;
  let stops = 0;
  // Holds the next subscription back, until this gets an answer or an error.
  let subscribing: Promise<void> | undefined;
  const home = (url = address, capabilities = ["editor.preview_dashboard"]) =>
    ({
      home: url,
      client: {
        result: { capabilities },
        async subscribe(type: string, detail: Sent, fn: typeof hear) {
          assert.equal(type, "spook/editor/inspect");
          assert.deepEqual([detail.side, detail.preview], ["editor", true]);
          const waiting = subscribing;
          subscribing = undefined;
          await waiting;
          hear = fn;
          return () => void stops++;
        },
        async request(type: string, detail: Sent) {
          if (type === "lovelace/dashboards/list")
            return Object.keys(loaded).map((url_path) => ({
              url_path,
              mode: "yaml",
            }));
          if (type === "lovelace/config") {
            const config = loaded[detail.url_path];
            if (config) return config;
            throw new Error("No dashboard");
          }
          assert.equal(type, "spook/editor/preview_send");
          sent.push(detail.message);
        },
      },
    }) as unknown as Remote;
  let remote: Remote | undefined = home();

  const doc = {
    uri: { scheme: uri.split(":")[0], toString: () => uri },
    isClosed: false,
    isDirty: true,
    getText: () => text,
    offsetAt: ({ line, character }: { line: number; character: number }) =>
      text.split("\n").slice(0, line).join("\n").length +
      (line ? 1 : 0) +
      character,
    positionAt(offset: number) {
      const lines = text.slice(0, offset).split("\n");
      return new vscode.Position(lines.length - 1, lines.at(-1)!.length);
    },
  };
  const tab = { input: new vscode.TabInputText(doc.uri) };
  const beside: object[] = [];
  const place = doc.positionAt(0);
  const editor = (fake.editor = {
    document: doc,
    viewColumn: 1,
    selection: new vscode.Selection(place, place),
    revealRange() {},
  });
  Object.assign(window, {
    activeTextEditor: editor,
    visibleTextEditors: [editor],
    showErrorMessage: () => assert.fail("no error expected"),
    async showInformationMessage(text: string, ...answers: string[]) {
      fake.said.push(text);
      return answers.find((answer) => answer === fake.answer);
    },
    async showWarningMessage(text: string) {
      fake.said.push(text);
    },
    tabGroups: {
      all: [{ tabs: [tab] }, { tabs: beside }],
      activeTabGroup: {},
      onDidChangeTabs(fn: unknown) {
        fake.tabs = new Set([fn]);
        return { dispose: () => fake.tabs.clear() };
      },
      async close(one: object) {
        beside.splice(beside.indexOf(one), 1);
      },
    },
  });
  Object.assign(fake, {
    commands: ["workbench.action.browser.open"],
    broken: false,
    opened: [],
    outside: [],
    focused: [],
    said: [],
    answer: undefined,
    panel: undefined,
    addTab() {
      beside.push((window.tabGroups.activeTabGroup.activeTab = {}));
    },
    async apply({ edits }: { edits: any[] }) {
      type(
        edits.map(({ range, text }) => ({
          start: doc.offsetAt(range.start),
          end: doc.offsetAt(range.end),
          text,
        })),
      );
      return true;
    },
  });

  function type(edits: { start: number; end: number; text: string }[]) {
    text = applyEdits(text, edits);
    fire("change", {
      document: doc,
      contentChanges: edits.map(({ start, end, text }) => ({
        rangeOffset: start,
        rangeLength: end - start,
        text,
      })),
    });
  }

  const context = { subscriptions: [] as { dispose(): void }[] };
  const changeHome = registerDashboardPreview(
    context as unknown as ExtensionContext,
    () => remote,
    async () => ({
      kind: "dashboard",
      text,
      start: 0,
      data: remote?.home === address ? ({} as never) : undefined,
      current: () => true,
    }),
    () => saved,
  );
  t.after(() => context.subscriptions.forEach((one) => one.dispose()));

  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const h = {
    doc,
    editor,
    beside,
    sent,
    home,
    text: () => text,
    stops: () => stops,
    of: (kind: string) =>
      sent.filter((message) => kind in message).map((one) => one[kind]),
    async run() {
      await fake.run();
      await settle();
    },
    async open() {
      await h.run();
      await h.page({ ready: true });
    },
    async hears(message: Sent) {
      await h.page({ message });
    },
    async page(event: unknown) {
      hear!(event);
      await settle();
      await settle();
    },
    async replace(before: string, after: string) {
      const start = text.indexOf(before);
      assert.ok(start >= 0, before);
      type([{ start, end: start + before.length, text: after }]);
      await settle();
    },
    // The file closed, something else wrote in it, and it opened again.
    async reopen(next: string) {
      let now = () => next;
      fire("open", { ...doc, getText: () => now() });
      text = next;
      now = () => text;
      await settle();
    },
    async wait(time: number) {
      t.mock.timers.tick(time);
      await settle();
    },
    async cursor(word: string, kind?: number) {
      const at = doc.positionAt(text.indexOf(word));
      editor.selection = new vscode.Selection(at, at);
      fire("selection", { textEditor: editor, kind });
      await h.wait(120);
    },
    holdSubscription: (until: Promise<void>) => void (subscribing = until),
    async connect(next?: Remote, away?: string) {
      remote = next;
      changeHome((next?.home ?? away) as string);
      await settle();
    },
  };
  return h;
}

const change = (version: number, config: object, id = 1) => ({
  change: { id, version, config },
});

test("the dashboard opens beside the YAML, at the view of the cursor", async (t) => {
  const h = preview(t);
  const at = h.doc.positionAt(board.indexOf("Boxes"));
  h.editor.selection = new vscode.Selection(at, at);
  await h.run();
  assert.equal(fake.opened.length, 1);
  assert.match(
    fake.opened[0].url,
    /^https:\/\/home\.example\/spook-draft-[a-f0-9]{32}\/1$/,
  );
  assert.equal(fake.opened[0].openToSide, true);
  assert.equal(fake.focused.at(-1).viewColumn, 1, "the keyboard goes back");
  assert.deepEqual(h.sent, [], "nobody is there to hear it yet");

  await h.page({ ready: true });
  const [draft] = h.of("draft");
  assert.equal(draft.config.views[0].cards[0].entity, "light.couch");
  assert.deepEqual(h.of("point"), [
    { version: draft.version, path: ["views", 1, "cards", 0], moved: true },
  ]);
});

test("typing goes over once it pauses, and a comment without the cards", async (t) => {
  const h = preview(t);
  await h.open();
  for (const letter of "abcd") {
    await h.replace("Hall", "Hall" + letter);
    await h.wait(200);
  }
  assert.equal(h.of("draft").length, 1);
  await h.wait(300);
  assert.equal(h.of("draft").length, 2);
  assert.equal(h.of("draft")[1].config.views[0].title, "Halldcba");

  await h.replace("# Above", "# Right above");
  await h.wait(300);
  assert.deepEqual(h.of("draft")[2], {
    version: h.of("draft")[1].version + 1,
    held: false,
  });

  // A page that needs long to draw gets less of it.
  await h.hears({ shown: 700 });
  await h.replace("Attic", "Loft");
  await h.wait(1300);
  assert.equal(h.of("draft").length, 3);
  await h.wait(100);
  assert.equal(h.of("draft").length, 4);
});

test("a typo keeps the last version, says so once, and goes away again", async (t) => {
  const h = preview(t);
  await h.open();
  await h.replace("views:", "views: [");
  await h.wait(300);
  assert.deepEqual(h.of("note"), ["mistake"]);
  assert.equal(h.of("draft").length, 1);

  await h.replace("views: [", "views:");
  await h.wait(300);
  assert.equal(h.of("draft").length, 2, "the page hears that it is fine");
});

test("a change on the page is one small edit in the YAML", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version, config }] = h.of("draft");
  const next = structuredClone(config);
  next.views[0].cards[0].entity = "light.lamp";
  await h.hears(change(version, next));
  assert.equal(h.text(), board.replace("light.couch", "light.lamp"));
  assert.deepEqual(h.of("answer"), [
    { id: 1, ok: true, version: version + 1, same: true },
  ]);
  await h.wait(5000);
  assert.equal(h.of("draft").length, 1, "the page has that already");
});

test("typing and a change on the page at once: both stay", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version, config }] = h.of("draft");
  await h.replace("Boxes", "Old boxes");
  const next = structuredClone(config);
  next.views[0].cards[0].entity = "light.lamp";
  await h.hears(change(version, next));
  const both = board
    .replace("light.couch", "light.lamp")
    .replace("Boxes", "Old boxes");
  assert.equal(h.text(), both);
  assert.equal(h.of("answer")[0].same, false);
  assert.equal(
    h.of("draft").at(-1).config.views[1].cards[0].content,
    "Old boxes",
  );

  // The same part on both sides: what is typed stays.
  await h.replace("light.lamp", "light.sofa");
  const other = structuredClone(next);
  other.views[0].cards[0].entity = "light.other";
  await h.hears(change(version, other, 2));
  assert.deepEqual(h.of("answer")[1], {
    id: 2,
    ok: false,
    reason: "moved_on",
  });
  assert.ok(h.text().includes("light.sofa"));
});

test("a draft that opens again with other text is a newer draft", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version, config }] = h.of("draft");
  await h.reopen(board.replace("title: Hall", "path: hall\n    title: Hall"));
  const next = structuredClone(config);
  next.views[0].title = "Porch";
  await h.hears(change(version, next));
  assert.equal(h.of("answer")[0].ok, true);
  assert.match(h.text(), /path: hall\n    title: Porch\n/);
  await h.reopen(board);
  await h.wait(300);
  assert.equal(h.of("draft").at(-1).config.views[0].title, "Hall");
});

test("typing while the edit goes in means planning it once more", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version, config }] = h.of("draft");
  const next = structuredClone(config);
  next.views[0].cards[0].entity = "light.lamp";

  const { apply } = fake;
  let refusals = 0;
  fake.apply = async (edit: unknown) => {
    if (refusals++) return apply(edit);
    await h.replace("Attic", "Loft");
    return false;
  };
  await h.hears(change(version, next));
  await h.wait(0);
  assert.equal(
    h.text(),
    board.replace("light.couch", "light.lamp").replace("Attic", "Loft"),
  );

  // And without typing it is VS Code that does not want it.
  fake.apply = async () => false;
  const { version: now, config: seen } = h.of("draft").at(-1);
  const third = structuredClone(seen);
  third.views[0].title = "Other";
  await h.hears(change(now, third, 3));
  assert.deepEqual(h.of("answer").at(-1), {
    id: 3,
    ok: false,
    reason: "locked",
  });
});

test("an edit that goes wrong does not stop the ones after it", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version, config }] = h.of("draft");
  const next = structuredClone(config);
  next.views[0].cards[0].entity = "light.lamp";

  const { apply } = fake;
  fake.apply = async () => {
    fake.apply = apply;
    throw new Error("The window is closing");
  };
  await h.hears(change(version, next, 1));
  await h.hears(change(version, next, 2));
  assert.deepEqual(
    h.of("answer").map(({ id, ok, reason }) => [id, ok, reason]),
    [
      [1, false, "locked"],
      [2, true, undefined],
    ],
  );
  assert.equal(h.text(), board.replace("light.couch", "light.lamp"));
});

test("selecting a card shows its YAML and leaves the keyboard where it is", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version }] = h.of("draft");
  const focused = fake.focused.length;
  await h.hears({ select: { version, path: ["views", 1, "cards", 0] } });
  assert.equal(
    h.doc.offsetAt(h.editor.selection.active),
    board.indexOf("type: markdown"),
  );
  assert.equal(fake.focused.length, focused);

  // Its own tab is behind another one. That one comes up without the focus.
  window.visibleTextEditors = [];
  await h.hears({ select: { version, path: ["views", 0] } });
  assert.equal(fake.focused.at(-1).preserveFocus, true);
  for (const path of ["views", null, ["views", 9], [{}]])
    await h.hears({ select: { version, path } });
});

test("the cursor is followed, and a change that moves it along is not", async (t) => {
  const h = preview(t);
  await h.open();
  await h.cursor("Boxes", 1);
  const last = h.of("point").at(-1);
  assert.deepEqual([last.path, last.moved], [["views", 1, "cards", 0], true]);
  await h.cursor("markdown");
  assert.equal(h.of("point").at(-1), last);
});

test("a lost connection keeps the preview, and it catches up", async (t) => {
  const h = preview(t);
  await h.open();
  await h.connect(undefined, address);
  await h.replace("Hall", "Porch");
  await h.wait(5000);
  assert.equal(h.of("draft").length, 1);
  assert.equal(h.beside.length, 1);

  await h.connect(h.home());
  await h.page({ ready: true });
  assert.equal(h.of("draft").at(-1).config.views[0].title, "Porch");
  assert.equal(fake.opened.length, 1);

  // Spook that reloads in Home Assistant forgot about it.
  await h.page({ not_loaded: true });
  await h.wait(3000);
  await h.page({ ready: true });
  assert.equal(h.of("draft").length, 3);
});

test("an old connection that fails leaves the clock of the new one alone", async (t) => {
  const h = preview(t);
  await h.open();
  let fail = (_error: Error) => {};
  h.holdSubscription(new Promise((_, reject) => (fail = reject)));
  await h.connect(h.home());
  await h.connect(h.home());
  fail(new Error("Gone"));
  await h.wait(0);

  // The page never comes back. So the preview ends, like any other.
  await h.wait(10 * 60_000);
  assert.equal(h.stops(), 1);
});

test("signing out, another home and a closed draft end the preview", async (t) => {
  const h = preview(t);
  await h.open();
  await h.connect();
  assert.equal(h.beside.length, 0, "nothing of a home stays");
  assert.equal(h.stops(), 1);

  await h.connect(h.home());
  await h.open();
  await h.connect(h.home("https://other.example/"));
  assert.equal(h.of("end").at(-1), "home");
  assert.equal(h.beside.length, 0);

  await h.connect(h.home());
  await h.open();
  window.tabGroups.all[0].tabs = [];
  fire("tabs", { closed: [{}] });
  await h.wait(500);
  assert.equal(h.of("end").at(-1), "closed");
  assert.equal(h.beside.length, 1, "no tab goes away by itself");
  await h.hears(change(1, {}));
  assert.equal(h.text(), board);
});

test("a draft that moves to another group keeps its preview", async (t) => {
  const h = preview(t);
  await h.open();
  fire("tabs", { closed: [{}] });
  await h.wait(500);
  assert.deepEqual(h.of("end"), []);
});

test("a page that stays away is gone, one that reloads is not", async (t) => {
  const h = preview(t);
  await h.open();
  await h.page({ ready: false });
  await h.wait(59_000);
  await h.page({ ready: true });
  assert.equal(h.of("draft").length, 2);
  await h.page({ ready: false });
  await h.wait(60_000);
  assert.equal(h.stops(), 1);
});

test("the command again gives a new page in place of the old one", async (t) => {
  const h = preview(t);
  await h.open();
  await h.open();
  assert.deepEqual(h.of("end"), ["closed"]);
  assert.equal(h.beside.length, 1);
  assert.notEqual(fake.opened[0].url, fake.opened[1].url);
});

test("something from another address waits for one yes", async (t) => {
  const h = preview(t, {
    text: board.replace("Boxes", "'![a](https://example.com/a.png)'"),
  });
  await h.open();
  assert.equal(h.of("draft")[0].held, true);
  assert.doesNotMatch(JSON.stringify(h.sent), /example\.com\/a/);
  await h.hears({ allow: true });
  assert.equal(h.of("draft")[1].held, false);
  await h.replace("a.png", "b.png");
  await h.wait(300);
  assert.equal(h.of("draft")[2].held, false);
  assert.match(JSON.stringify(h.sent.at(-1)), /point/);
});

const why = () =>
  /class="why"><p>([^<]*)/.exec(fake.panel?.webview.html ?? "")?.[1];

test("without the real dashboard there is a sketch that says why", async (t) => {
  const h = preview(t);
  await h.connect();
  await h.run();
  assert.match(why()!, /Connect to Home Assistant/);

  await h.connect(h.home(address, []));
  await h.run();
  assert.match(why()!, /Spook/);
  assert.equal(fake.opened.length, 0);

  await h.connect(h.home());
  await h.open();
  assert.equal(fake.panel, undefined, "the sketch makes room");
  await h.hears({ missing: true });
  assert.match(why()!, /this version of Home Assistant/);
  assert.deepEqual(h.of("end"), ["unsupported"]);
  assert.equal(h.beside.length, 0);
});

test("a dashboard that is too large stays a sketch", async (t) => {
  const h = preview(t);
  await h.open();
  // It is about what goes over the line, and one sign can be three bytes.
  await h.replace("Boxes", "家".repeat(1_200_000));
  await h.wait(300);
  assert.deepEqual(h.of("note"), ["large"]);
  await h.replace("Hall", "Porch");
  await h.wait(300);
  assert.equal(fake.said.length, 1, "VS Code says it once");
  assert.match(fake.said[0], /too large/);
  await h.run();
  assert.match(why()!, /too large/);
});

test("without a browser tab a button opens the real one in a browser", async (t) => {
  const h = preview(t);
  for (const broken of [false, true]) {
    fake.commands = broken ? ["workbench.action.browser.open"] : [];
    fake.broken = broken;
    await h.run();
    assert.match(why()!, /no browser tab here/);
  }
  fake.press("browser");
  await h.wait(0);
  await h.wait(0);
  assert.match(fake.outside[0], /\/spook-draft-[a-f0-9]{32}\/0$/);
  await h.page({ ready: true });
  assert.equal(h.of("draft").length, 1);
});

test("a dashboard never goes to another home than its own", async (t) => {
  const h = preview(t, { uri: "file:///home/board.yaml" });
  const elsewhere = h.home("https://cabin.example/");

  // The sketch is still there after connecting to another home.
  fake.commands = [];
  await h.run();
  await h.connect(elsewhere);
  fake.press("browser");
  await h.wait(0);
  await h.wait(0);
  assert.deepEqual(fake.outside, []);
  assert.match(why()!, /Link this folder/);

  // The home changes while VS Code looks for a browser tab.
  await h.connect(h.home());
  fake.commands = ["workbench.action.browser.open"];
  fake.beforeCommands = () => h.connect(elsewhere);
  t.after(() => (fake.beforeCommands = undefined));
  await h.run();
  assert.equal(fake.opened.length, 0);
  assert.deepEqual(h.sent, []);
});

test("what is on this computer does not run in the home yet", async (t) => {
  const picture = board.replace("Boxes", "'![a](https://example.com/a.png)'");
  const uri = "file:///home/board.yaml";
  const file = preview(t, { text: picture, uri });
  await file.open();
  assert.equal(file.of("draft")[0].held, true);
});

test("what Home Assistant loaded runs there already", async (t) => {
  const content = "![a](https://example.com/a.png)";
  const h = preview(t, {
    text: board.replace("Boxes", `'${content}'`),
    uri: "file:///home/board.yaml",
    loaded: { wall: { views: [{ cards: [{ type: "markdown", content }] }] } },
  });
  await h.open();
  assert.equal(h.of("draft")[0].held, false);
  await h.replace("a.png", "b.png");
  await h.wait(300);
  assert.equal(h.of("draft")[1].held, true);
});

test("a new template says where the page can load from", async (t) => {
  const saved = board.replace("Boxes", "'![a](https://example.com/a.png)'");
  const h = preview(t, { text: saved, saved });
  await h.open();
  assert.equal(h.of("draft")[0].origins, undefined);
  await h.replace("Hall", "Hall {{ 1 }}");
  await h.wait(300);
  assert.deepEqual(h.of("draft")[1].origins, ["https://example.com"]);
  await h.hears({ allow: true });
  const last = h.of("draft")[2];
  assert.deepEqual([last.origins, last.allowed], [undefined, true]);
});

test("a picture that somebody adds on the page needs no yes", async (t) => {
  const waits = "'![a](https://example.com/a.png)'";
  const h = preview(t, { text: board.replace("Boxes", waits) });
  await h.open();
  const [{ version, config }] = h.of("draft");
  const next = structuredClone(config);
  const [held] = next.views[1].cards;
  assert.equal(held.reason, "held");
  const picture = { type: "picture", image: "https://example.com/b.png" };
  next.views[0].cards.push(picture);
  await h.hears(change(version, next));
  assert.equal(h.of("answer")[0].same, true);
  assert.match(h.text(), /b\.png/);

  // The one that was held back goes, and comes back. That is no yes.
  const without = structuredClone(next);
  without.views[1].cards = [];
  await h.hears(change(h.of("answer")[0].version, without, 2));
  assert.equal(h.of("answer")[1].same, true);
  assert.doesNotMatch(h.text(), /a\.png/);
  await h.hears(change(h.of("answer")[1].version, next, 3));
  assert.match(h.text(), /a\.png/);
  assert.equal(h.of("answer")[2].same, true, "it is still held back");
});

test("a background that waits is asked about in VS Code, once", async (t) => {
  const picture = (name: string) => `background: https://example.com/${name}`;
  const h = preview(t, {
    text: board.replace("title: Hall", `title: Hall\n    ${picture("a")}`),
  });
  await h.open();
  assert.equal(fake.said.length, 1);
  assert.match(fake.said[0], /everything you type after this/);
  await h.replace(picture("a"), picture("b"));
  await h.wait(300);
  assert.equal(fake.said.length, 1);
  assert.doesNotMatch(JSON.stringify(h.sent), /example\.com/);
});

test("a yes in VS Code counts for the whole preview", async (t) => {
  const h = preview(t, { text: board + "background: //example.com/a.png\n" });
  fake.answer = "Show it";
  await h.open();
  const last = h.of("draft").at(-1);
  assert.deepEqual([last.held, last.allowed], [false, true]);
  assert.equal(last.config.background, "//example.com/a.png");
});

test("somebody who lost the rights has no preview anymore", async (t) => {
  const h = preview(t);
  await h.open();
  await h.page({ ended: true });
  await h.replace("Hall", "Porch");
  await h.wait(5000);
  assert.equal(h.sent.length, 2);
  assert.deepEqual(h.of("end"), []);
  await h.open();
  assert.equal(fake.opened.length, 2, "it can start again");
});

test("a page that sends too many changes at once waits its turn", async (t) => {
  const h = preview(t);
  await h.open();
  const [{ version, config }] = h.of("draft");
  let go = () => {};
  const { apply } = fake;
  fake.apply = async (edit: unknown) => {
    await new Promise<void>((resolve) => (go = resolve));
    return apply(edit);
  };
  const next = structuredClone(config);
  next.views[0].title = "Porch";
  for (let id = 1; id <= 25; id++) void h.hears(change(version, next, id));
  await h.wait(0);
  assert.deepEqual(
    h.of("answer").map(({ id, reason }) => [id, reason]),
    [21, 22, 23, 24, 25].map((id) => [id, "moved_on"]),
  );
  fake.apply = apply;
  go();
  await h.wait(0);
});

test("messages that make no sense do nothing", async (t) => {
  const h = preview(t);
  await h.open();
  const count = h.sent.length;
  for (const message of [
    null,
    "missing",
    { change: 1 },
    { shown: "fast" },
    { allow: "yes" },
    { missing: 1 },
  ])
    await h.page({ message });
  assert.equal(h.sent.length, count);
  await h.hears(change(7, { views: [] }));
  assert.equal(h.of("answer")[0].reason, "moved_on");
  assert.equal(h.text(), board);
});
