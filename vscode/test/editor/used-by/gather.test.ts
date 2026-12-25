import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { project } from "../../../src/editor/configuration/project.ts";
import type { DocumentRef } from "../../../src/editor/drafts/draft.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { SearchFile } from "../../../src/editor/search/home-search.ts";
import type { Folder } from "../../../src/editor/used-by/files.ts";
import { countUsers, findingsOf } from "../../../src/editor/used-by/gather.ts";
import { homeReader } from "../../../src/editor/used-by/home.ts";
import type { Page } from "../../../src/editor/used-by/pages.ts";
import {
  blueprintSubject,
  macroSubjects,
  scriptSubject,
  type Subject,
} from "../../../src/editor/used-by/subjects.ts";

type Files = Record<string, string>;

async function folder(files: Files): Promise<Folder> {
  const data = await project({
    read: async (path) => files[path],
    async list(path) {
      const prefix = path ? path + "/" : "";
      const names = new Map<string, boolean>();
      for (const file of Object.keys(files)) {
        if (!file.startsWith(prefix)) continue;
        const [name, child] = file.slice(prefix.length).split("/");
        names.set(name, !!child);
      }
      return [...names].map(([name, directory]) => ({ name, directory }));
    },
  });
  const macros = Object.entries(files).flatMap(([path, text]) =>
    path.startsWith("custom_templates/")
      ? [{ path: path.slice("custom_templates/".length), text }]
      : [],
  );
  return { data, uri: (path) => "file:///" + path, macros: { files: macros } };
}

type Item = {
  kind: DocumentRef["kind"];
  id: string;
  key: string;
  config: object;
};
type Row = Record<string, string>;
type House = { items?: Item[]; rows?: Row[]; truncated?: boolean };

// Answers like the home does: with every text that has the words in it.
function home({ items = [], rows = [], truncated = false }: House) {
  const asked: string[] = [];
  const remote = {
    home: "home",
    address: "home",
    name: "Home",
    client: {
      result: { capabilities: ["editor.search", "editor.ownership"] },
      async request(type: string, { query = "" } = {}) {
        asked.push(query || type);
        if (type === "spook/editor/ownership") return rows;
        return {
          files: items
            .filter(({ config }) => JSON.stringify(config).includes(query))
            .map((item) => ({ ...item, revision: "1" })),
          truncated,
        };
      },
    },
  } as unknown as Remote;
  return { remote, asked };
}

function automation(id: string, config: object): Item {
  return { kind: "automation", id: "automation." + id, key: id, config };
}

async function count(
  subject: Subject,
  options: House & {
    files?: Files;
    connected?: boolean;
    open?: (SearchFile & { unsaved: boolean })[];
    path?: string;
    helpers?: number;
    managed?: true;
    // Whether the file is of the home that is there.
    linked?: boolean;
  },
) {
  const { files, connected = true, open = [], path, helpers = 0 } = options;
  const reader = homeReader(() => {});
  const { remote, asked } = home(options);
  if (connected) reader.changeHome(remote, "home");
  const page: Page = {
    subjects: [subject],
    home: connected && options.linked !== false,
    folders: files ? [await folder(files)] : [],
    ...(path && { path }),
    ...(options.managed && { managed: true }),
    current: () => true,
  };
  const sources = {
    reader,
    data: () =>
      ({
        configEntries: async () =>
          Array.from({ length: helpers }, () => ({ domain: "template" })),
      }) as unknown as HomeData,
    open: () => open,
  };
  const look = () =>
    countUsers(page, subject, { many: false, exact: true }, sources);
  let counted = await look();
  for (let turn = 0; turn < 3 && !counted; turn++) {
    await reader.settled();
    counted = await look();
  }
  // The question about helpers only comes after the first answer.
  await reader.settled();
  counted = await look();
  assert.ok(counted);
  return { ...counted, asked, reader };
}

const names = ({ users }: { users: { kind: string; name: string }[] }) =>
  users.map(({ kind, name }) => kind + " " + name);

const callsHall = { actions: [{ action: "script.hall" }] };
const hall = scriptSubject("hall", "sequence: []");

test("a script has the callers of the home, each of them once", async () => {
  const found = await count(hall, {
    items: [
      automation("one", { alias: "Evening", ...callsHall }),
      automation("two", { alias: "Mentions script.hall", actions: [] }),
      {
        kind: "script",
        id: "script.attic",
        key: "attic",
        config: {
          sequence: [{ action: "script.hall" }, { action: "script.hall" }],
        },
      },
      {
        kind: "dashboard",
        id: "home-main",
        key: "home-main",
        config: {
          title: "Home",
          views: [{ cards: [{ type: "tile", entity: "script.hall" }] }],
        },
      },
    ],
  });
  assert.deepEqual(names(found), [
    "automation Evening",
    "dashboard Home",
    "script script.attic",
  ]);
  assert.deepEqual(
    [found.failed, found.onlyFiles, found.gaps],
    [false, false, []],
  );
});

