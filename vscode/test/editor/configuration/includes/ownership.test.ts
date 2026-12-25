import assert from "node:assert/strict";
import test from "node:test";

import { inferOwnership } from "../../../../src/editor/configuration/includes/ownership.ts";
import { shape } from "../../../../src/editor/configuration/includes/shape.ts";
import {
  type Link,
  project,
} from "../../../../src/editor/configuration/project.ts";
import { readTags } from "../../../../src/editor/configuration/tags.ts";

async function scan(files: Record<string, string>) {
  const links = new Map<string, Link[]>();
  for (const [path, text] of Object.entries(files))
    links.set(
      path,
      readTags(text).includes.map((link) => ({
        ...link,
        targets: [link.path],
      })),
    );
  await inferOwnership(links, (path) => shape(files[path]));
  return (path: string) => links.get(path)!;
}

test("propagate through forwarding files and root list items in either scan order", async () => {
  for (const domain of ["automation", "template"]) {
    const links = await scan({
      "item.yaml": "!include final.yaml",
      "list.yaml":
        "- !include item.yaml\n- actions:\n    - !include fragment.yaml",
      "relay.yaml": "!include list.yaml",
      "configuration.yaml": domain + " room: !include relay.yaml",
    });
    assert.equal(links("relay.yaml")[0].domain, domain);
    assert.deepEqual(
      links("list.yaml").map((link) => link.domain),
      [domain, undefined],
    );
    assert.equal(links("item.yaml")[0].domain, domain);
  }
});

test("only forward a whole script or helper area, never nested fragments", async () => {
  const links = await scan({
    "configuration.yaml":
      "script: !include scripts.yaml\ninput_boolean: !include helpers.yaml",
    "scripts.yaml": "!include script-body.yaml",
    "script-body.yaml": "sequence:\n  - !include step.yaml",
    "helpers.yaml": "!include more.yaml",
    "more.yaml": "room:\n  icon: !include icon.yaml",
  });
  assert.equal(links("scripts.yaml")[0].domain, "script");
  assert.equal(links("script-body.yaml")[0].domain, undefined);
  assert.equal(links("helpers.yaml")[0].area, "input_boolean");
  assert.equal(links("more.yaml")[0].area, undefined);
});

test("wait for all owners, including unknown and indirect parents", async () => {
  for (const other of ["automation", "script", "template", "sensor", "scene"]) {
    const links = await scan({
      "configuration.yaml": `automation: !include common.yaml\n${other} other: !include parent.yaml`,
      "common.yaml": "!include child.yaml",
      "parent.yaml": "!include common.yaml",
    });
    assert.equal(
      links("common.yaml")[0].domain,
      other === "automation" ? "automation" : undefined,
      other,
    );
  }
});

test("do not infer across cycles, invalid shapes or a named helper's filename", async () => {
  const links = await scan({
    "configuration.yaml":
      "automation: !include relay.yaml\ntemplate: !include broken.yaml\ninput_number: !include_dir_named named",
    "relay.yaml": "!include loop.yaml",
    "loop.yaml": "- !include relay.yaml\n- !include other.yaml",
    "broken.yaml": "- !include item.yaml\n- [",
    named: "!include body.yaml",
  });
  assert.equal(links("relay.yaml")[0].domain, undefined);
  assert.deepEqual(
    links("loop.yaml").map((link) => link.domain),
    [undefined, undefined],
  );
  assert.equal(links("broken.yaml")[0].domain, undefined);
  assert.equal(links("named")[0].area, undefined);
});

test("an unreadable directory sibling does not hide a nested automation owner", async () => {
  const files: Record<string, string> = {
    "configuration.yaml": "automation: !include_dir_merge_list rules",
    "rules/good.yaml": "- !include ../step.yaml",
    "step.yaml": "!include body.yaml",
    "body.yaml": "alias: Kitchen",
  };
  const result = await project({
    async list(path) {
      if (path === "rules")
        return ["broken.yaml", "good.yaml"].map((name) => ({
          name,
          directory: false,
        }));
      return ["configuration.yaml", "rules", "step.yaml", "body.yaml"].map(
        (name) => ({ name, directory: name === "rules" }),
      );
    },
    async read(path) {
      if (path === "rules/broken.yaml") throw new Error("Unreadable");
      return files[path];
    },
  });
  assert.match(
    result.links.get("configuration.yaml")![0].problem!,
    /broken.yaml/,
  );
  assert.equal(result.domain("rules/good.yaml"), "automation");
  assert.equal(result.domain("step.yaml"), "automation");
  assert.equal(result.domain("body.yaml"), "automation");
});
