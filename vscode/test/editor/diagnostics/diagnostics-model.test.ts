import assert from "node:assert/strict";
import test from "node:test";

import {
  clock,
  filtered,
  filterSummary,
  integrationOptions,
  integrationPage,
  logDescription,
  logDetails,
  logsSummary,
  logTitle,
  logTooltip,
  noFilters,
  parseLogs,
  parseRepairs,
  repairDescription,
  repairDetails,
  repairsSummary,
  repairTooltip,
  visibleLogs,
  visibleRepairs,
} from "../../../src/editor/diagnostics/diagnostics-model.ts";
import { issues, logs, translations } from "./fixtures.ts";

const repairs = parseRepairs(issues, translations.resources)!;

test("repairs get translated titles with placeholders, or a title made from the key", () => {
  assert.deepEqual(
    repairs.map((repair) => repair.title),
    [
      "The ZHA YAML configuration is being removed",
      "Hue bridge unreachable",
      "Legacy option",
    ],
  );
  assert.equal(
    repairs[0].description,
    "Remove the ZHA block from configuration.yaml (password=[redacted]).",
  );
});

test("a title with syntax that is not a plain placeholder falls back", () => {
  const [repair] = parseRepairs(
    { issues: [{ domain: "a", issue_id: "some_issue", translation_key: "k" }] },
    {
      "component.a.issues.k.title":
        "{count, plural, one {# issue} other {# issues}}",
    },
  )!;
  assert.equal(repair.title, "K");
});

test("repair fields are normalized: severity, ignored state and links", () => {
  assert.deepEqual(
    repairs.map((repair) => [repair.severity, repair.ignored, repair.fixable]),
    [
      ["warning", false, false],
      ["error", false, true],
      ["warning", true, false],
    ],
  );
  assert.equal(
    repairs[0].link,
    "https://www.home-assistant.io/integrations/zha",
  );
  assert.equal(repairs[2].link, undefined);
  assert.equal(repairs[0].created, Date.parse("2026-12-18T10:00:00+00:00"));
});

test("malformed repair answers are rejected, malformed items skipped", () => {
  assert.equal(parseRepairs(null), undefined);
  assert.equal(parseRepairs({ issues: "no" }), undefined);
  assert.equal(parseRepairs([]), undefined);
  assert.deepEqual(
    parseRepairs({ issues: [1, null, { domain: "a" }, { issue_id: "b" }] }),
    [],
  );
});

test("repairs sort by severity, then newest, and honor filters", () => {
  const all = parseRepairs({
    issues: [
      {
        domain: "a",
        issue_id: "old_warning",
        severity: "warning",
        created: "2026-01-01T00:00:00Z",
      },
      {
        domain: "a",
        issue_id: "new_warning",
        severity: "warning",
        created: "2026-02-01T00:00:00Z",
      },
      {
        domain: "b",
        issue_id: "critical",
        severity: "critical",
        created: "2025-01-01T00:00:00Z",
      },
      {
        domain: "c",
        issue_id: "ignored",
        severity: "error",
        dismissed_version: "2026.1.0",
      },
    ],
  })!;
  const ids = (filters = noFilters) =>
    visibleRepairs(all, filters).map((repair) => repair.issueId);
  assert.deepEqual(ids(), ["critical", "new_warning", "old_warning"]);
  assert.deepEqual(ids({ ...noFilters, ignored: true }), [
    "critical",
    "ignored",
    "new_warning",
    "old_warning",
  ]);
  assert.deepEqual(ids({ ...noFilters, errorsOnly: true }), ["critical"]);
  assert.deepEqual(ids({ ...noFilters, text: " NEW " }), ["new_warning"]);
  assert.equal(
    repairsSummary(all, visibleRepairs(all, noFilters), noFilters),
    "3 · 1 ignored hidden",
  );
  assert.equal(
    repairsSummary(all, all, { ...noFilters, ignored: true }),
    "4 · 1 ignored",
  );
});

test("the welcome of Spook is a note below the repairs, not one of them", () => {
  const [welcome, ...rest] = parseRepairs({
    issues: [
      {
        domain: "spook",
        issue_id: "welcome",
        severity: "warning",
        created: "2026-03-01T00:00:00Z",
      },
      { domain: "other", issue_id: "welcome", severity: "warning" },
      { domain: "spook", issue_id: "automation_gone", severity: "warning" },
    ],
  })!;
  assert.equal(welcome.severity, "note");
  assert.deepEqual(
    rest.map((repair) => repair.severity),
    ["warning", "warning"],
  );
  const all = [welcome, ...rest];
  assert.equal(visibleRepairs(all, noFilters).at(-1), welcome);
  assert.ok(
    !visibleRepairs(all, { ...noFilters, errorsOnly: true }).includes(welcome),
  );
  assert.equal(repairsSummary(all, all, noFilters), "2");
  assert.equal(repairsSummary([welcome], [welcome], noFilters), "All clear");
  assert.match(repairTooltip(welcome), /^Note · spook$/m);
});

