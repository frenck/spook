import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { configurationIndex } from "../../../../src/editor/navigation/configuration-symbols.ts";
import { managedCounterpart } from "../../../../src/editor/runs/debug/counterpart.ts";

function symbols(text: string, domain: string) {
  const path = domain + "s.yaml";
  const index = configurationIndex(text, domain, path, false);
  return index.symbols.map((symbol) => ({
    ...symbol,
    path,
    from: index.lines.linePos(symbol.start),
    to: index.lines.linePos(symbol.end),
  }));
}

const automation = {
  kind: "automation",
  id: "automation.renamed",
  key: "0001",
};
const script = { kind: "script", id: "script.renamed", key: "hall" };

function message(result: Awaited<ReturnType<typeof managedCounterpart>>) {
  assert.ok("message" in result);
  return result.message;
}

function home(files: unknown[]) {
  return {
    client: {
      result: { capabilities: ["editor.files"] },
      request: async (type: string) => {
        assert.equal(type, "spook/editor/files");
        return files;
      },
    },
  } as unknown as Remote;
}

test("Explorer matches a cursor's managed storage key even after an entity rename", async () => {
  const flows = symbols(
    "- id: 0000\n  alias: Same\n- id: 0001\n  alias: Same\n",
    "automation",
  );
  const remote = home([automation, script]);
  const match = await managedCounterpart(
    remote,
    flows,
    "automations.yaml",
    flows[1].start - 2,
    2,
  );
  assert.deepEqual(match, {
    ref: { kind: "automation", id: automation.id },
    key: "0001",
  });
  assert.match(
    message(await managedCounterpart(remote, flows, "automations.yaml", 0, 0)),
    /no matching/,
  );
  const scripts = symbols("hall:\n  sequence: [{delay: 1}]\n", "script");
  assert.deepEqual(
    await managedCounterpart(remote, scripts, "scripts.yaml", 0, 0),
    { ref: { kind: "script", id: script.id }, key: "hall" },
  );
});

test("Explorer never guesses a counterpart from duplicate, missing or unrelated IDs", async () => {
  const flows = symbols("- id: 0001\n  alias: Test\n", "automation");
  const remote = home([automation]);
  assert.match(
    message(
      await managedCounterpart(
        remote,
        [...flows, { ...flows[0], path: "other.yaml" }],
        "automations.yaml",
        0,
        0,
      ),
    ),
    /Several definitions/,
  );
  assert.match(
    message(await managedCounterpart(remote, flows, "other.yaml", 0, 0)),
    /cursor/,
  );
  assert.match(
    message(
      await managedCounterpart(
        remote,
        symbols("- alias: renamed\n", "automation"),
        "automations.yaml",
        0,
        0,
      ),
    ),
    /no saved/,
  );
  await assert.rejects(
    managedCounterpart(
      home([automation, { ...automation, id: "automation.other" }]),
      flows,
      "automations.yaml",
      0,
      0,
    ),
    /Ambiguous/,
  );
});

test("an unreadable file is not the same as no managed item", async () => {
  await assert.rejects(
    managedCounterpart(
      home([{ kind: "automation", unreadable: "storage_error" }]),
      symbols("- id: 0001\n  alias: Test\n", "automation"),
      "automations.yaml",
      0,
      0,
    ),
    /could not access the configuration file/,
  );
});
