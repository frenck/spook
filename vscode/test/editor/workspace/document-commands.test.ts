import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {};
  export class Uri {}
`);
const { commands, window, Uri } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { openCommand, documentCommands } =
  await import("../../../src/editor/workspace/document-commands.ts");
hooks.deregister();

test("a dirty linked file offers review without retrying the original command", async () => {
  for (const mode of ["dismiss", "review", "failed", "missing"]) {
    const events: string[] = [];
    let run!: () => Promise<void>;
    commands.registerCommand = (_name: string, handler: typeof run) => {
      run = handler;
    };
    window.showWarningMessage = (message: string, ...choices: string[]) => {
      assert.equal(message, "Unsaved linked file");
      assert.deepEqual(choices, ["Review File"]);
      events.push("warning");
      if (mode !== "dismiss") return choices[0];
    };
    window.showInformationMessage = (message: string) => events.push(message);
    window.showErrorMessage = (message: string) =>
      events.push("error: " + message);
    async function review() {
      events.push("review");
      if (mode === "failed") throw new Error("private file path");
    }
    openCommand("test", async () => {
      events.push("command");
      throw Object.assign(new Error("Unsaved linked file"), {
        code: "linked_file_dirty",
        review: mode === "missing" ? null : review,
      });
    });
    await run();
    const expected = [
      "command",
      mode === "missing" ? "error: Unsaved linked file" : "warning",
    ];
    if (mode === "review" || mode === "failed") expected.push("review");
    if (mode === "failed")
      expected.push("Could not open the linked file for review.");
    assert.deepEqual(events, expected);
  }
});

test("an unconfirmed save says that it is not certain, and that Spook will look", async () => {
  const doc = { uri: { scheme: "spook" }, isClosed: false };
  const draft = { busy: false };
  const events: string[] = [];
  let run!: () => Promise<void>;
  commands.registerCommand = (_name: string, handler: typeof run) => {
    run = handler;
  };
  window.activeTextEditor = { document: doc };
  window.showWarningMessage = (message: string, ...choices: unknown[]) => {
    assert.match(message, /may be saved already.*checks it when the home is/);
    assert.deepEqual(choices, []);
    events.push("warning");
  };
  const { command } = documentCommands(
    { file: () => ({ draft }) } as unknown as Parameters<
      typeof documentCommands
    >[0],
    () => undefined,
    async () => undefined,
    () => {},
    () => false,
  );
  command("saveDocument", async () => {
    events.push("save");
    throw Object.assign(new Error("lost reply"), { code: "uncertain_save" });
  });
  await run();
  assert.deepEqual(events, ["save", "warning"]);
  assert.equal(draft.busy, false);
});

test("a command knows whether a button or a shortcut asked for it", async () => {
  const uri = Object.assign(new Uri(), { scheme: "spook" });
  window.activeTextEditor = { document: { uri, isClosed: false } };
  const named: boolean[] = [];
  const { onDraft } = documentCommands(
    { file: () => ({ draft: { busy: false } }) } as unknown as Parameters<
      typeof documentCommands
    >[0],
    () => undefined,
    async () => undefined,
    () => {},
    () => false,
  );
  const run = onDraft("saveDocument", async (_doc, _draft, button) => {
    named.push(button);
  });
  await run();
  await run(uri);
  assert.deepEqual(named, [false, true]);
});

test("denied saves explain that the draft remains open without retrying", async () => {
  let run!: () => Promise<void>;
  commands.registerCommand = (_name: string, handler: typeof run) => {
    run = handler;
  };
  window.activeTextEditor = {
    document: { uri: { scheme: "spook" }, isClosed: false },
  };
  const events: string[] = [];
  window.showErrorMessage = (message: string) => events.push(message);
  const { command } = documentCommands(
    { file: () => ({ draft: { busy: false } }) } as unknown as Parameters<
      typeof documentCommands
    >[0],
    () => undefined,
    async () => undefined,
    () => {},
    () => false,
  );
  command("saveDocument", async () => {
    events.push("save");
    throw Object.assign(new Error("private response"), {
      code: "unauthorized",
    });
  });
  await run();
  assert.equal(events.length, 2);
  assert.equal(events[0], "save");
  assert.match(
    events[1],
    /denied access.*draft is still open.*administrator account/,
  );
  assert.doesNotMatch(events[1], /private response/);
});

test("one command serves the draft or the configuration file in the editor", async () => {
  const uri = (scheme: string, path: string) =>
    Object.assign(new Uri(), {
      scheme,
      toString: () => scheme + ":" + path,
    });
  const draftUri = uri("spook", "/dashboards/hall.yaml");
  const fileUri = uri("file", "/config/hall.yaml");
  const events: string[] = [];
  let configuration = true;
  let run!: (target?: unknown) => Promise<void>;
  commands.registerCommand = (_name: string, handler: typeof run) => {
    run = handler;
  };
  window.showErrorMessage = (message: string) => events.push(message);
  const { command } = documentCommands(
    {
      mounted: { path: () => undefined },
      file: () => ({ draft: { busy: false } }),
    } as unknown as Parameters<typeof documentCommands>[0],
    () => undefined,
    async () => undefined,
    () => {},
    () => configuration,
  );
  command(
    "viewDashboard",
    async () => void events.push("draft"),
    async () => {
      events.push("file");
      throw new Error("not a dashboard");
    },
  );
  const open = (active: unknown) => {
    window.activeTextEditor = { document: { uri: active } };
  };

  open(draftUri);
  await run();
  await run(draftUri);
  assert.deepEqual(events.splice(0), ["draft", "draft"]);

  // A file reports its own problem, from the palette and from a menu.
  open(fileUri);
  await run();
  await run(fileUri);
  assert.deepEqual(events.splice(0), [
    "file",
    "not a dashboard",
    "file",
    "not a dashboard",
  ]);

  // Another file than the one in the editor never gets the result of this one.
  await run(uri("file", "/config/kitchen.yaml"));
  configuration = false;
  await run();
  window.activeTextEditor = undefined;
  await run();
  assert.deepEqual(
    events,
    Array.from({ length: 3 }, () => "Select a Spook draft first."),
  );
});

test("a new draft can be validated, but not renamed before it is saved", async () => {
  window.activeTextEditor = {
    document: { uri: { scheme: "spook" }, isClosed: false },
  };
  const events: string[] = [];
  window.showErrorMessage = (message: string) => events.push(message);
  const { onDraft } = documentCommands(
    {
      file: () => ({ draft: { busy: false, isNew: true } }),
    } as unknown as Parameters<typeof documentCommands>[0],
    () => undefined,
    async () => undefined,
    () => {},
    () => false,
  );
  for (const name of ["validateDraft", "renameDocument"]) {
    await onDraft(name, async () => void events.push(name))();
  }
  assert.deepEqual(events, [
    "validateDraft",
    "Save this draft to Home Assistant first.",
  ]);
});