test("log entries are parsed, redacted and given stable unique keys", () => {
  const entries = parseLogs([
    ...logs,
    { ...logs[0], exception: "", message: ["again"] },
    { message: ["nameless"] },
    { name: "x", message: [] },
    "junk",
  ])!;
  assert.equal(entries.length, 3);
  const [hue, , again] = entries;
  assert.equal(hue.integration, "hue");
  assert.equal(entries[1].integration, "foo");
  assert.equal(hue.source, "components/hue/light.py:42");
  assert.equal(
    hue.messages[0],
    "Unable to reach https://[redacted]@bridge.local/api?token=[redacted]",
  );
  assert.match(hue.exception, /\/home\/~\/x\.py/);
  assert.match(hue.exception, /password=\[redacted\]/);
  assert.equal(hue.count, 3);
  assert.equal(hue.last, 1766138400500);
  assert.notEqual(again.key, hue.key);

  const exception =
    "  File x.py, line 1\n".repeat(1000) + "ValueError: no light";
  const [long] = parseLogs([{ ...logs[0], exception }])!;
  assert.match(
    long.exception,
    /^ {2}File x[^]*\n…\n[^]*\nValueError: no light$/,
  );
  assert.equal(parseLogs({}), undefined);
});

test("logs filter on severity and text without reordering", () => {
  const entries = parseLogs(logs)!;
  assert.equal(
    visibleLogs(entries, { ...noFilters, errorsOnly: true }).length,
    1,
  );
  assert.deepEqual(
    visibleLogs(entries, { ...noFilters, text: "sensor.energy" }).map(
      (entry) => entry.integration,
    ),
    ["foo"],
  );
  assert.deepEqual(
    visibleLogs(entries, noFilters).map((entry) => entry.integration),
    ["hue", "foo"],
  );
  assert.equal(logsSummary(entries, 2), "2");
  assert.equal(logsSummary(entries, 1), "1 of 2");
  assert.equal(
    filterSummary({ errorsOnly: true, ignored: true, text: "zha" }),
    "warnings hidden · showing ignored repairs · matching “zha”",
  );
});

test("rows read well in a tree", () => {
  const [hue] = parseLogs(logs)!;
  const now = Date.parse("2026-12-19T12:00:00Z");
  assert.equal(
    logTitle(hue),
    "Unable to reach https://[redacted]@bridge.local/api?token=[redacted]",
  );
  assert.match(logDescription(hue, now), /^hue · .+ · ×3$/);
  assert.equal(repairDescription(repairs[0]), "zha");
  assert.equal(repairDescription(repairs[1]), "hue · Fixable");
  assert.equal(repairDescription(repairs[2]), "mqtt · Ignored");
  assert.match(logTooltip(hue), /Seen 3 times\nIncludes a traceback$/);
});

test("clock shows the time today and the date otherwise", () => {
  // The clock of the person looking, so these are local times.
  const now = new Date(2026, 11, 19, 12).getTime();
  const at = (day: number) =>
    clock(new Date(2026, 11, day, 9, 5).getTime(), now);
  assert.match(at(19), /^0?9:05\sAM$/);
  assert.match(at(18), /^Dec 18, 0?9:05\sAM$/);
  assert.equal(clock(undefined, now), "");
});