test("a renamed script is found by its action and by its entity", async () => {
  const found = await count(hall, {
    rows: [
      { entity_id: "script.hallway", script_key: "hall", ownership: "managed" },
    ],
    items: [
      automation("one", { alias: "By action", ...callsHall }),
      automation("two", {
        alias: "By entity",
        actions: [
          {
            action: "script.turn_on",
            target: { entity_id: ["script.x", "script.hallway"] },
          },
        ],
      }),
    ],
  });
  assert.deepEqual(names(found), [
    "automation By action",
    "automation By entity",
  ]);
  assert.ok(found.asked.includes("script.hallway"));
});

test("a file of its own has nothing to do with the names of a home", async () => {
  const own = {
    ...files,
    "automations.yaml": `- alias: Evening
  actions:
    - action: script.turn_on
      target: {entity_id: script.hall}
`,
  };
  const rows = [
    { entity_id: "script.hallway", script_key: "hall", ownership: "managed" },
  ];
  const found = await count(hall, { files: own, rows, linked: false });
  assert.deepEqual(names(found), ["automation Evening"]);
  assert.deepEqual(found.asked, []);
});

test("a script that calls itself is not somebody else", async () => {
  const found = await count(hall, {
    items: [
      {
        kind: "script",
        id: "script.hall",
        key: "hall",
        config: { sequence: [{ action: "script.hall" }] },
      },
    ],
  });
  assert.deepEqual([names(found), found.self], [[], true]);
});

test("what is on the screen counts, not what is saved", async () => {
  const saved = automation("one", { alias: "Evening", ...callsHall });
  const open = (text: string) => [
    {
      ref: { kind: "automation" as const, id: "automation.one" },
      key: "one",
      text,
      unsaved: true,
    },
  ];
  const without = await count(hall, {
    items: [saved],
    open: open("alias: Evening\nactions: []"),
  });
  assert.deepEqual(names(without), []);

  const added = await count(hall, {
    open: open("alias: Night\nactions:\n  - action: script.hall"),
  });
  assert.deepEqual(names(added), ["automation Night"]);
  assert.equal(added.users[0].unsaved, true);

  // Halfway a word it cannot be read, so what is saved is the best there is.
  const halfway = await count(hall, {
    items: [saved],
    open: open("alias: [Evening\nactions:"),
  });
  assert.deepEqual(names(halfway), ["automation Evening"]);
});

const files = {
  "configuration.yaml":
    "automation: !include automations.yaml\nscript: !include scripts.yaml\n",
  "automations.yaml": `- id: one
  alias: Evening
  actions:
    - action: script.hall
      data: {room: hall}
- id: two
  alias: Morning
  actions: []
`,
  "scripts.yaml": "hall:\n  sequence: []\nattic:\n  sequence: []\n",
};

test("the same automation in a file and in the home is one", async () => {
  const items = [automation("one", { alias: "Evening", ...callsHall })];
  const inFile = await count(hall, { files, items });
  assert.deepEqual(names(inFile), ["automation Evening"]);
  assert.ok("path" in inFile.users[0].place);
  // From a script Home Assistant keeps, the way goes to the one it keeps.
  const managed = await count(hall, { files, items, managed: true });
  assert.ok("ref" in managed.users[0].place);
});

test("without the home only the files count, and with nothing it failed", async () => {
  const found = await count(hall, { files, connected: false });
  assert.deepEqual(names(found), ["automation Evening"]);
  assert.deepEqual([found.onlyFiles, found.failed], [true, false]);
  const nothing = await count(hall, { connected: false });
  assert.deepEqual([nothing.onlyFiles, nothing.failed], [false, true]);
});

test("says what it could not read", async () => {
  const cut = await count(hall, { truncated: true });
  assert.match(cut.gaps[0], /more YAML/);

  const rows = [{ entity_id: "automation.yaml_one", ownership: "file" }];
  const unlinked = await count(hall, { rows });
  assert.match(unlinked.gaps[0], /not linked here/);
  // With the files here, they are read, so there is nothing left out.
  assert.deepEqual((await count(hall, { rows, files })).gaps, []);

  const broken = { ...files, "automations.yaml": "- [script.hall" };
  assert.match(
    (await count(hall, { files: broken })).gaps[0],
    /every YAML file/,
  );
});

