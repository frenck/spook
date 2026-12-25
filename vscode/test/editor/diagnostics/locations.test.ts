import assert from "node:assert/strict";
import test from "node:test";

import {
  locationLabel,
  yamlLocations,
} from "../../../src/editor/diagnostics/locations.ts";
import { useDutch } from "../../dutch.ts";

test("preserve one-based configuration marks in report order and deduplicate parser context", () => {
  assert.deepEqual(
    yamlLocations([
      "Invalid config for 'automation' at packages/a.yaml, line 6: invalid option",
      'while parsing a block mapping\n  in "/config/packages/a.yaml", line 6, column 2\nexpected a key\n  in "/config/packages/a.yaml", line 9, column 3',
      "Setup of package 'test' at /config/configuration.yaml, line 1 failed: missing",
      "in 'blueprints/script/Hall Lights.yml', line 22, column 5",
    ]),
    [
      { path: "packages/a.yaml", line: 6 },
      { path: "packages/a.yaml", line: 9 },
      { path: "configuration.yaml", line: 1 },
      { path: "blueprints/script/Hall Lights.yml", line: 22 },
    ],
  );
});

test("never turn private, external or ambiguous paths into local targets", () => {
  for (const path of [
    "secrets.yaml",
    "pkg/SECRETS.YML",
    "/config/.storage/config.yaml",
    ".hidden.yaml",
    "../out.yaml",
    "nested/../in.yaml",
    "/config/./a.yaml",
    "nested//a.yaml",
    "//config/a.yaml",
    "/tmp/config/a.yaml",
    "/config//a.yaml",
    "file:///config/a.yaml",
    "https://home.example/config/a.yaml",
    "C:\\config\\a.yaml",
    "pkg%2Fa.yaml",
    "a?b.yaml",
    "x#y.yaml",
    "[redacted].yaml",
    "pkg/ a.yaml",
    "nested./a.yaml",
    "test.py",
    "a".repeat(300) + ".yaml",
  ]) {
    assert.deepEqual(
      yamlLocations([`at ${path}, line 1`, `in "${path}", line 1, column 2`]),
      [],
      path,
    );
  }
});

test("skip unrelated sources, malformed marks and invalid line numbers", () => {
  assert.deepEqual(
    yamlLocations([
      "file.yaml:123",
      'File "test.yaml", line 22, in check',
      "in \"test.yaml', line 2",
      "at /config/ambiguous name.yaml, line 2",
      "at test.yaml, line 0",
      "at test.yaml, line -2",
      "at test.yaml, line 1.5",
      "at test.yaml, line 123abc",
      "at test.yaml, line 1000001",
      "at test.yaml, line 123456789012345",
    ]),
    [],
  );
});

test("bound the number of distinct locations per report", () => {
  const texts = Array.from(
    { length: 50 },
    (_, i) => "at file.yaml, line " + (i + 1),
  );
  assert.deepEqual(
    yamlLocations(texts).map((item) => item.line),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test("the place of a mistake is in the language of the editor", (context) => {
  const place = { path: "packages/a.yaml", line: 6 };
  assert.equal(locationLabel(place), "packages/a.yaml, line 6");
  useDutch(context);
  assert.equal(locationLabel(place), "packages/a.yaml, regel 6");
});
