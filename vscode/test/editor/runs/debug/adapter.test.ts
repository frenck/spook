import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Uri } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={showWarningMessage(){}, showInformationMessage(){}};
  export const Uri={parse(path){
    const url=new URL(path);
    return {scheme:url.protocol.slice(0,-1),authority:url.host,path:decodeURIComponent(url.pathname),query:url.search.slice(1),fragment:url.hash.slice(1)};
  }};
  export class EventEmitter {
    event = listener=>{ this.listener=listener; };
    fire(value){this.listener?.(value);}
    dispose(){this.listener=undefined;}
  }
`);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { debugAdapter } =
  await import("../../../../src/editor/runs/debug/adapter.ts");
hooks.deregister();
const { window } = await import(stub);
const path = "spook://draft/home%3A8123/scripts/Welcome%20home.yaml";
const uri = {
  toString: () => path,
  scheme: "spook",
  authority: "draft",
  query: "",
  fragment: "",
  path: "/home:8123/scripts/Welcome home.yaml",
} as Uri;
const visit = { runId: "private-run", path: "sequence/0" };
const changes = [{ name: "level", value: "57" }];

async function setup() {
  let seq = 0;
  const calls: unknown[] = [];
  const messages: Record<string, unknown>[] = [];
  const state = { current: true, ended: 0 };
  const source: Parameters<typeof debugAdapter>[1] = {
    domain: "script",
    key: "welcome",
    paths: new Map([
      [visit.path, 4],
      ["sequence/1", 6],
    ]),
    async inspect() {
      return changes;
    },
  };
  const adapter = debugAdapter(
    uri,
    source,
    {
      async set(paths) {
        calls.push(paths);
      },
      async resume(id, mode) {
        calls.push([id, mode]);
      },
      async close() {
        assert.fail("The owner closes the link");
      },
    },
    () => state.current,
    () => state.ended++,
  );
  adapter.onDidSendMessage((message) =>
    messages.push(message as Record<string, unknown>),
  );
  async function send(command: string, args: object = {}) {
    const id = ++seq;
    await adapter.handleMessage({
      type: "request",
      seq: id,
      command,
      arguments: args,
    });
    const reply = messages.find((m) => m.request_seq === id);
    assert.ok(reply, command);
    assert.equal(reply.command, command);
    return reply;
  }
  assert.equal((await send("initialize")).success, true);
  assert.equal((await send("launch")).success, false);
  assert.equal((await send("attach")).success, true);
  assert.ok(messages.some((m) => m.event === "initialized"));
  return { adapter, source, state, calls, messages, send };
}

test("only exact action lines in the attached virtual URI are verified and sent", async () => {
  const { send, calls } = await setup();
  const breakpoints = [
    { line: 4 },
    { line: 5 },
    { line: 6, condition: "x" },
    { line: 6, logMessage: "y" },
    { line: 6, hitCondition: "2" },
  ];
  for (const other of [
    uri.path,
    path.replace("draft", "elsewhere"),
    path + "?x",
  ]) {
    await send("setBreakpoints", { source: { path: other }, breakpoints });
  }
  assert.deepEqual(calls, []);
  const reply = await send("setBreakpoints", { source: { path }, breakpoints });
  const body = reply.body as { breakpoints: { verified: boolean }[] };
  assert.deepEqual(
    body.breakpoints.map((row) => row.verified),
    [true, false, false, false, false],
  );
  assert.deepEqual(calls, [[visit.path]]);
  await send("setBreakpoints", { source: { path }, breakpoints: [] });
  assert.deepEqual(calls, [[visit.path], []]);
  assert.equal(
    (await send("evaluate", { expression: "sensitive" })).success,
    false,
  );
});

test("only equivalent URI encodings and authority casing are accepted", async () => {
  const { send, calls } = await setup();
  for (const candidate of [
    path.replace("8123", "8124"),
    path.replace("Welcome", "welcome"),
    path + "#other",
    path.replace("home%3A8123/", "home%3A8123%2F"),
    "spook://DRAFT/home:8123/scripts/Welcome%20home.yaml",
  ]) {
    await send("setBreakpoints", {
      source: { path: candidate },
      breakpoints: [{ line: 4 }],
    });
  }
  assert.deepEqual(calls, [[visit.path]]);
});

test("threads expose only the paused action and recorded deltas with fresh handles each visit", async () => {
  const { adapter, send, calls, messages, state } = await setup();
  await adapter.hit(visit);
  const stack = await send("stackTrace", { threadId: 1 });
  assert.deepEqual(stack.body, {
    stackFrames: [
      {
        id: 1,
        name: visit.path,
        source: { name: "Welcome home.yaml", path },
        line: 4,
        column: 1,
      },
    ],
    totalFrames: 1,
  });
  assert.deepEqual((await send("scopes", { frameId: 1 })).body, {
    scopes: [
      {
        name: "Recorded variable changes",
        variablesReference: 1,
        expensive: false,
      },
    ],
  });
  assert.deepEqual((await send("variables", { variablesReference: 1 })).body, {
    variables: [{ ...changes[0], variablesReference: 0 }],
  });
  await send("stepIn", { threadId: 1 });
  await adapter.hit(visit);
  assert.equal(
    (await send("variables", { variablesReference: 1 })).success,
    false,
  );
  assert.equal((await send("continue", { threadId: 1 })).success, false);
  assert.deepEqual((await send("threads")).body, {
    threads: [{ id: 2, name: "Run 1" }],
  });
  await send("continue", { threadId: 2 });
  assert.deepEqual(calls, [
    [visit.runId, "step"],
    [visit.runId, "continue"],
  ]);
  assert.equal(messages.filter((m) => m.event === "stopped").length, 2);
  assert.ok(!JSON.stringify(messages).includes(visit.runId));
  await send("disconnect", { terminateDebuggee: true });
  adapter.dispose();
  assert.equal(state.ended, 1);
  assert.equal(messages.filter((m) => m.event === "terminated").length, 1);
});

test("stop targets the selected pause only and ignores canceled or stale picks", async () => {
  const { adapter, calls, send } = await setup();
  await adapter.hit(visit);
  await adapter.hit({ ...visit, runId: "other" });
  window.showQuickPick = async () => undefined;
  await adapter.stop();
  assert.deepEqual(calls, []);
  window.showQuickPick = async (rows: unknown[]) => {
    await send("continue", { threadId: 1 });
    await adapter.hit(visit);
    return rows[0];
  };
  await adapter.stop();
  assert.deepEqual(calls, [[visit.runId, "continue"]]);
  assert.deepEqual((await send("threads")).body, {
    threads: [
      { id: 2, name: "Run 2" },
      { id: 3, name: "Run 1" },
    ],
  });
  const labels: string[] = [];
  window.showQuickPick = async (rows: { label: string }[]) => {
    labels.push(...rows.map((row) => row.label));
    return rows[0];
  };
  await adapter.stop();
  assert.deepEqual(labels, ["Run 2", "Run 1"]);
  await adapter.stop();
  assert.deepEqual(calls, [
    [visit.runId, "continue"],
    ["other", "stop"],
    [visit.runId, "stop"],
  ]);
});

test("stale or unverifiable inspections detach without publishing variables or raw errors", async () => {
  for (const issue of ["stale", "missing", "failed"]) {
    const { adapter, source, state, messages } = await setup();
    const warnings: string[] = [];
    window.showWarningMessage = (message: string) => warnings.push(message);
    source.inspect = async () => {
      if (issue === "stale") state.current = false;
      if (issue === "failed") throw new Error("private payload");
      return issue === "missing" ? undefined : changes;
    };
    await adapter.hit(visit);
    assert.equal(state.ended, 1);
    assert.ok(!messages.some((m) => m.event === "stopped"));
    assert.equal(warnings.length, issue === "stale" ? 0 : 1);
    assert.ok(!JSON.stringify({ messages, warnings }).includes("private"));
  }
});

test("resumed label history is bounded without evicting paused runs", async () => {
  const { adapter, send } = await setup();
  await adapter.hit(visit);
  for (let i = 0; i < 129; i++) {
    await adapter.hit({ ...visit, runId: "other-" + i });
    await send("continue", { threadId: i + 2 });
  }
  await send("stepIn", { threadId: 1 });
  await adapter.hit({ ...visit, path: "sequence/1" });
  await adapter.hit({ ...visit, runId: "other-128" });
  await adapter.hit({ ...visit, runId: "other-0" });
  assert.deepEqual((await send("threads")).body, {
    threads: [
      { id: 131, name: "Run 1" },
      { id: 132, name: "Run 130" },
      { id: 133, name: "Run 131" },
    ],
  });
});
