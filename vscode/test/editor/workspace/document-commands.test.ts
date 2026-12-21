import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {};
  export class Uri {}
`);
const { commands, window } = await import(stub);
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

test("an unconfirmed save offers comparison of the original tab without retrying", async () => {
  for (const mode of ["compare", "dismiss", "closed"]) {
    const doc = { uri: { scheme: "spook" }, isClosed: false };
    const draft = { busy: false };
    const events: string[] = [];
    let run!: () => Promise<void>;
    commands.registerCommand = (_name: string, handler: typeof run) => {
      run = handler;
    };
    window.activeTextEditor = { document: doc };
    window.showWarningMessage = (message: string, ...choices: string[]) => {
      assert.match(message, /may have saved/);
      assert.deepEqual(choices, [{ title: "Compare with Saved" }]);
      assert.equal(draft.busy, false);
      events.push("warning");
      if (mode === "closed") doc.isClosed = true;
      if (mode !== "dismiss") return choices[0];
    };
    window.showTextDocument = (target: unknown) => assert.equal(target, doc);
    commands.executeCommand = (command: string, uri: unknown) => {
      assert.equal(uri, doc.uri);
      events.push(command);
    };
    const register = documentCommands(
      { file: () => ({ draft }) } as unknown as Parameters<
        typeof documentCommands
      >[0],
      () => undefined,
      async () => undefined,
      () => {},
    );
    register("saveDocument", async () => {
      events.push("save");
      throw Object.assign(new Error("lost reply"), { code: "uncertain_save" });
    });
    await run();
    assert.deepEqual(
      events,
      mode === "compare"
        ? ["save", "warning", "spook.compareDocument"]
        : ["save", "warning"],
    );
  }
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
  const register = documentCommands(
    { file: () => ({ draft: { busy: false } }) } as unknown as Parameters<
      typeof documentCommands
    >[0],
    () => undefined,
    async () => undefined,
    () => {},
  );
  register("saveDocument", async () => {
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
