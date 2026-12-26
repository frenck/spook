import assert from "node:assert/strict";
import test from "node:test";

import { includeChoices } from "../../../../src/editor/configuration/includes/completion.ts";
import {
  configuration,
  project,
} from "../../../../src/editor/configuration/project.ts";
import { readTags } from "../../../../src/editor/configuration/tags.ts";

async function setup() {
  const reads: string[] = [];
  const lists: string[] = [];
  const entries = new Map([
    [
      "",
      [
        configuration,
        "rooms/",
        "Sam's room/",
        "lights.yaml",
        ".storage/",
        "secrets.yaml",
        "SECRETS.yml",
        "notes.md",
        "{{ dynamic }}/",
      ],
    ],
    [
      "rooms",
      [
        "lights.yaml",
        "Living Room/",
        "source.yaml",
        "secrets.yaml",
        ".hidden.yaml",
      ],
    ],
    ["rooms/Living Room", ['light "one".yml']],
    ["Sam's room", ["TV.yaml"]],
  ]);
  const data = await project({
    async read(path) {
      reads.push(path);
      return path === configuration ? "script: !include rooms/source.yaml" : "";
    },
    async list(path) {
      lists.push(path);
      return (entries.get(path) ?? []).map((name) => ({
        name: name.replace(/\/$/, ""),
        directory: name.endsWith("/"),
      }));
    },
  });
  async function choices(input: string, source = configuration) {
    const text = input.replace("⌖", "");
    const offset = input.indexOf("⌖");
    const ref = readTags(text, offset).includes[0];
    assert.ok(ref, input);
    const result = await includeChoices(data, source, text, offset, ref);
    return result.map((item) => {
      assert.ok(item.start <= offset && item.end >= offset);
      return {
        ...item,
        output:
          text.slice(0, item.start) +
          item.insert +
          "⌖" +
          item.trailing +
          text.slice(item.end),
      };
    });
  }
  return { choices, reads, lists };
}

test("complete partial segments relative to the including document using only directory listings", async () => {
  const { choices, reads } = await setup();
  const items = await choices("file: !include rooms/lig⌖old.yaml # keep");
  assert.deepEqual(
    items.map((item) => item.label),
    ["lights.yaml", "Living Room/", "source.yaml"],
  );
  assert.equal(items[0].filter, "lights.yaml");
  assert.equal(items[0].output, "file: !include rooms/lights.yaml⌖ # keep");
  const relative = await choices("file: !include ⌖", "rooms/source.yaml");
  assert.deepEqual(
    relative.map((item) => item.label),
    ["lights.yaml", "Living Room/"],
  );
  const parent = await choices("file: !include ../li⌖", "rooms/source.yaml");
  assert.equal(
    parent.find((item) => item.label === "lights.yaml")?.output,
    "file: !include ../lights.yaml⌖",
  );
  assert.deepEqual(reads, [configuration, "rooms/source.yaml"]);
});

test("navigate folders inside quotes and escape the final file name", async () => {
  const { choices } = await setup();
  const folder = (await choices("file: !include rooms/Liv⌖")).find(
    (item) => item.directory,
  )!;
  assert.equal(folder.output, 'file: !include "rooms/Living Room/⌖"');
  const [file] = await choices(folder.output);
  assert.equal(
    file.output,
    'file: !include "rooms/Living Room/light \\"one\\".yml⌖"',
  );
  for (const close of ["", "'"]) {
    const [item] = await choices(
      "file: !include 'Sam''s room/T⌖" + close + "\nnext: field",
    );
    assert.equal(
      item.output.replace("⌖", ""),
      "file: !include 'Sam''s room/TV.yaml'\nnext: field",
    );
  }
  const empty = await choices("file: !include⌖");
  assert.equal(empty[0].output, "file: !include rooms/⌖");
});

test("continue after typing a space in a plain filename and keep the comment separate", async () => {
  const { choices } = await setup();
  for (const suffix of ["", "# keep", " # keep", "  # keep"]) {
    const rest = suffix + "\r\nnext: field";
    const [folder] = (
      await choices("file: !include rooms/Living ⌖" + rest)
    ).filter((item) => item.directory);
    const after = suffix.startsWith("#") ? " " + rest : rest;
    assert.equal(folder.output, 'file: !include "rooms/Living Room/⌖"' + after);
    const [file] = await choices(folder.output);
    assert.equal(
      file.output,
      'file: !include "rooms/Living Room/light \\"one\\".yml⌖"' + after,
    );
  }
  const text = "file: !include rooms/Living # keep";
  assert.equal(readTags(text).includes[0].path, "rooms/Living");
  assert.deepEqual(readTags(text, text.indexOf("keep")).includes, []);
});

test("all directory tags offer only folders and preserve later segments", async () => {
  const { choices } = await setup();
  for (const tag of [
    "!include_dir_named",
    "!include_dir_list",
    "!include_dir_merge_named",
    "!include_dir_merge_list",
  ]) {
    const items = await choices(`files: ${tag} 'ro⌖'`);
    assert.ok(items.every((item) => item.directory));
    assert.deepEqual(
      items.map((item) => item.label),
      ["rooms/", "Sam's room/"],
    );
    assert.equal(items[1].output, `files: ${tag} 'Sam''s room/⌖'`);
    const [sub] = await choices(items[0].output);
    assert.equal(sub.output, `files: ${tag} 'rooms/Living Room/⌖'`);
  }
  const parents = await choices("file: !include ol⌖d/lights.yaml");
  assert.ok(parents.every((item) => item.directory));
  assert.equal(parents[0].output, "file: !include rooms/⌖lights.yaml");
  assert.equal(parents[1].output, 'file: !include "Sam\'s room/⌖lights.yaml"');
});

test("skip external, private, missing and unrelated paths without listing them", async () => {
  const { choices, lists } = await setup();
  const before = [...lists];
  for (const path of [
    "../",
    "/etc/",
    ".storage/",
    "secrets.yaml",
    "missing/",
    "vscode-remote://host/",
  ])
    assert.deepEqual(await choices("file: !include " + path + "⌖"), []);
  assert.deepEqual(await choices("file: !include ⌖", "unrelated.yaml"), []);
  assert.deepEqual(lists, before);
});

test("keep comments separate and avoid splicing an unfinished quote into later text", async () => {
  const { choices } = await setup();
  const [folder] = await choices("file: !include ⌖# keep");
  assert.equal(folder.output, "file: !include rooms/⌖ # keep");
  assert.deepEqual(await choices('file: !include "ab⌖cd\nnext: field'), []);
});
