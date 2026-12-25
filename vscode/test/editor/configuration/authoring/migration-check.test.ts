import assert from "node:assert/strict";
import test from "node:test";

import type { TextDocument } from "vscode";

import { catalogVersion } from "../../../../src/editor/configuration/authoring/integration-scopes.ts";
import {
  migrationsAt,
  removedBy,
} from "../../../../src/editor/configuration/authoring/migration-check.ts";
import type { ConfigurationSource } from "../../../../src/editor/configuration/workspace.ts";
import { homeData } from "../../../../src/editor/home/home-data.ts";
import { fakeDocument } from "../../../document.ts";

test("removal uses numeric release order and waits for the first stable version", () => {
  for (const version of [
    "2024.2",
    "2024.8.12",
    "2024.9.0b1",
    "2024.9.0.dev20240821",
    "2024.13",
    "unknown",
    "",
  ])
    assert.equal(removedBy(version, "2024.9"), false, version);
  for (const version of [
    "2024.9",
    "2024.9.0",
    "2024.9.1b1",
    "2024.10.0b1",
    "2025.1.0",
  ])
    assert.equal(removedBy(version, "2024.9"), true, version);
  assert.equal(removedBy("0.99.5", "0.106"), false);
  assert.equal(removedBy("0.106.0b3", "0.106"), false);
  assert.equal(removedBy("0.106.0", "0.106"), true);
  assert.equal(removedBy("0.118.5", "2020.12"), false);
  assert.equal(removedBy("2020.12.0", "0.118"), true);
});

function fixture(text: string, area = "root", version = "2024.9.0") {
  const calls: unknown[][] = [];
  const state = {
    project: true,
    linked: true,
    imports: () => {},
  };
  const doc = fakeDocument(text);
  const source = {
    path: "configuration.yaml",
    current: () => state.project,
    data: { area: () => area },
    secrets: () => assert.fail("Migration checks must never read secrets"),
  } as unknown as ConfigurationSource;
  const data = homeData({
    homeassistant: version,
    async request<T>(...args: unknown[]) {
      calls.push(args);
      state.imports();
      const entry = {
        source: "import",
        state: "loaded",
        disabled_by: null,
        title: "private entry",
      };
      return [
        { ...entry, domain: "ecovacs" },
        { ...entry, domain: "ring", source: "user" },
      ] as T;
    },
  });
  const live = async () => ({ data, current: () => state.linked });
  const check = () => migrationsAt(doc as TextDocument, source, live);
  return { calls, doc, source, state, check };
}

test("only removed integration keys in root and package scopes use import evidence", async () => {
  const text = `# 👻
ecovacs personal:
  password: !secret private_key
homeassistant:
  packages:
    kitchen:
      script:
        ring: {}
      ring:
        username: private_name
    garage:
      tellduslive: {}
`;
  const { calls, check, state } = fixture(text);
  const items = await check();
  assert.deepEqual(calls, [["config_entries/get"]]);
  assert.deepEqual(
    items.map(({ start, end }) => text.slice(start, end)),
    ["ecovacs personal", "ring"],
  );
  assert.match(items[0].message, /moved to the UI.*2024\.2.*2024\.9/);
  assert.match(items[0].message, /loaded import/);
  assert.match(items[0].message, /Linked Home Assistant 2024\.9\.0/);
  assert.match(items[1].message, /0\.106/);
  assert.doesNotMatch(items[1].message, /loaded import/);
  assert.doesNotMatch(JSON.stringify(items), /private|personal|!secret/);
  assert.ok(items[0].current());
  state.linked = false;
  assert.equal(items[0].current(), false);
});

test("offline catalog distinguishes included package levels and does not assume imports", async () => {
  for (const [area, text] of [
    ["package", "ring: {}\nscript:\n  glances: {}"],
    ["packages", "glances:\n  ring: {}\nother: !include private.yaml"],
    ["homeassistant", "packages:\n  glances:\n    ring: {}"],
  ]) {
    const { doc, source } = fixture(text, area);
    const items = await migrationsAt(
      doc as TextDocument,
      source,
      async () => undefined,
    );
    assert.deepEqual(
      items.map(({ domain }) => domain),
      ["ring"],
    );
    assert.ok(
      items[0].message.includes(
        "Offline catalog for Home Assistant " + catalogVersion,
      ),
    );
    assert.doesNotMatch(items[0].message, /loaded import|private/);
  }
});

test("no candidate means no home lookup, even for nested and tagged lookalikes", async () => {
  for (const [area, text] of [
    ["root", "recorder:\n  auto_purge: true\nscript:\n  ring: {}"],
    ["script", "ring: {}"],
    ["root", "ring: ["],
    ["root", "!secret ring: {}"],
    ["packages", "room: &shared\n  ring: {}"],
    ["root", "sensor:\n  - platform: ring"],
  ]) {
    const { doc, source } = fixture(text, area);
    assert.deepEqual(
      await migrationsAt(doc as TextDocument, source, async () =>
        assert.fail("Unexpected lookup"),
      ),
      [],
    );
  }
});