const blueprintText = `blueprint:
  name: Motion
  domain: automation
  input:
    motion: {}
`;

function blueprintAt(path: string) {
  const subject = blueprintSubject(
    "blueprints/automation/" + path,
    blueprintText,
  );
  assert.ok(subject);
  return subject;
}

function uses(path: string, input = {}) {
  return { use_blueprint: { path, input } };
}

test("the same blueprint under two paths is two blueprints", async () => {
  const items = [
    automation("one", { alias: "One", ...uses("a/motion.yaml") }),
    automation("two", { alias: "Two", ...uses("b/motion.yaml") }),
  ];
  assert.deepEqual(
    names(await count(blueprintAt("a/motion.yaml"), { items })),
    ["automation One"],
  );
  assert.deepEqual(
    names(await count(blueprintAt("b/motion.yaml"), { items })),
    ["automation Two"],
  );
});

test("a blueprint counts the home and the files together", async () => {
  const found = await count(blueprintAt("a/motion.yaml"), {
    files: {
      "configuration.yaml": "automation: !include automations.yaml",
      "automations.yaml": `- id: file
  alias: In a file
  use_blueprint:
    path: a/motion.yaml
    input: {motion: x}
`,
      "blueprints/automation/a/motion.yaml": blueprintText,
    },
    items: [
      automation("made", {
        alias: "Made in the home",
        ...uses("a/motion.yaml"),
      }),
    ],
  });
  assert.deepEqual(names(found), [
    "automation In a file",
    "automation Made in the home",
  ]);
});

test("a blueprint has users the home only knows by name", async () => {
  const rows = [
    {
      entity_id: "automation.yaml_one",
      ownership: "file",
      blueprint_path: "a/motion.yaml",
    },
  ];
  const found = await count(blueprintAt("a/motion.yaml"), { rows });
  assert.deepEqual(names(found), ["automation automation.yaml_one"]);
  assert.equal(found.users[0].calls, undefined);
});

const macroFiles = {
  "configuration.yaml": "template: !include templates.yaml\n",
  "templates.yaml": `- sensor:
    - name: Greeting
      state: "{% from 'tools.jinja' import hi %}{{ hi('a') }}"
`,
  "custom_templates/tools.jinja":
    "{% macro hi(name) %}{% endmacro %}{% macro bye() %}{{ hi('b') }}{% endmacro %}",
  "custom_templates/other.jinja":
    "{% macro hi(name) %}{% endmacro %}{% macro x() %}{{ hi('c') }}{% endmacro %}",
};

test("a macro is used by templates and by other macros", async () => {
  const [hi] = macroSubjects(macroFiles["custom_templates/tools.jinja"]);
  const found = await count(hi, {
    files: macroFiles,
    path: "tools.jinja",
    items: [
      automation("one", {
        alias: "Says hi",
        actions: [
          {
            action: "notify.me",
            data: {
              message:
                "{% import 'tools.jinja' as lib %}{{ lib.hi(name='x') }}",
            },
          },
        ],
      }),
    ],
  });
  // The macro with the same name in the other file has its own user.
  assert.equal(found.users.length, 3);
  assert.ok(names(found).includes("macro bye"));
  assert.ok(names(found).includes("automation Says hi"));
  assert.ok(!names(found).includes("macro x"));
});

test("template helpers of the home leave a doubt", async () => {
  const [, bye] = macroSubjects(macroFiles["custom_templates/tools.jinja"]);
  const options = { files: macroFiles, path: "tools.jinja" };
  assert.deepEqual((await count(bye, options)).doubts, []);
  assert.match((await count(bye, { ...options, helpers: 2 })).doubts[0], /^2/);
});

test("the change says who it no longer fits, by name", async () => {
  const text = (fields: string) => `fields:\n${fields}sequence: []\n`;
  const before = scriptSubject("hall", text("  room: {}\n"));
  const now = scriptSubject("hall", text("  area: {}\n"));
  const { users } = await count(before, { files, connected: false });
  const { findings, unchecked } = findingsOf(
    before.contract,
    now.contract,
    users,
  );
  assert.deepEqual(
    findings.map(({ misfit, users }) => [
      misfit,
      users.map(({ name }) => name),
    ]),
    [[{ reason: "gone", name: "room" }, ["Evening"]]],
  );
  assert.deepEqual(unchecked, []);
  assert.deepEqual(findingsOf(undefined, now.contract, users).findings, []);
  assert.deepEqual(findingsOf(now.contract, now.contract, users).findings, []);
});
