import assert from "node:assert/strict";
import test from "node:test";

import { readTags } from "../../../src/editor/configuration/tags.ts";

const includes = (text: string) => readTags(text).includes;
const includeAt = (text: string, offset: number) =>
  readTags(text, offset).includes[0];

test("read Home Assistant file and directory tags at any nesting depth", () => {
  const text = `automation: !include automations.yaml # comment
homeassistant:
  packages: !include_dir_named packages
script: !include_dir_merge_named scripts/
scene: !include_dir_merge_list "scene files"
sensor:
  - !include_dir_list 'one''s sensors'
`;
  assert.deepEqual(
    includes(text).map(({ tag, directory, path, start, end }) => [
      tag,
      directory,
      path,
      text.slice(start, end),
    ]),
    [
      ["!include", false, "automations.yaml", "automations.yaml"],
      ["!include_dir_named", true, "packages", "packages"],
      ["!include_dir_merge_named", true, "scripts/", "scripts/"],
      ["!include_dir_merge_list", true, "scene files", '"scene files"'],
      ["!include_dir_list", true, "one's sensors", "'one''s sensors'"],
    ],
  );
});

test("ignore tag lookalikes, other tags, templates, keys and block values", () => {
  assert.deepEqual(
    includes(`# !include example.yaml
message: "!include in a string"
template: >-
  !include message.yaml
password: !secret token
value: !input device
other: !include_dir_merge something
dynamic: !include "{{ path }}"
empty: !include
block: !include |
  something
!include key: value
`),
    [],
  );
});

test("place completion edits at a missing value without replacing comments", () => {
  const text = "automation: !include   # file\r\nscript: !include scripts.yaml";
  const cursor = text.indexOf("   ") + 1;
  assert.deepEqual(includeAt(text, cursor), {
    tag: "!include",
    directory: false,
    path: "",
    start: cursor,
    end: cursor,
  });
  assert.equal(includeAt(text, text.indexOf("file")), undefined);
  assert.equal(includeAt(text, text.indexOf("!include")), undefined);
  assert.equal(includeAt(text, text.length)?.path, "scripts.yaml");
  assert.deepEqual(
    includes(text).map((item) => item.path),
    ["scripts.yaml"],
  );
});

test("an unfinished quote cannot select later lines or become a link", () => {
  for (const quote of ["'", '"']) {
    const prefix = "script: !include " + quote + "folder/";
    const text = prefix + "\nother: value\n";
    assert.deepEqual(includes(text), []);
    assert.deepEqual(includeAt(text, prefix.length), {
      tag: "!include",
      directory: false,
      path: "folder/",
      start: prefix.indexOf(quote),
      end: prefix.length,
    });
    assert.equal(includeAt(text, text.indexOf("value")), undefined);
  }
});

test("complete the whole quoted value and leave a broken sibling alone", () => {
  const text = 'script: !include "test dir/one.yaml" # included\nother: [';
  const hit = includeAt(text, text.indexOf("dir"));
  assert.ok(hit);
  assert.equal(text.slice(hit.start, hit.end), '"test dir/one.yaml"');
  assert.equal(hit.path, "test dir/one.yaml");
});

test("only actual secret references yield key ranges", () => {
  const text = `password: !secret 'front door' # !secret ignored
other: "!secret quoted"
text: |-
  !secret block
more: [!secret another, !include group.yaml]
`;
  const refs = readTags(text);
  assert.deepEqual(
    refs.secrets.map(({ name, start, end }) => [name, text.slice(start, end)]),
    [
      ["front door", "'front door'"],
      ["another", "another"],
    ],
  );
  assert.equal(refs.includes[0].path, "group.yaml");
});
test("complete empty and unfinished secret keys without replacing the next line", () => {
  for (const value of ["", "''", '""', "'fo", '"fo', "fo"]) {
    const prefix = "password: !secret " + value;
    const text = prefix + "\nnext: field";
    const tags = readTags(text, prefix.length);
    assert.equal(tags.missingSecretKeys, undefined);
    const [ref] = tags.secrets;
    assert.equal(text.slice(ref.start, ref.end), value);
  }
});

