import assert from "node:assert/strict";
import test from "node:test";

import { audit } from "../../../../src/editor/configuration/includes/audit.ts";
import type { Shape } from "../../../../src/editor/configuration/includes/shape.ts";
import type { Link } from "../../../../src/editor/configuration/project.ts";

function directory(tag: string, ...targets: string[]): Link {
  return {
    tag: "!include_dir_" + tag,
    path: "rooms",
    targets,
    directory: true,
    start: 5,
    end: 10,
  };
}

const source = "configuration.yaml";
const mapping: Shape = { kind: "mapping", start: 3, end: 8 };
const list: Shape = { kind: "list", start: 4, end: 5 };
const scalar: Shape = { kind: "scalar", start: 9, end: 20 };

test("only directory merges ignore a wrong shape, including a forwarded file", () => {
  const links = [
    directory("merge_list", "a.yaml", "b.yaml"),
    directory("merge_named", "a.yaml", "b.yaml", "c.yaml"),
    directory("list", "a.yaml", "b.yaml", "c.yaml"),
    directory("named", "a.yaml", "b.yaml", "c.yaml"),
  ];
  const findings = audit(new Map([[source, links]]), (path) =>
    path === "a.yaml"
      ? mapping
      : path === "b.yaml"
        ? list
        : { ...scalar, path: "actual.yaml" },
  );
  assert.deepEqual(
    findings.map(({ source, link, code, locations }) => [
      source,
      link.tag,
      code,
      locations,
    ]),
    [
      [
        source,
        links[0].tag,
        "include.shape",
        [{ path: "a.yaml", start: 3, end: 8 }],
      ],
      [
        source,
        links[1].tag,
        "include.shape",
        [{ path: "b.yaml", start: 4, end: 5 }],
      ],
      [
        source,
        links[1].tag,
        "include.shape",
        [{ path: "actual.yaml", start: 9, end: 20 }],
      ],
    ],
  );
});

test("one collision per shared key within a single merge, with all definition ranges", () => {
  const link = directory("merge_named", "a.yaml", "b.yaml", "c.yaml");
  const links = new Map([
    [source, [link]],
    [
      "other.yaml",
      [directory("merge_named", "b.yaml"), directory("merge_named", "c.yaml")],
    ],
  ]);
  const findings = audit(links, (path) => ({
    ...mapping,
    path: path === "c.yaml" ? "forwarded.yaml" : path,
    keys: [
      { name: "private-key", start: 1, end: 12 },
      { name: path === "a.yaml" ? "Other" : "other", start: 14, end: 19 },
    ],
  }));
  assert.equal(findings.length, 2);
  assert.equal(findings[0].link, link);
  assert.deepEqual(
    findings[0].locations,
    ["a.yaml", "b.yaml", "forwarded.yaml"].map((path) => ({
      path,
      start: 1,
      end: 12,
    })),
  );
  assert.deepEqual(
    findings[1].locations,
    ["b.yaml", "forwarded.yaml"].map((path) => ({ path, start: 14, end: 19 })),
  );
  assert.doesNotMatch(JSON.stringify(findings), /private-key/);
});

test("named directories compare exact basenames including empty files and forwarding wrappers", () => {
  const link = directory(
    "named",
    "a/hall.north.yaml",
    "b/hall.north.yaml",
    "c/Hall.north.yaml",
    "d/hall.yaml",
  );
  const findings = audit(new Map([[source, [link]]]), (path) =>
    path.startsWith("a/")
      ? { kind: "empty", start: 0, end: 0 }
      : { ...list, path: "data.yaml" },
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "include.collision");
  assert.deepEqual(findings[0].locations, [
    { path: "a/hall.north.yaml", start: 0, end: 0 },
    { path: "b/hall.north.yaml", start: 0, end: 0 },
  ]);
});

test("skip uncertain shapes, repeated paths and broken links", () => {
  const shapes = new Map<string, Shape>([
    ["a.yaml", { kind: "empty", start: 0, end: 0 }],
    ["b.yaml", { kind: "include", start: 0, end: 0 }],
    ["c.yaml", { kind: "unknown", start: 0, end: 0 }],
    [
      "d.yaml",
      {
        ...mapping,
        keys: [
          { name: "one", start: 0, end: 3 },
          { name: "one", start: 4, end: 7 },
        ],
      },
    ],
  ]);
  const links = [
    directory("merge_named", ...shapes.keys(), "d.yaml", "missing.yaml"),
    { ...directory("merge_list", "broken.yaml"), problem: "unavailable" },
  ];
  assert.deepEqual(
    audit(new Map([[source, links]]), (path) => {
      assert.notEqual(path, "broken.yaml");
      return shapes.get(path);
    }),
    [],
  );
});

test("bound both findings and work for repeated large merges", () => {
  const targets = Array.from({ length: 200 }, (_, i) => i + ".yaml");
  const link = directory("merge_list", ...targets);
  let limits = 0;
  const onLimit = () => limits++;
  const graph = new Map([[source, [link]]]);
  audit(graph, () => list, onLimit);
  assert.equal(limits, 0);
  assert.equal(audit(graph, () => mapping, onLimit).length, 100);
  assert.equal(limits, 1);
  const keys = Array.from({ length: 1000 }, (_, i) => ({
    name: String(i),
    start: i,
    end: i + 1,
  }));
  let reads = 0;
  audit(
    new Map([[source, [directory("merge_named", ...targets)]]]),
    () => {
      reads++;
      return { ...mapping, keys };
    },
    onLimit,
  );
  assert.equal(limits, 2);
  assert.ok(reads < targets.length);
});
