import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import { connectHome } from "../../../src/connection/session.ts";
import { editorAPI } from "../../../src/editor/drafts/api.ts";
import { Draft, entityReference } from "../../../src/editor/drafts/draft.ts";
import { attach } from "../../../src/editor/runs/debug/session.ts";
import { debugSource } from "../../../src/editor/runs/debug/source.ts";
import { inspectFrames } from "./frames.mjs";

export async function managed(home, observer) {
  assert.match(home.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { editor_version: version } = JSON.parse(
    readFileSync("dist/release.json", "utf8"),
  );
  // A release tests what it ships, without the files of the build around it.
  const contract = JSON.parse(
    execFileSync(
      "unzip",
      ["-p", "dist/spook.vsix", "extension/dist/contract.json"],
      { encoding: "utf8" },
    ),
  );
  let active = true;
  const remote = await connectHome(
    { home: home.url + "/", address: home.url + "/" },
    home.token,
    {
      version,
      contract,
      closed() {
        active = false;
      },
    },
  );
  let session;
  const errors = [];
  try {
    const ref = entityReference("script.debug_managed");
    const api = editorAPI(
      () => remote,
      async () => undefined,
    );
    const draft = new Draft(remote.home, ref, await api.open(remote.home, ref));
    const source = await debugSource(remote, draft, draft.text);
    assert.ok(source, "The saved script must have an exact source map");
    assert.equal(source.key, "debug_managed");
    assert.equal(source.domain, "script");
    const first = "sequence/0";
    const second = "sequence/1";
    const parent = "sequence/2";
    const loop = parent + "/sequence/0";
    const nested = loop + "/repeat/sequence/0";
    const branch = "sequence/3/then/0";
    const lines = draft.text.split("\n");
    assert.deepEqual(
      [...source.paths.keys()],
      [first, second, parent, loop, nested, "sequence/3", branch],
    );
    assert.match(lines[source.paths.get(first)], /^\s*level:/);
    assert.match(lines[source.paths.get(second)], /^\s*done:/);
    let pause = Promise.withResolvers();
    let scope;
    session = await attach(
      remote,
      source,
      () => active,
      (event) => pause.resolve(event),
      (message) => errors.push(message),
    );
    const list = () => observer.request("trace/debug/breakpoint/list");
    async function waitForPause(path) {
      let timer;
      try {
        const event = await Promise.race([
          pause.promise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("No debugger pause at " + path)),
              10000,
            );
          }),
        ]);
        assert.equal(event.path, path);
        scope = event.scope;
        assert.ok(scope, "Expected a current snapshot on each pause");
        assert.doesNotMatch(
          JSON.stringify(scope),
          /private text|734821|secret_code/,
        );
        pause = Promise.withResolvers();
        return event.runId;
      } finally {
        clearTimeout(timer);
      }
    }
    await session.set([first]);
    const launch = () =>
      observer.request("call_service", {
        domain: "script",
        service: "turn_on",
        target: { entity_id: ref.id },
        service_data: {
          variables: {
            samples: [
              {
                level: 42,
                note: "private text",
                secret_code: { level: 734821 },
              },
            ],
            count: 17,
            note: "private text",
            secret_code: 734821,
          },
        },
      });
    await launch();
    const runId = await waitForPause(first);
    const values = await source.inspect(runId, first);
    assert.ok(values, "Verify the paused trace against the stored script");
    function sample(rows) {
      const first = rows.find((row) => row.name === "samples")?.children?.[0];
      assert.equal(first?.name, "[0]");
      assert.deepEqual(first.children, [
        { name: "level", value: "42" },
        { name: "note", value: "Text hidden" },
      ]);
    }
    sample(values.current);
    sample(scope);
    assert.deepEqual(values.earlier, []);
    assert.ok(
      values.current.some((row) => row.name === "count" && row.value === "17"),
    );
    assert.doesNotMatch(
      JSON.stringify(values),
      /private text|734821|secret_code/,
    );
    await session.resume(runId, "step");
    assert.equal(await waitForPause(second), runId);
    const stepped = await source.inspect(runId, second);
    assert.ok(stepped);
    assert.deepEqual(stepped.current, []);
    sample(scope);
    assert.ok(scope.some((row) => row.name === "level" && row.value === "18"));
    assert.equal(stepped.earlier.length, 1);
    const [previous] = stepped.earlier;
    sample(previous.variables);
    assert.equal(previous.path, first);
    assert.equal(previous.line, source.paths.get(first));
    for (const [name, value] of [
      ["count", "17"],
      ["level", "18"],
      ["note", "Text hidden"],
    ]) {
      assert.ok(
        previous.variables.some(
          (row) => row.name === name && row.value === value,
        ),
        "Expected earlier change for " + name,
      );
    }
    assert.doesNotMatch(
      JSON.stringify(stepped),
      /private text|734821|secret_code/,
    );
    assert.equal(await source.inspect(runId, first), undefined);
    await session.set([first, nested]);
    await session.resume(runId, "continue");
    assert.equal(await waitForPause(nested), runId);
    const inside = await source.inspect(runId, nested);
    assert.ok(inside);
    const iteration = (rows) =>
      rows
        .find((row) => row.name === "repeat")
        ?.children?.find((row) => row.name === "index")?.value;
    assert.equal(iteration(inside.current), "1");
    assert.equal(iteration(scope), "1");
    await inspectFrames(
      source,
      session,
      { runId, path: nested, scope },
      parent,
      loop,
    );
    assert.ok(
      inside.earlier.some(
        (visit) =>
          visit.path === second &&
          visit.variables.some(
            (row) => row.name === "done" && row.value === "true",
          ),
      ),
    );
    await session.resume(runId, "continue");
    assert.equal(await waitForPause(nested), runId);
    const repeated = await source.inspect(runId, nested);
    assert.ok(repeated);
    assert.equal(iteration(repeated.current), "2");
    assert.equal(iteration(scope), "2");
    assert.equal(
      iteration(
        repeated.earlier.find((visit) => visit.path === nested).variables,
      ),
      "1",
    );
    assert.ok(
      repeated.earlier.some(
        (visit) =>
          visit.path === nested && visit.line === source.paths.get(nested),
      ),
    );
    await session.set([first, branch]);
    await session.resume(runId, "continue");
    assert.equal(await waitForPause(branch), runId);
    assert.ok(scope.some((row) => row.name === "done" && row.value === "true"));
    assert.ok(
      !scope.some((row) => row.name === "repeat" || row.name === "ready"),
    );
    await session.set([first]);
    await session.resume(runId, "continue");

    async function stopped(run_id, outcome) {
      const deadline = Date.now() + 10000;
      do {
        const trace = await observer.request("trace/get", {
          domain: source.domain,
          item_id: source.key,
          run_id,
        });
        if (trace.state === "stopped") {
          assert.equal(trace.script_execution, outcome);
          assert.equal(
            await source.inspect(run_id, trace.last_step),
            undefined,
          );
          return;
        }
        await delay(50);
      } while (Date.now() < deadline);
      throw new Error("Managed script did not stop");
    }
    await stopped(runId, "finished");
    await launch();
    const cancelled = await waitForPause(first);
    assert.notEqual(cancelled, runId);
    await session.resume(cancelled, "stop");
    await stopped(cancelled, "cancelled");
    // Keep an independent subscription open so Core's last-subscriber
    // cleanup cannot mask a failure to release this debugger's paused run.
    await observer.subscribe();
    try {
      await launch();
      const detached = await waitForPause(first);
      assert.equal((await observer.hit()).run_id, detached);
      await session.resume(detached, "step");
      assert.equal(await waitForPause(second), detached);
      assert.equal((await observer.hit()).node, second);
      await session.close();
      assert.deepEqual(await list(), []);
      await stopped(detached, "finished");
    } finally {
      await observer.unsubscribe();
    }
    const both = entityReference("script.debug_fixture");
    const concurrent = new Draft(
      remote.home,
      both,
      await api.open(remote.home, both),
    );
    const mapped = await debugSource(remote, concurrent, concurrent.text);
    assert.ok(mapped);
    const branches = [0, 1].map(
      (i) => "sequence/2/parallel/" + i + "/sequence/0/repeat/sequence/0",
    );
    const hits = [];
    session = await attach(
      remote,
      mapped,
      () => active,
      (hit) => hits.push(hit),
      (message) => errors.push(message),
    );
    await session.set([...branches, "sequence/3"]);
    await observer.request("call_service", {
      domain: "script",
      service: "turn_on",
      target: { entity_id: both.id },
      service_data: { variables: { seed: 3 } },
    });
    async function waitForHits(count) {
      for (let i = 0; i < 200 && hits.length < count; i++) await delay(50);
      assert.equal(hits.length, count);
    }
    await waitForHits(2);
    assert.deepEqual(hits.map((hit) => hit.path).sort(), branches);
    assert.equal(hits[0].runId, hits[1].runId);
    for (const hit of hits) {
      assert.ok(await mapped.inspect(hit.runId, hit.path));
      assert.ok(hit.scope, "Expected the full branch scope");
      const rows = new Map(hit.scope.map((row) => [row.name, row]));
      assert.equal(rows.get("lux").value, "27");
      assert.equal(rows.has("secret_code"), false);
      assert.equal(
        rows.get("repeat").children.find((row) => row.name === "item").value,
        String(hit.path === branches[0]),
      );
    }
    await session.resume(hits[0].runId, "continue");
    await waitForHits(3);
    assert.equal(hits[2].path, "sequence/3");
    await session.resume(hits[2].runId, "continue");
    await session.close();
    assert.deepEqual(await list(), []);
    console.log(
      "Verified both managed parallel breakpoints and a single run-level resume",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Verified saved script lines, private pause data, stepping, continue, stop and debugger cleanup",
    );
  } finally {
    await session?.close();
    remote.client.close();
  }
}