test("a package name inside a YAML merge is not a retired integration", async () => {
  const { calls, check } = fixture(
    `<<:
  ring:
    script:
      welcome:
        sequence: []
`,
    "packages",
  );
  assert.deepEqual(await check(), []);
  assert.deepEqual(calls, []);
});

test("linked homes without a confirmed removal skip the import request", async () => {
  for (const version of ["2024.2.0", "2024.9.0b3", "unknown", ""]) {
    const { calls, check } = fixture("ecovacs: {}", "root", version);
    assert.deepEqual(await check(), []);
    assert.deepEqual(calls, []);
  }
});

test("disconnects, project invalidation and edits during the import request discard its result", async () => {
  for (const change of ["disconnect", "project", "edit", "close"]) {
    const { state, doc, check, calls } = fixture("ring: {}");
    state.imports = () => {
      if (change === "disconnect") state.linked = false;
      if (change === "project") state.project = false;
      if (change === "edit") doc.version++;
      if (change === "close") doc.isClosed = true;
    };
    assert.deepEqual(await check(), [], change);
    assert.equal(calls.length, 1);
  }
});

test("a link lost while resolving the home cannot request evidence or fall back to offline advice", async () => {
  const { check, state, calls } = fixture("ring: {}");
  const pending = check();
  state.linked = false;
  assert.deepEqual(await pending, []);
  assert.deepEqual(calls, []);
});

test("unavailable import evidence preserves the version warning without leaking the failure", async () => {
  const { state, check } = fixture("ecovacs:\n  password: !secret private_key");
  state.imports = () => {
    throw new Error("private authorization failure");
  };
  const [warning] = await check();
  assert.match(warning.message, /Linked Home Assistant 2024\.9\.0/);
  assert.doesNotMatch(warning.message, /loaded import|private|!secret/);
});

test("platform removals match only a specific platform, version and root section", async () => {
  const text =
    "sensor hallway:\n  - platform: gpsd\n    host: private\n  - platform: statistics\nswitch:\n  - platform: gpsd\nscript:\n  old:\n    data:\n      platform: gpsd";
  const { check } = fixture(text);
  const items = await check();
  assert.equal(items.length, 1);
  assert.equal(items[0].platform, "sensor.gpsd");
  assert.equal(text.slice(items[0].start, items[0].end), "platform");
  assert.doesNotMatch(items[0].message, /private/);
  assert.deepEqual(await fixture(text, "root", "2024.8.4").check(), []);
  assert.equal(
    (await fixture("- platform: gpsd", "sensor").check())[0]?.canRemove,
    true,
  );
  assert.equal(
    (await fixture("platform: gpsd", "sensor").check())[0]?.canRemove,
    false,
  );
  assert.deepEqual(
    await fixture("sensor:\n  - platform: !secret which").check(),
    [],
  );
});

test("Telegram notification deprecation warns without offering removal or querying imports", async () => {
  const text = "notify:\n  - platform: telegram\n    chat_id: 123";
  assert.deepEqual(await fixture(text, "root", "2025.11.0b1").check(), []);
  for (const version of ["2025.11.0", "2026.1.0", "2026.11.0b1"]) {
    const { check, calls } = fixture(text, "root", version);
    const [item] = await check();
    assert.equal(item.warning, true);
    assert.equal(item.canRemove, false);
    assert.match(item.message, /deprecated.*2025\.11.*removal.*2026\.11/);
    assert.equal(
      item.history.deprecatedSource,
      "https://www.home-assistant.io/changelogs/core-2025.11",
    );
    assert.deepEqual(calls, []);
  }
  const [removed] = await fixture(text, "root", "2026.11.0").check();
  assert.equal(removed.warning, false);
  assert.equal(removed.canRemove, true);
  assert.match(removed.history.source, /release-202611\/$/);
});

test("separate retired platforms from supported sections and earlier bot removals", async () => {
  const { check } = fixture(
    `scrape: []
sensor:
  - platform: scrape
switch:
  - platform: broadlink
remote:
  - platform: broadlink
telegram_bot: []
notify:
  - platform: telegram
splunk:
  filter: {}
`,
    "root",
    "2026.1.0",
  );
  assert.deepEqual(
    (await check()).map((item) => [item.platform ?? item.domain, item.warning]),
    [
      ["sensor.scrape", false],
      ["remote.broadlink", false],
      ["telegram_bot", false],
      ["notify.telegram", true],
    ],
  );
});

test("TRÅDFRI UI setup predates deprecation and removal", async () => {
  const check = (version: string) =>
    fixture("tradfri: {}", "root", version).check();
  assert.deepEqual(await check("2022.2.0"), []);
  const [warning] = await check("2022.3.0");
  assert.equal(warning.canRemove, false);
  assert.match(warning.message, /deprecated.*2022\.3.*removal.*2022\.5/);
  const [removed] = await check("2022.5.0");
  assert.equal(removed.warning, false);
  assert.equal(
    removed.history.movedSource,
    "https://www.home-assistant.io/blog/2018/09/28/release-79/",
  );
});
