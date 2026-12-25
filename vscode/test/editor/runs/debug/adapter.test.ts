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
      return { current: changes, earlier: [] };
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
      return issue === "missing"
        ? undefined
        : { current: changes, earlier: [] };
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

test("nested pauses expose enclosing YAML actions and isolate history by visit and run", async () => {
  const { adapter, source, send } = await setup();
  const parent = "sequence/1";
  const repeat = parent + "/choose/0/sequence/0";
  const leaf = repeat + "/repeat/sequence/1";
  source.paths.set(repeat, 10);
  source.paths.set(leaf, 14);
  source.inspect = async () => ({
    current: [],
    earlier: [
      { path: leaf, line: 14, variables: changes },
      { path: parent, line: 6, variables: [{ name: "count", value: "2" }] },
    ],
  });
  await adapter.hit({ ...visit, path: leaf });
  await adapter.hit({ ...visit, path: leaf, runId: "other" });
  const stack = (await send("stackTrace", { threadId: 1 })).body as {
    stackFrames: { id: number; line: number }[];
  };
  assert.deepEqual(
    stack.stackFrames.map((frame) => frame.line),
    [14, 10, 6],
  );
  const scopes = async (frameId: number) =>
    (
      (await send("scopes", { frameId })).body as {
        scopes: { name: string; variablesReference: number }[];
      }
    ).scopes;
  const rows = await scopes(stack.stackFrames[0].id);
  assert.deepEqual(
    rows.map((row) => row.name),
    [
      "Recorded variable changes",
      "Earlier change 1 · Line 14 · " + leaf,
      "Earlier change 2 · Line 6 · " + parent,
    ],
  );
  assert.deepEqual(await scopes(stack.stackFrames[1].id), []);
  assert.deepEqual(await scopes(stack.stackFrames[2].id), [rows[2]]);
  const read = () =>
    send("variables", { variablesReference: rows[1].variablesReference });
  assert.deepEqual((await read()).body, {
    variables: [{ ...changes[0], variablesReference: 0 }],
  });
  await send("continue", { threadId: 1 });
  assert.equal((await read()).success, false);
  assert.equal(
    (await send("scopes", { frameId: stack.stackFrames[2].id })).success,
    false,
  );
  assert.equal((await send("stackTrace", { threadId: 2 })).success, true);
});

test("current and earlier visits keep distinct nested variable handles until continue", async () => {
  const { adapter, source, send } = await setup();
  const recorded = (value: string) => [
    {
      name: "lights",
      value: "[…]",
      children: [
        { name: "0", value: "{…}", children: [{ name: "level", value }] },
      ],
    },
  ];
  source.inspect = async () => ({
    current: recorded("57"),
    earlier: [{ path: visit.path, line: 4, variables: recorded("23") }],
  });
  await adapter.hit(visit);
  const stack = (await send("stackTrace", { threadId: 1 })).body as {
    stackFrames: { id: number }[];
  };
  const frameId = stack.stackFrames[0].id;
  const { scopes } = (await send("scopes", { frameId })).body as {
    scopes: { variablesReference: number }[];
  };
  assert.equal(scopes.length, 2);
  const handles = new Set<number>();
  async function expand(
    variablesReference: number,
    name: string,
    value: string,
  ) {
    const reply = await send("variables", { variablesReference });
    assert.equal(reply.success, true);
    const { variables } = reply.body as {
      variables: { variablesReference: number }[];
    };
    const child = variables[0].variablesReference;
    assert.ok(Number.isInteger(child) && child > 0);
    assert.deepEqual(variables, [{ name, value, variablesReference: child }]);
    return child;
  }
  for (const [index, scope] of scopes.entries()) {
    const root = scope.variablesReference;
    const list = await expand(root, "lights", "[…]");
    const item = await expand(list, "0", "{…}");
    assert.deepEqual(
      (await send("variables", { variablesReference: item })).body,
      {
        variables: [
          {
            name: "level",
            value: index === 0 ? "57" : "23",
            variablesReference: 0,
          },
        ],
      },
    );
    assert.equal(await expand(root, "lights", "[…]"), list);
    assert.equal(await expand(list, "0", "{…}"), item);
    for (const handle of [root, list, item]) {
      assert.ok(!handles.has(handle));
      handles.add(handle);
    }
  }
  assert.equal((await send("continue", { threadId: 1 })).success, true);
  for (const variablesReference of handles) {
    assert.equal(
      (await send("variables", { variablesReference })).success,
      false,
    );
  }
});

test("current scope comes before recorded changes and expires on resume", async () => {
  const { adapter, send } = await setup();
  await adapter.hit({ ...visit, scope: [{ name: "lux", value: "12" }] });
  const result = await send("scopes", { frameId: 1 });
  const { scopes } = result.body as {
    scopes: { name: string; variablesReference: number; expensive: boolean }[];
  };
  assert.deepEqual(
    scopes.map((s) => [s.name, s.expensive]),
    [
      ["Current variables", false],
      ["Recorded variable changes", true],
    ],
  );
  const variablesReference = scopes[0].variablesReference;
  assert.deepEqual((await send("variables", { variablesReference })).body, {
    variables: [{ name: "lux", value: "12", variablesReference: 0 }],
  });
  await send("continue", { threadId: 1 });
  assert.equal(
    (await send("variables", { variablesReference })).success,
    false,
  );
});

