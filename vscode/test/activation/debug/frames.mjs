import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Only the VS Code message channel is simulated. The adapter verifies its
// source and obtains the trace from the script currently paused in Core.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const Uri = {}, window = {showWarningMessage(message){throw Error(message)}};
  export class EventEmitter {
    event = listener=>{ this.listener=listener; };
    fire(value){this.listener?.(value);}
    dispose(){this.listener=undefined;}
  }
`);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { debugAdapter } =
  await import("../../../src/editor/runs/debug/adapter.ts");
hooks.deregister();

export async function inspectFrames(source, session, hit, parent, loop) {
  const adapter = debugAdapter(
    {
      path: "/scripts/debug_managed.yaml",
      toString: () => "spook://draft/scripts/debug_managed.yaml",
    },
    source,
    session,
    () => true,
    () => {},
  );
  let response,
    seq = 0;
  adapter.onDidSendMessage((message) => {
    if (message.type === "response") response = message;
  });
  async function send(command, args = {}) {
    await adapter.handleMessage({
      type: "request",
      seq: ++seq,
      command,
      arguments: args,
    });
    assert.equal(response?.request_seq, seq);
    assert.ok(response.success, command);
    assert.doesNotMatch(
      JSON.stringify(response),
      /private text|734821|secret_code/,
    );
    return response.body;
  }
  try {
    await send("initialize");
    await send("attach");
    await adapter.hit(hit);
    const { threads } = await send("threads");
    const { stackFrames } = await send("stackTrace", {
      threadId: threads[0].id,
    });
    assert.deepEqual(
      stackFrames.map((frame) => frame.line),
      [hit.path, loop, parent].map((path) => source.paths.get(path)),
    );
    for (const frame of stackFrames.slice(1)) {
      const { scopes } = await send("scopes", { frameId: frame.id });
      assert.equal(scopes[0].name, "Shared variables at pause");
      const { variables } = await send("variables", {
        variablesReference: scopes[0].variablesReference,
      });
      assert.ok(
        variables.some((row) => row.name === "count" && row.value === "17"),
      );
      assert.ok(
        variables.some((row) => row.name === "done" && row.value === "true"),
      );
      const repeat = variables.find((row) => row.name === "repeat");
      if (frame.line === source.paths.get(parent))
        assert.equal(repeat, undefined);
      else {
        const children = await send("variables", {
          variablesReference: repeat.variablesReference,
        });
        assert.ok(
          children.variables.some(
            (row) => row.name === "index" && row.value === "1",
          ),
        );
      }
    }
    console.log(
      "Inspected live enclosing frames and verified the repeat binding stays inside its loop",
    );
  } finally {
    adapter.dispose();
  }
}
