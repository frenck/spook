import assert from "node:assert/strict";
import test from "node:test";

import { type HomeData, homeData } from "../../../src/editor/home/home-data.ts";
import {
  localScriptInputProblems,
  scriptInputProblems,
} from "../../../src/editor/scripts/input-check.ts";

function home(input = "room") {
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
                  [input]: { required, default: "hall" },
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
function drafted(data: HomeData, ...scripts: string[]): HomeData {
  return {
    ...data,
    async actions() {
      return { ...(await data.actions()), draftScripts: new Set(scripts) };
    },
  };
}
test("unsaved script fields are marked for direct and renamed calls, and only for that script", async () => {
  const { data } = home();
  const text = launch + "\n    data:\n      variables:\n        'rom': hall";
  const messages = (issues: { message: string }[]) =>
    issues.map((issue) => issue.message);
  const unsaved = drafted(data, "script.welcome");
  assert.deepEqual(
    messages(
      await scriptInputProblems(
        [section(direct), section(text, 80)],
        unsaved,
        () => false,
      ),
    ),
    [
      "Unsaved script · script.welcome marks “room” as required. This call leaves it out. Home Assistant still uses the saved script.",
      "Unsaved script · “rom” is not declared by script.welcome. Did you mean the required input “room”? Home Assistant still uses the saved script.",
    ],
  );
  assert.deepEqual(
    messages(
      await scriptInputProblems(
        [section(direct)],
        drafted(data, "script.other"),
        () => false,
      ),
    ),
    ["script.welcome marks “room” as required. This call leaves it out."],
  );
});

function removedInputs(
  fields: Record<string, unknown>,
  ...removed: string[]
): HomeData {
  const { data } = home();
  return {
    ...data,
    async actions() {
      return {
        ...(await data.actions()),
        services: { script: { welcome: { fields } } },
        removedScriptFields: new Map([["script.welcome", new Set(removed)]]),
      };
    },
  };
}

test("removing all declared fields marks only previously declared call keys in both styles", async () => {
  const data = drafted(removedInputs({}, "room", "time"), "script.welcome");
  const a = direct + "\n    data: {room: kitchen, extra: 1}";
  const b = launch + "\n    data: {variables: {'time': evening, user: me}}";
  const issues = await scriptInputProblems(
    [section(a), section(b, 200)],
    data,
    () => false,
  );
  assert.deepEqual(
    issues.map(({ code, start, end, replacement }) => [
      code,
      start,
      end,
      replacement,
    ]),
    [
      [
        "script.removed_input",
        a.indexOf("room"),
        a.indexOf("room") + 4,
        undefined,
      ],
      [
        "script.removed_input",
        200 + b.indexOf("time"),
        200 + b.indexOf("time") + 4,
        undefined,
      ],
    ],
  );
  assert.match(issues[0].message, /script.welcome no longer declares “room”/);
  assert.match(issues[1].message, /Home Assistant still uses the saved script/);
});

test("only unsaved removals are reported and existing declarations take precedence", async () => {
  const data = removedInputs({ room: {} }, "time", "room");
  const calls = [
    section(direct + "\n    data: {room: kitchen, time: evening}"),
  ];
  assert.deepEqual(
    await scriptInputProblems(
      calls,
      drafted(data, "script.other"),
      () => false,
    ),
    [],
  );
  const issues = await scriptInputProblems(
    calls,
    drafted(data, "script.welcome"),
    () => false,
  );
  assert.deepEqual(
    issues.map((issue) => issue.code),
    ["script.removed_input"],
  );
  assert.match(issues[0].message, /“time”/);
});

test("a required-input correction suppresses a duplicate removal note", async () => {
  const data = drafted(
    removedInputs({ room: { required: true } }, "rom", "time"),
    "script.welcome",
  );
  const text = direct + "\n    data: {rom: kitchen, time: evening}";
  const issues = await scriptInputProblems([section(text)], data, () => false);
  assert.deepEqual(
    issues.map((issue) => [issue.code, issue.replacement]),
    [
      ["script.input_typo", "room"],
      ["script.removed_input", undefined],
    ],
  );
});

test("fix input casing in both call styles but do not insert unquoted YAML keywords", async () => {
  for (const prefix of [
    direct + "\n    data:\n      ",
    launch + "\n    data:\n      variables:\n        ",
  ]) {
    const check = (name: string, typed: string) =>
      scriptInputProblems(
        [section(prefix + typed + ": hall")],
        home(name).data,
        () => false,
      );
    assert.deepEqual(await check("roomName", "roomName"), []);
    const [typo] = await check("roomName", "roomname");
    assert.equal(typo.replacement, "roomName");
    const [keyword] = await check("Yes", "Yess");
    assert.equal(keyword.replacement, undefined);
    assert.deepEqual(keyword.missing, ["Yes"]);
  }
});

test("check each direct local call once per declaration and skip registry targets", async () => {
  const reads: string[] = [];
  const typo = direct + "\n    data: {'rom': hall}";
  const issues = await localScriptInputProblems(
    [
      section(launch),
      section(direct, 100),
      section(typo, 200),
      section(direct + "\n    data: {room: kitchen}", 300),
    ],
    async (action) => {
      reads.push(action);
      return { room: { required: true }, extra: { required: false } };
    },
    () => false,
  );
  assert.deepEqual(reads, ["script.welcome"]);
  assert.deepEqual(
    issues.map(({ start, code, missing, replacement }) => [
      start,
      code,
      missing,
      replacement,
    ]),
    [
      [
        100 + direct.indexOf("script."),
        "script.missing_input",
        ["room"],
        undefined,
      ],
      [200 + typo.indexOf("rom"), "script.input_typo", undefined, "room"],
    ],
  );
  for (const issue of issues) {
    assert.match(issue.message, /^Local script · /);
    assert.doesNotMatch(issue.message, /saved script/);
  }
});

test("bound local reads including failures and reuse earlier results beyond the limit", async () => {
  const calls = Array.from({ length: 50 }, (_, i) =>
    section(direct + i, i * 100),
  );
  const reads: string[] = [];
  const issues = await localScriptInputProblems(
    [...calls, section(direct + "0", 5000)],
    async (action) => {
      reads.push(action);
      if (action === "script.welcome0") return { room: { required: true } };
      if (action === "script.welcome1") throw new Error("unreadable");
      return undefined;
    },
    () => false,
  );
  assert.equal(reads.length, 32);
  assert.equal(issues.length, 2);
  assert.equal(issues[1].start, 5000 + direct.indexOf("script."));
});

test("cancel local checks before reading and discard partial results during a read", async () => {
  let cancelled = true;
  let reads = 0;
  const check = () =>
    localScriptInputProblems(
      [section(direct), section(direct + "2"), section(direct + "3")],
      async () => {
        cancelled = ++reads === 2;
        return { room: { required: true } };
      },
      () => cancelled,
    );
  assert.deepEqual(await check(), []);
  assert.equal(reads, 0);
  cancelled = false;
  assert.deepEqual(await check(), []);
  assert.equal(reads, 2);
});