test("details documents are complete and redacted", () => {
  const [hue] = parseLogs(logs)!;
  const text = logDetails(hue);
  assert.match(
    text,
    /^Level: ERROR\nLogger: homeassistant\.components\.hue\.light\nSource: components\/hue\/light\.py:42\nOccurrences: 3\n/,
  );
  assert.match(text, /First: 2025-12-19 \d\d:\d\d:\d\d UTC/);
  assert.match(text, /Messages:\n1\. Unable to reach/);
  assert.match(text, /\n2\. Second try failed/);
  assert.match(text, /Traceback:\nTraceback \(most recent call last\)/);
  assert.doesNotMatch(text, /hunter2|abc123/);

  const repair = repairDetails(repairs[0]);
  assert.match(repair, /^# The ZHA YAML configuration is being removed\n/);
  assert.match(repair, /Severity: Warning/);
  assert.match(repair, /Breaks in: 2027\.1\.0/);
  assert.match(
    repair,
    /Learn more: https:\/\/www\.home-assistant\.io\/integrations\/zha/,
  );
  assert.match(repair, /Remove the ZHA block/);
});

test("distinct repairs with redacted issue IDs still have unique tree keys", () => {
  const keys = parseRepairs({
    issues: ["a", "b"].map((char) => ({
      issue_id: char.repeat(32),
      domain: "spook",
    })),
  })!.map((item) => item.key);
  assert.notEqual(keys[0], keys[1]);
  assert.ok(keys.every((key) => key.includes("[redacted]")));
});

test("out of range timestamps never break diagnostics display", () => {
  const [entry] = parseLogs([
    { ...logs[0], timestamp: 1e90, first_occurred: 1e90 },
  ])!;
  assert.equal(entry.last, undefined);
  assert.doesNotThrow(() => logDetails(entry));
});

test("a period keeps log entries that last happened within it", () => {
  const entries = parseLogs([
    ...logs,
    { ...logs[1], timestamp: undefined, first_occurred: undefined },
  ])!;
  const now = Date.parse("2025-12-19T10:30:00Z");
  const within = (period: "15m" | "1h" | "6h" | "24h") =>
    visibleLogs(entries, { ...noFilters, period }, now).map(
      (entry) => entry.integration,
    );
  assert.deepEqual(within("15m"), []);
  assert.deepEqual(within("1h"), ["hue"]);
  assert.deepEqual(within("24h"), ["hue", "foo"]);
  // Without a time an entry cannot be shown to be recent.
  assert.equal(visibleLogs(entries, noFilters, now).length, 3);
  assert.equal(filtered({ ...noFilters, period: "6h" }), true);
  assert.equal(
    filterSummary({ ...noFilters, period: "24h" }),
    "logs from the last 24 hours",
  );
});

test("integration pages exist only for domains that are really known", () => {
  assert.equal(integrationPage("hue"), "config/integrations/integration/hue");
  for (const domain of [
    undefined,
    "",
    "homeassistant",
    "../config",
    "Hue",
    "hue/../../auth",
    "a".repeat(32),
    "a".repeat(65),
  ])
    assert.equal(integrationPage(domain), undefined, String(domain));

  assert.deepEqual(
    repairs.map((repair) => repair.integration),
    ["zha", "hue", "mqtt"],
  );
  const [about, core, odd] = parseRepairs({
    issues: [
      { domain: "homeassistant", issue_domain: "zwave_js", issue_id: "x" },
      { domain: "homeassistant", issue_id: "y" },
      { domain: "Weird Domain", issue_id: "z" },
    ],
  })!;
  // The issue domain is the integration the repair is about.
  assert.equal(about.integration, "zwave_js");
  assert.equal(core.integration, undefined);
  assert.equal(odd.integration, undefined);
});

test("integration options count distinct rows across repairs and logs using only linkable domains", () => {
  const entries = parseLogs([
    ...logs,
    { ...logs[0], name: "custom_components.hue.bridge" },
    { ...logs[0], name: "homeassistant.components.homeassistant" },
    { ...logs[0], name: "custom_components.hue-not-a-domain" },
    { ...logs[0], name: "some.hue" },
    { ...logs[0], name: "custom_components." + "a".repeat(65) },
  ])!;
  const more = parseRepairs({
    issues: [
      { domain: "homeassistant", issue_domain: "hue", issue_id: "light" },
      { domain: "homeassistant", issue_id: "core" },
    ],
  })!;
  assert.deepEqual(integrationOptions([...repairs, ...more], entries), [
    { domain: "foo", repairs: 0, logs: 1 },
    { domain: "hue", repairs: 2, logs: 2 },
    { domain: "mqtt", repairs: 1, logs: 0 },
    { domain: "zha", repairs: 1, logs: 0 },
  ]);
  assert.deepEqual(integrationOptions([], []), []);
});

test("exact domain filters combine with ignored, severity, time and text filters", () => {
  const entries = parseLogs([
    ...logs,
    { ...logs[0], name: "custom_components.hue_extra" },
  ])!;
  const filter = { ...noFilters, integration: "hue" };
  assert.equal(filtered(filter), true);
  assert.equal(filterSummary(filter), "integration hue");
  assert.deepEqual(visibleLogs(entries, filter), [entries[0]]);
  assert.deepEqual(visibleRepairs(repairs, filter), [repairs[1]]);
  assert.deepEqual(visibleLogs(entries, { ...filter, text: "energy" }), []);
  assert.deepEqual(
    visibleLogs(
      entries,
      { ...filter, period: "15m" },
      Date.parse("2025-12-19T10:30:00Z"),
    ),
    [],
  );
  assert.deepEqual(
    visibleRepairs(repairs, {
      ...filter,
      integration: "zha",
      errorsOnly: true,
    }),
    [],
  );
  assert.deepEqual(
    visibleRepairs(repairs, { ...filter, integration: "mqtt" }),
    [],
  );
  assert.deepEqual(
    visibleRepairs(repairs, { ...filter, integration: "mqtt", ignored: true }),
    [repairs[2]],
  );
  assert.deepEqual(
    visibleRepairs(repairs, { ...filter, integration: "hu" }),
    [],
  );
});

test("repair objects use verified IDs, dashboard paths or YAML marks only", () => {
  const values = [
    { entity_id: "script.test" },
    { dashboard: "Rooms", edit: "/dashboard-test/hall?edit=1" },
    { config_file: "/config/packages/light.yaml", line: 5 },
    { entity_id: "sensor." + "a".repeat(32) },
    { dashboard: "Rooms", edit: "https://bad.example/foo?edit=1" },
    { name: "light.hall" },
    { entity_id: "light.hall\npassword=bad" },
  ];
  const parsed = parseRepairs({
    issues: values.map((translation_placeholders, index) => ({
      domain: "spook",
      issue_id: String(index),
      translation_placeholders,
    })),
  })!;
  assert.deepEqual(
    parsed.map((item) => item.objectLabel),
    [
      "script.test",
      "Dashboard · dashboard-test",
      "YAML · packages/light.yaml",
      undefined,
      undefined,
      undefined,
      undefined,
    ],
  );
});

test("only explicit Spook repair sources become editor targets", () => {
  const issue = (
    values: Record<string, string>,
    domain = "spook",
    issue_domain?: string,
  ) =>
    parseRepairs({
      issues: [
        {
          domain,
          issue_domain,
          issue_id: "repair",
          translation_placeholders: values,
        },
      ],
    })![0];
  assert.deepEqual(issue({ entity_id: "automation.hall" }).document, {
    kind: "automation",
    id: "automation.hall",
  });
  assert.deepEqual(
    issue({ dashboard: "Rooms", edit: "/rooms-board/kitchen?edit=1" }).document,
    { kind: "dashboard", id: "rooms-board" },
  );
  assert.deepEqual(
    issue({ config_file: "/config/packages/porch.yaml" }).location,
    { path: "packages/porch.yaml", line: 1 },
  );
  assert.equal(issue({ config_file: "../porch.yaml" }).location, undefined);
  assert.equal(
    issue({ entity_id: "script.example" }, "other").document,
    undefined,
  );
  assert.equal(
    issue({ entity_id: "script.example" }, "spook", "automation").document,
    undefined,
  );
  for (const values of [
    { entity_id: "scene.example" },
    { entity_id: "automation." + "a".repeat(32) },
    { dashboard: "Rooms", edit: "https://bad.example/x?edit=1" },
    { dashboard: "Rooms", edit: "/rooms/0?edit=1", entity_id: "script.test" },
    { name: "automation.hall" },
  ] as Record<string, string>[])
    assert.equal(issue(values).document, undefined);
});

test("repair links use one explicit YAML reference and preserve precise sources", () => {
  function target(description: string, values: Record<string, string> = {}) {
    return parseRepairs(
      {
        issues: [
          {
            domain: "mqtt",
            issue_id: "example",
            translation_placeholders: values,
          },
        ],
      },
      { "component.mqtt.issues.example.description": description },
    )![0].location;
  }
  assert.deepEqual(target("Check configuration.yaml."), {
    path: "configuration.yaml",
    line: 1,
  });
  assert.deepEqual(
    target(
      "See `/config/packages/My room.yaml`. Update `packages/My room.yaml`.",
    ),
    { path: "packages/My room.yaml", line: 1 },
  );
  assert.deepEqual(
    target("Edit `configuration.yaml`.", { config_file: "sensors.yaml" }),
    { path: "sensors.yaml", line: 1 },
  );
  for (const description of [
    "See `secrets.yaml`.",
    "See `bad\x00name.yaml`.",
    "See `/config/../outside.yaml`.",
    "See `file:///config/a.yaml`.",
    "See `https://example.test/configuration.yaml`.",
    "See /tmp/configuration.yaml.",
    "Check `a.yaml` and `b.yaml`.",
    "Check `a.yaml` and b.yaml.",
    "See [configuration.yaml](https://example.test).",
    "See `a.yaml` at a.yaml, line 8",
    "See `{path}`.",
    "See {name}.",
    "Look in `a.yaml` and {path}.",
  ])
    assert.equal(
      target(description, { path: "b.yaml", name: "`a.yaml`" }),
      undefined,
      description,
    );
  assert.equal(
    target("Try configuration.yaml.", { config_file: "../invalid.yaml" }),
    undefined,
  );
});