test("empty secret keys mark only the tag and never become catalog lookups", () => {
  for (const text of [
    "!secret",
    "password: !secret # choose a key",
    "password: !secret ''",
    '# 👻\r\n- !secret ""',
    "keys: [!secret '', '!secret']",
  ]) {
    const start = text.indexOf("!secret");
    assert.deepEqual(readTags(text), {
      includes: [],
      secrets: [],
      missingSecretKeys: [{ start, end: start + "!secret".length }],
    });
  }
});

test("mark direct root sequence items only for project scans", () => {
  const text = `- !include first.yaml
- actions:
    - !include nested.yaml
- !include second.yaml`;
  assert.deepEqual(
    includes(text).map((link) => link.rootItem),
    [true, undefined, true],
  );
  assert.equal(includeAt(text, text.indexOf("first"))?.rootItem, undefined);
  assert.equal(
    includes("automation:\n  - !include first.yaml")[0].rootItem,
    undefined,
  );
});

test("trace integrations inside packages without recognizing nested action data", () => {
  const text = `homeassistant:
  packages:
    kitchen:
      template evening:
        - !include template.yaml
      script:
        wake: !include wake.yaml
        sleep:
          sequence:
            - !include step.yaml
      automation:
        - actions:
            - data:
                template: !include data.yaml
    room: !include room.yaml`;
  assert.deepEqual(
    includes(text).map(({ path, area, domain }) => [path, area, domain]),
    [
      ["template.yaml", "template", "template"],
      ["wake.yaml", "script", "script"],
      ["step.yaml", undefined, undefined],
      ["data.yaml", undefined, undefined],
      ["room.yaml", "package", undefined],
    ],
  );
  assert.ok(
    readTags(text, undefined, "fragment").includes.every(
      (link) => !link.domain && !link.area,
    ),
  );
});

test("package directories require mappings and retain their container when forwarded", () => {
  for (const tag of ["!include_dir_list", "!include_dir_merge_list"]) {
    assert.equal(
      includes("homeassistant:\n  packages: " + tag + " rooms")[0].area,
      undefined,
    );
    assert.equal(
      readTags(tag + " rooms", undefined, "packages").includes[0].area,
      undefined,
    );
  }
  for (const scope of ["homeassistant", "package", "packages"])
    assert.equal(
      readTags("!include_dir_merge_named rooms", undefined, scope).includes[0]
        .area,
      scope,
    );
});

test("mark just the include tag for absent and quoted empty paths", () => {
  const text = `# 👻
automation: !include # add a path
script: !include_dir_merge_named ''
other:
  - !include_dir_list ""
  - !include_dir_named # !include_dir_named
    ''
more: [!include_dir_merge_list, !include ok.yaml]`;
  const refs = readTags(text);
  assert.deepEqual(
    refs.missingPaths,
    [
      "!include",
      "!include_dir_merge_named",
      "!include_dir_list",
      "!include_dir_named",
      "!include_dir_merge_list",
    ].map((tag) => ({
      start: text.indexOf(tag),
      end: text.indexOf(tag) + tag.length,
    })),
  );
  assert.deepEqual(
    refs.includes.map((link) => link.path),
    ["ok.yaml"],
  );
  const root = "# !include\r\n!include";
  assert.deepEqual(readTags(root).missingPaths, [
    { start: root.lastIndexOf("!"), end: root.length },
  ]);
});

test("omit missing paths in completion and for unrelated or unfinished tags", () => {
  const text = "item: !include ";
  assert.deepEqual(readTags(text, text.length), {
    includes: [
      {
        tag: "!include",
        directory: false,
        path: "",
        start: text.length,
        end: text.length,
      },
    ],
    secrets: [],
  });
  assert.deepEqual(
    readTags(`!include key: value
other: !secret
text: "!include"
unknown: !include_directory
broken: !include '`),
    { includes: [], secrets: [], missingSecretKeys: [{ start: 27, end: 34 }] },
  );
});