test("enclosing frames share paused values without leaking the innermost repeat or replaying history", async () => {
  const { adapter, source, send } = await setup();
  const outer = "sequence/1";
  const inner = outer + "/repeat/sequence/0";
  const branch = inner + "/repeat/sequence/0";
  const path = branch + "/then/0";
  source.paths.set(inner, 10);
  source.paths.set(branch, 14);
  source.paths.set(path, 18);
  source.inspect = async () => ({
    current: [],
    earlier: [
      { path: outer, line: 6, variables: [{ name: "level", value: "7" }] },
    ],
  });
  const hit = (runId: string, value: string) =>
    adapter.hit({
      runId,
      path,
      scope: [
        { name: "level", value },
        {
          name: "repeat",
          value: "1 field",
          children: [{ name: "index", value: "2" }],
        },
      ],
    });
  await hit("first", "42");
  await hit("second", "87");
  const frames = async (threadId: number) => {
    const { stackFrames } = (await send("stackTrace", { threadId })).body as {
      stackFrames: { id: number }[];
    };
    return Promise.all(
      stackFrames.map(async ({ id }) => {
        const { scopes } = (await send("scopes", { frameId: id })).body as {
          scopes: { name: string; variablesReference: number }[];
        };
        return scopes;
      }),
    );
  };
  const read = (variablesReference: number) =>
    send("variables", { variablesReference });
  const [leaf, condition, loop, parent] = await frames(1);
  assert.equal(leaf[0].name, "Current variables");
  assert.equal(condition[0].name, "Shared variables at pause");
  assert.equal(condition[0].variablesReference, leaf[0].variablesReference);
  assert.deepEqual(loop, condition);
  const local = (await read(loop[0].variablesReference)).body as {
    variables: { name: string; variablesReference: number }[];
  };
  assert.equal(local.variables[1].name, "repeat");
  const index = local.variables[1].variablesReference;
  assert.deepEqual((await read(index)).body, {
    variables: [{ name: "index", value: "2", variablesReference: 0 }],
  });
  const level = (value: string) => ({
    variables: [{ name: "level", value, variablesReference: 0 }],
  });
  assert.equal(parent[0].name, "Shared variables at pause");
  assert.deepEqual(
    (await read(parent[0].variablesReference)).body,
    level("42"),
  );
  assert.deepEqual((await read(parent[1].variablesReference)).body, level("7"));
  const other = (await frames(2))[3][0].variablesReference;
  await send("continue", { threadId: 1 });
  for (const reference of [
    index,
    loop[0].variablesReference,
    parent[0].variablesReference,
    parent[1].variablesReference,
  ]) {
    assert.equal((await read(reference)).success, false);
  }
  assert.deepEqual((await read(other)).body, level("87"));
});

test("parallel branches show distinct locations but one continue releases the whole run", async () => {
  const { adapter, source, send, calls } = await setup();
  const branches = [0, 1].map(
    (i) => "sequence/0/parallel/" + i + "/sequence/0",
  );
  for (const [i, path] of branches.entries()) {
    source.paths.set(path, 8 + i);
    await adapter.hit({
      ...visit,
      path,
      scope: [{ name: "lux", value: String(i) }],
    });
  }
  for (const threadId of [1, 2]) {
    const { stackFrames } = (await send("stackTrace", { threadId })).body as {
      stackFrames: { id: number }[];
    };
    const [branch, parent] = stackFrames;
    const { scopes } = (await send("scopes", { frameId: branch.id })).body as {
      scopes: { name: string; variablesReference: number }[];
    };
    assert.equal(scopes[0].name, "Current variables");
    const { variablesReference } = scopes[0];
    assert.deepEqual((await send("variables", { variablesReference })).body, {
      variables: [
        { name: "lux", value: String(threadId - 1), variablesReference: 0 },
      ],
    });
    assert.deepEqual((await send("scopes", { frameId: parent.id })).body, {
      scopes: [],
    });
  }
  await adapter.hit({ ...visit, runId: "other" });
  assert.deepEqual((await send("threads")).body, {
    threads: [
      { id: 1, name: "Run 1 · " + branches[0] },
      { id: 2, name: "Run 1 · " + branches[1] },
      { id: 3, name: "Run 2" },
    ],
  });
  await send("continue", { threadId: 2 });
  assert.deepEqual((await send("threads")).body, {
    threads: [{ id: 3, name: "Run 2" }],
  });
  assert.equal((await send("continue", { threadId: 1 })).success, false);
  assert.deepEqual(calls, [[visit.runId, "continue"]]);
});
