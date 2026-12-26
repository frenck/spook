import assert from "node:assert/strict";
import test from "node:test";

import { loadLogs } from "../../../src/editor/diagnostics/diagnostics-data.ts";
import { deferred, turns } from "../../wait-for.ts";
import { logs, manifests, refusal } from "./fixtures.ts";

// A home with a log, and the manifests it gives when asked for one. An answer
// can be one that is still on its way, or a function that throws.
function home(log: unknown, one: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const state: { log: unknown; list: unknown } = { log, list: manifests };
  const answer = async (value: unknown) =>
    typeof value === "function" ? value() : value;
  const client = {
    async request<T>(type: string, fields?: Record<string, unknown>) {
      const domain = fields?.integration as string | undefined;
      asked.push(domain ? `${type} ${domain}` : type);
      if (type === "system_log/list") return state.log as T;
      if (type === "manifest/list") return (await answer(state.list)) as T;
      if (domain && domain in one) return (await answer(one[domain])) as T;
      throw refusal("not_found");
    },
  };
  return {
    asked,
    state,
    async load() {
      const section = await loadLogs(client);
      assert.equal(section.status, "ready");
      return section.status === "ready" ? section.items : [];
    },
  };
}

const refuse = (code: string) => () => {
  throw refusal(code);
};

const failed = (...domains: string[]) =>
  domains.map((domain) => ({
    name: "homeassistant.setup",
    message: [`Setup failed for custom integration '${domain}': no luck`],
  }));

test("the integrations of a home are asked once", async () => {
  const { asked, load } = home(logs);
  await load();
  await load();
  assert.deepEqual(asked, [
    "system_log/list",
    "manifest/list",
    "system_log/list",
  ]);
});

test("an integration that did not load is asked for by name, once", async () => {
  const { asked, load } = home(failed("broken", "missing"), {
    broken: {
      domain: "broken",
      name: "Broken Lamp",
      is_built_in: false,
      version: "0.1",
      loggers: ["asyncio"],
      issue_tracker: "https://github.com/someone/broken/issues",
    },
  });
  const [broken, missing] = await load();
  await load();
  assert.deepEqual(
    asked.filter((request) => request.startsWith("manifest/get")),
    ["manifest/get broken", "manifest/get missing"],
  );
  assert.deepEqual(broken.origin?.integrations, [
    {
      domain: "broken",
      name: "Broken Lamp",
      custom: true,
      replacesBuiltIn: false,
      foundation: false,
      // It is not running, so a library cannot point at it.
      libraries: [],
      version: "0.1",
      documentation: undefined,
      issueTracker: "https://github.com/someone/broken/issues",
    },
  ]);
  assert.equal(missing.origin?.integrations[0].name, "Missing");
  assert.equal(missing.origin?.integrations[0].custom, true);
});

test("a log full of names does not become as many questions", async () => {
  const domains = Array.from({ length: 50 }, (_, index) => "made_up_" + index);
  const { asked, load } = home(failed(...domains));
  await load();
  assert.equal(
    asked.filter((request) => request.startsWith("manifest/get")).length,
    20,
  );
});

test("a home that refuses still shows its log, and is asked again later", async () => {
  for (const code of ["not_found", "unknown_command", "timeout", "unknown"]) {
    const { state, load } = home(logs);
    state.list = refuse(code);
    const [hue] = await load();
    assert.equal(hue.integration, "hue");
    assert.equal(hue.origin, undefined, code);

    state.list = manifests;
    assert.equal((await load())[0].origin?.certainty, "sure");
  }
});

// A custom copy of a built-in integration, that failed to load.
const copy = {
  domain: "lost",
  name: "Lost",
  is_built_in: false,
  overwrites_built_in: true,
};
const lost = [{ name: "homeassistant.components.lost", message: ["It broke"] }];

test("a lookup that failed leads nowhere, and is asked again", async () => {
  for (const code of ["timeout", "unknown_command", "unknown"]) {
    const answers: Record<string, unknown> = { lost: refuse(code) };
    const { asked, load } = home(lost, answers);
    assert.equal((await load())[0].origin, undefined, code);

    answers.lost = copy;
    const [{ origin }] = await load();
    assert.equal(origin?.certainty, "sure");
    assert.equal(origin.integrations[0].custom, true);
    assert.equal(asked.filter((type) => type.endsWith("lost")).length, 2);
  }
});

test("a lookup that takes long leads nowhere, and is asked once", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const { promise, resolve } = deferred<object>();
  const { asked, load } = home(lost, { lost: promise });
  for (let refresh = 0; refresh < 2; refresh++) {
    const loading = load();
    await turns();
    // The log does not wait for as long as it takes.
    context.mock.timers.tick(2000);
    assert.equal((await loading)[0].origin, undefined);
  }

  resolve(copy);
  const [{ origin }] = await load();
  assert.equal(origin?.integrations[0].custom, true);
  assert.equal(asked.filter((type) => type.endsWith("lost")).length, 1);
});

test("without an answer about one, the other is no more than a guess", async () => {
  const log = [
    {
      name: "homeassistant.components.lost",
      message: ["Error setting up entry Canal House for hue"],
    },
  ];
  const { load } = home(log, { lost: refuse("timeout") });
  const [{ origin, integration }] = await load();
  assert.equal(origin?.certainty, "probably");
  assert.deepEqual(
    origin.integrations.map(({ domain }) => domain),
    ["hue"],
  );
  assert.equal(integration, undefined);
});

test("a manifest with strange things in it does no harm", async () => {
  const { load } = home(failed("odd", "other"), {
    odd: {
      domain: "odd",
      name: 7,
      version: "1.0&template=x",
      loggers: "asyncio",
      issue_tracker: ["https://example.org"],
      documentation: "https://www.home-assistant.io.example.org/integrations/x",
    },
    other: { domain: "hue", name: "Not what was asked" },
  });
  const [odd, other] = await load();
  const [{ name, custom, ...more }] = odd.origin!.integrations;
  assert.deepEqual([name, custom], ["Odd", true]);
  assert.deepEqual(
    [more.version, more.issueTracker, more.documentation],
    [undefined, undefined, undefined],
  );
  // An answer about another one is no answer.
  assert.equal(other.origin, undefined);
});
