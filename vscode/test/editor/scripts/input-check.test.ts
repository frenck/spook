import assert from "node:assert/strict";
import test from "node:test";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { scriptInputProblems } from "../../../src/editor/scripts/input-check.ts";

function home() {
  let required = true;
  const requests: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        requests.push(type);
        if (type === "spook/editor/ownership")
          return [
            {
              entity_id: "script.renamed",
              script_key: "welcome",
              ownership: "managed",
            },
          ] as T;
        if (type === "get_services")
          return {
            script: {
              welcome: {
                fields: {
                  room: { required, default: "hall" },
                  time: { required: false },
                },
              },
            },
          } as T;
        return {} as T;
      },
    },
    ["editor.ownership"],
  );
  return {
    data,
    requests,
    change() {
      required = false;
      data.invalidateActions();
    },
  };
}
function section(text: string, start = 0) {
  return { kind: "automation" as const, start, end: start + text.length, text };
}
const direct = "actions:\n  - action: script.welcome";
const launch =
  "actions:\n  - action: script.turn_on\n    target: {entity_id: script.renamed}";
test("check both invocation styles against the current script declaration", async () => {
  const { data, change, requests } = home();
  const calls = [section(direct), section(launch, 80)];
  const issues = await scriptInputProblems(calls, data, () => false);
  assert.deepEqual(
    issues.map((issue) => [issue.start, issue.missing]),
    [
      [direct.indexOf("script."), ["room"]],
      [80 + launch.indexOf("script."), ["room"]],
    ],
  );
  assert.match(issues[1].message, /script.welcome/);
  assert.equal(requests.filter((type) => type === "get_services").length, 1);
  change();
  assert.deepEqual(await scriptInputProblems(calls, data, () => false), []);
});
test("a probable typo in a quoted variable gets one correction, with the original file offsets", async () => {
  const text = launch + "\n    data:\n      variables:\n        'rom': hall";
  const [issue, ...rest] = await scriptInputProblems(
    [section(text, 50)],
    home().data,
    () => false,
  );
  assert.equal(issue.code, "script.input_typo");
  assert.equal(issue.replacement, "room");
  assert.equal(text.slice(issue.start - 50, issue.end - 50), "rom");
  assert.deepEqual(rest, []);
});
test("allow undeclared variables, skip unresolved identities and discard cancelled checks", async () => {
  const { data, requests } = home();
  const cases = [
    direct + "\n    data: {room: kitchen, rom: hall}",
    launch.replace("renamed", "welcome"),
    launch + "\n    data: {variables: {room: test, user: me}}",
  ];
  assert.deepEqual(
    await scriptInputProblems(
      cases.map((text) => section(text)),
      data,
      () => false,
    ),
    [],
  );
  const count = requests.length;
  let checks = 0;
  assert.deepEqual(
    await scriptInputProblems([section(direct)], data, () => ++checks > 1),
    [],
  );
  assert.deepEqual(
    await scriptInputProblems([section("actions: []")], data, () => false),
    [],
  );
  assert.equal(requests.length, count);
});
