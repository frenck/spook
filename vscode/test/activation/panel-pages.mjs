import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { detailsPage } from "../../src/connection/details/page.ts";
import { connectionReport } from "../../src/connection/details/report.ts";
import { welcomeHtml } from "../../src/connection/welcome-html.ts";
import { previewPage } from "../../src/editor/dashboards/preview-page.ts";
import { detailHtml } from "../../src/editor/diagnostics/detail.ts";
import { LogReport } from "../../src/editor/diagnostics/log-report.ts";
import { reportPage } from "../../src/editor/diagnostics/report-page.ts";
import { tryPage } from "../../src/editor/dry-run/page.ts";
import { page as inspection } from "../../src/editor/explore/inspection/page.ts";
import { graphHtml } from "../../src/editor/explore/xray/graph/layout.ts";
import { iconPage } from "../../src/editor/icons/icon-page.ts";
import { scratchPage } from "../../src/editor/scratchpad/page.ts";
import { scenarioModel } from "../../src/editor/simulation/model.ts";
import {
  simulationPage,
  simulationView,
} from "../../src/editor/simulation/page.ts";
import { whyPage } from "../../src/editor/why/page.ts";
import { initializeTranslations } from "../../src/i18n.ts";
import { initializeGhosts } from "../../src/pages/ghost.ts";
import {
  activityGroups,
  subscriptionGroups,
} from "../../src/protocol/activity.ts";
import { defaultStyles } from "./panel-themes.mjs";

// The ghosts come from the media folder, like in VS Code.
const media = { path: "", with: ({ path }) => path };
const webview = { asWebviewUri: (path) => "https://media.test" + path };
initializeGhosts(media);

const longName = "Canal House · Upstairs hallway and staircase lighting";
const sensor = {
  name: longName,
  id: "sensor.upstairs_hallway_temperature_and_humidity_monitor",
};
const remote = {
  name: longName,
  home: "https://example.test/",
  address: "https://example.test/",
  client: {
    result: { capabilities: ["script.open"] },
    request: async () => ({}),
    activity: () => ({
      pending: 0,
      subscriptions: 0,
      count: 9,
      p50: 12,
      p95: 40,
      failed: 0,
      timeouts: 0,
      groups: [],
    }),
  },
};

// The longest reason for a sketch, with its button.
const sketchReason = (bundle) => ({
  text: bundle[
    "This is a sketch, because there is no browser tab here. A browser shows the real dashboard, and follows what you type."
  ],
  browser() {},
});

// Where a log entry can come from.
const origins = [
  { domain: "upstairs_hallway_lighting", name: longName, custom: true },
  { domain: "hue", name: "Philips Hue", custom: false },
].map((integration) => ({
  ...integration,
  replacesBuiltIn: integration.custom,
  foundation: false,
  libraries: [],
  issueTracker:
    "https://github.com/canal-house/upstairs-hallway-and-staircase-lighting",
}));

// Every page Spook draws itself, with the texts of one language. Also gives
// what the extension sends to a page once it is ready.
export async function localizedPages(language) {
  const bundle = JSON.parse(
    readFileSync(
      new URL(
        "../../l10n/bundle.l10n" +
          (language === "en" ? "" : "." + language) +
          ".json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  initializeTranslations(language, {
    bundle,
    t: (key, ...args) =>
      (bundle[key] ?? key).replace(/\{(\d+)\}/g, (_, index) => args[index]),
  });
  const log = {
    key: "group",
    logger: "test.integration",
    level: "ERROR",
    count: 3,
    messages: ["First failure", "Second failure"],
    exception: "Traceback",
    raised: "TimeoutError",
    origin: { certainty: "sure", integrations: origins.slice(1) },
  };
  const pages = {
    connection: detailsPage(remote, await connectionReport(remote), {
      desktop: true,
      extension: "1.0",
      canSignOut: true,
    }),
    repairForm: detailHtml({
      row: {
        type: "repair",
        item: {
          key: "test",
          severity: "warning",
          domain: "spook",
          issueId: "demo",
          title: "Repair",
          fixable: true,
          ignored: false,
        },
      },
      version: 3,
      canAskCopilot: true,
      step: {
        submit: bundle.Submit,
        fields: [
          {
            key: "next_step_id",
            label: bundle.Repair,
            required: true,
            type: "select",
            options: [{ label: longName, value: "configure" }],
          },
        ],
      },
    }),
    repair: detailHtml({
      row: {
        type: "repair",
        item: {
          key: "test",
          severity: "warning",
          domain: "http",
          issueId: "http_config",
          title: "HTTP configuration",
          description: "Check `configuration.yaml`",
          fixable: false,
          ignored: false,
        },
      },
      version: 1,
      canAskCopilot: true,
      location: "scripts.yaml · Line 12",
    }),
    log: detailHtml({
      row: { type: "log", item: log },
      version: 2,
      canAskCopilot: true,
      report: new LogReport(log, "2026.12.1"),
    }),
    report: reportPage(
      "Logger: test.integration\n" + "x".repeat(200),
      { name: "github.com/home-assistant/core", existing: "", form: "" },
      1,
    ),
    dashboard: previewPage(webview, sketchReason(bundle)),
    scratchpad: scratchPage(remote.name, webview),
    graph: graphHtml(
      {
        title: "Hallway climate",
        subtitle: "sensor.hallway_temperature",
        back: true,
        inspect: true,
        panel: true,
        uses: { groups: [], notes: [], coverage: "limited", retry: false },
        usedBy: {
          groups: [
            {
              label: bundle["Used by"],
              rows: [
                {
                  key: "one",
                  ...sensor,
                  kind: "entity",
                  evidence: "Hallway lighting",
                  missing: false,
                },
              ],
            },
          ],
          notes: [],
          coverage: "partial",
          retry: true,
        },
      },
      "graph",
    ),
    icons: iconPage("https://media.test/icons.js", true),
    sidebar: iconPage("https://media.test/icons.js", false),
    welcome: welcomeHtml("layout", "desktop"),
    connected: welcomeHtml("layout", "desktop"),
    entity: inspection({
      home: "Canal House",
      title: longName,
      id: sensor.id,
      leaves: [sensor],
      device: false,
      folders: false,
      location: "Ground floor › Hallway",
    }),
    device: inspection({
      home: "Canal House",
      title: longName,
      id: "a".repeat(32),
      leaves: [sensor],
      device: true,
      folders: false,
      location: "Ground floor › Hallway",
    }),
  };
  return { bundle, pages };
}

// What Welcome gets to show about a home.
function connectedHome(title, away) {
  return {
    view: "home",
    title,
    detail: longName,
    away,
    offers: [
      "openAutomation",
      "openScript",
      "openScene",
      "openDashboard",
      "openConfigurationFolder",
    ],
  };
}

const drawing =
  "data:image/svg+xml;base64," +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#888" d="M4 4h16v16H4z"/></svg>',
  ).toString("base64");

const automation = `alias: Hallway
mode: restart
triggers:
  - trigger: state
    entity_id: binary_sensor.hallway_motion
    for: "00:02:00"
actions:
  - action: light.turn_on
  - delay: 3000
  - action: light.turn_off
`;

// The same pages on a bad day: long names, every button, a lost connection and
// something to warn about. After localizedPages, which sets the language.
export async function fullPages(bundle) {
  const text = (key, ...args) =>
    (bundle[key] ?? key).replace(/\{(\d+)\}/g, (_, index) => args[index]);
  const values = { value: "1,013.25 hPa", name: longName };
  const group = (label) => ({
    label,
    count: 88,
    p50: 12,
    p95: 1840,
    failed: 2,
    timeouts: 1,
  });
  const busy = {
    ...remote,
    home: "https://canal-house-upstairs-hallway.example.test:8123/",
    address: "https://canal-house-upstairs-hallway.example.test:8123/",
    client: {
      homeassistant: "2026.12.3",
      result: {
        capabilities: ["automation.open", "editor.folder"],
        version: "7.0.0",
        protocol: 1,
      },
      request: () => Promise.reject(new Error("offline")),
      activity: () => ({
        ...group(),
        count: 100,
        pending: 12,
        subscriptions: 24,
        groups: activityGroups.map(group),
        subscriptionGroups: subscriptionGroups.map((label) => ({
          label,
          count: 3,
        })),
      }),
    },
  };
  const repair = {
    key: "test",
    severity: "error",
    domain: "homeassistant_hardware_configuration",
    issueId: "deprecated_yaml_import_issue_homeassistant_hardware",
    title: "The YAML configuration of " + longName + " is being removed",
    description:
      "Remove `homeassistant_hardware_configuration:` from **configuration.yaml**.\n- First\n- Second",
    created: "2026-02-07T21:04:11+00:00",
    breaksIn: "2027.1.0",
    fixable: true,
    ignored: true,
    link: true,
    document: { kind: "automation" },
    location: { path: "packages/upstairs_hallway_lighting.yaml", line: 1 },
  };
  const log = {
    key: "group",
    logger: "homeassistant.components.upstairs_hallway_lighting",
    level: "WARNING",
    count: 1234,
    messages: [longName, "x".repeat(130)],
    exception: 'Traceback (most recent call last):\n  File "a.py"',
    raised: "TimeoutError",
    source: "components/upstairs_hallway_lighting/sensor.py:123",
    origin: { certainty: "probably", integrations: origins },
  };
  const report = new LogReport(log, "2026.12.1");
  report.choose("upstairs_hallway_lighting");
  const card = (kind, more) => ({ kind, id: sensor.id, ...more });
  const history = (items, unit) => ({
    history: { start: 0, end: 86400000, unit, limited: true, items },
  });
  const inspected = {
    values: ["1,013.25 hPa"],
    status: text("Disconnected"),
    offline: true,
    hasState: true,
    watched: true,
    hours: 24,
    device: true,
    rows: ["Device", "Device class", "Area", "Integration", "Last changed"].map(
      (key) => [key, longName],
    ),
    attributes: ["friendly_name", "supported_color_modes", "min"].map(
      (key) => ({ key, label: key, description: longName }),
    ),
  };
  const entity = () =>
    inspection({
      home: longName,
      title: longName,
      id: sensor.id,
      leaves: [{ ...sensor, source: "template" }],
      device: false,
      folders: true,
      location: "Ground floor › Hallway",
    });
  const references = {
    usage: [
      { kind: text("Automation"), label: longName },
      { kind: text("Dashboard"), label: "Lovelace" },
    ],
    truncated: true,
    version: 1,
  };

  const side = (...labels) => ({
    groups: labels.map(text).map((label) => ({
      label,
      rows: ["entity", "device", "dashboard"].map((kind, i) => ({
        key: label + kind,
        ...sensor,
        kind,
        evidence: longName,
        missing: i === 1,
        source: true,
      })),
    })),
    notes: [text("Some targets are unresolved.")],
    coverage: "partial",
    retry: true,
  });
  const named = { id: "automation.hallway", name: longName, target: 0 };
  const button = (label) => ({ label, target: 1, describe: label });
  const reason = (key, more) => ({
    // The name in the middle of the sentence is a button of its own.
    text: text(key, "|", "9,999 lx")
      .split("|")
      .flatMap((part, i) => (i ? [named, part] : [part])),
    more: [],
    rows: [],
    buttons: [],
    ...more,
  });
  const answered = {
    version: 1,
    focus: false,
    heading: text("{0} is on, since {1}", longName, "23:14"),
    question: text("Why Is This On?"),
    ordered: true,
    rows: [
      reason("Turned on by the automation {0}.", {
        more: [[text("The steps of that run are not kept.")]],
        buttons: [button(text("Show Line")), button(text("Open Run"))],
      }),
      reason("{0} asked for it."),
    ],
    notes: [
      text("The recorder keeps {0} days.", 10),
      text("Times are those of your home, {0}.", "Europe/Amsterdam"),
    ],
    status: text("Asked at {0}", "23:40"),
    about: text("Around {0}", "2026-12-20 23:14"),
    time: text("Another Moment…"),
    back: true,
    other: true,
    asking: false,
    offline: false,
  };

  const value = (key, input, more) => ({
    key,
    label: longName,
    id: "sensor." + "a".repeat(60),
    input,
    value: "",
    notes: [text("Only the clock moves. Your home stays as it is now.")],
    mark: text("Pretended"),
    back: text("Put back {0}", longName),
    ...more,
  });
  const tried = {
    version: 1,
    focus: false,
    heading: longName,
    question: text("What Would This Do Now?"),
    ordered: true,
    result: text("This would change {0}, and run {1}.", longName, "notify.a"),
    rows: [
      reason("Would turn on {0}.", {
        more: [[text("It is off now.")]],
        buttons: [button(text("Show Line"))],
      }),
      // A script in a round of a loop, as deep as most answers go.
      reason("Would repeat this.", {
        rows: [
          {
            ...reason("Would repeat this."),
            text: [text("In round {0}:", 2)],
            rows: [
              reason("Would run the script {0}.", {
                buttons: [button(text("Show Line"))],
                rows: [
                  reason("Would turn on {0}.", {
                    buttons: [button(text("Show Line"))],
                  }),
                ],
              }),
            ],
          },
        ],
      }),
    ],
    notes: [text("This uses a blueprint, so the steps are in there.")],
    status: text("Asked at {0}", "23:40"),
    about: text("With your home as it is at {0}.", "23:40"),
    stale: true,
    hint: true,
    devices: true,
    other: text("What Changes Compared to Saved?"),
    values: [
      value("choice", {
        as: "choice",
        options: [{ value: "", label: text("Not filled in") }],
      }),
      value("text", { as: "text", unit: "µg/m³" }),
      value("time", { as: "time" }),
      value("only looked at", undefined, { value: "a".repeat(200) }),
    ],
    really: true,
    asking: false,
    offline: false,
  };

  return {
    why: { html: whyPage(longName, webview), messages: [answered] },
    tryNow: { html: tryPage(longName, webview), messages: [tried] },
    whyNot: {
      html: whyPage(longName, webview),
      messages: [
        {
          ...answered,
          ordered: false,
          heading: longName,
          rows: [
            reason("None of its triggers started it.", {
              source: text("Worked out from the history"),
              rows: [
                reason("{0} did not go above {1}.", {
                  buttons: [button(text("Show Line"))],
                }),
              ],
            }),
          ],
          status: [text("Disconnected"), text("Asked at {0}", "23:40")].join(
            " · ",
          ),
          offline: true,
        },
      ],
    },
    connection: {
      html: detailsPage(busy, await connectionReport(busy), {
        desktop: true,
        extension: "7.0",
        canSignOut: true,
      }),
      messages: [],
    },
    simulation: {
      html: simulationPage(),
      messages: [
        {
          ...simulationView(
            scenarioModel(automation, 0, "automation"),
            "restart",
          ),
          note: text(
            "This automation cannot be simulated the way it is now. This is the last version that worked.",
          ),
        },
      ],
    },
    repair: {
      html: detailHtml({
        row: { type: "repair", item: repair },
        version: 1,
        canOpenYaml: true,
        canOpenDocument: true,
        canAskCopilot: true,
        location: "packages/upstairs_hallway_lighting.yaml · 1",
        step: { description: longName, fields: [] },
      }),
      messages: [],
    },
    repairFields: {
      html: detailHtml({
        row: { type: "repair", item: { ...repair, severity: "warning" } },
        version: 1,
        canOpenYaml: true,
        canAskCopilot: true,
        step: {
          submit: text("Submit"),
          title: longName,
          errors: [text("Choose a run to inspect its recorded YAML")],
          fields: [
            { key: "a", label: longName, type: "text", required: true },
            {
              key: "b",
              label: longName,
              type: "select",
              options: [{ label: longName, value: "a" }],
              help: "Used for `configuration.yaml`",
            },
            { key: "c", label: longName, type: "checkbox", initial: true },
            { key: "d", label: longName, type: "number", min: 0, max: 9 },
          ],
        },
      }),
      messages: [],
    },
    log: {
      html: detailHtml({
        row: { type: "log", item: log },
        version: 2,
        canOpenYaml: true,
        canAskCopilot: true,
        location: "packages/upstairs_hallway_lighting.yaml · 12",
        report,
      }),
      messages: [],
    },
    report: {
      html: reportPage(report.text, report.place, 1),
      messages: [],
    },
    graph: {
      html: graphHtml(
        {
          title: longName,
          subtitle: sensor.id,
          back: true,
          inspect: true,
          panel: true,
          uses: side("Uses", "Targets devices"),
          usedBy: side("Used by", "Entities on this device"),
        },
        "graph",
      ),
      messages: [{ connection: text("Disconnected"), offline: true }],
    },
    dashboard: {
      html: previewPage(webview, sketchReason(bundle)),
      messages: [
        {
          model: {
            title: longName,
            tabs: [longName, "Home"],
            index: 0,
            cards: [
              {
                kind: "grid",
                columns: 4,
                title: longName,
                children: Array(4).fill(card("tile")),
              },
              {
                kind: "horizontal-stack",
                children: Array(3).fill(card("tile", { title: longName })),
              },
              {
                kind: "glance",
                title: longName,
                children: Array(3).fill(card("row")),
              },
              { kind: "entities", children: [card("row"), card("row")] },
              { kind: "heading", title: longName },
              {
                kind: "markdown",
                text: "## Hallway\n{{ states('sensor.a') }}",
              },
              { kind: "unsupported", title: "custom:mini-graph-card" },
            ],
          },
          values: [[sensor.id, values]],
          status:
            text("Disconnected") + " · " + text("States from {0}", "21:04:11"),
          note: text("Fix the dashboard YAML to resume the preview."),
        },
      ],
    },
    scratchpad: {
      html: scratchPage(longName, webview),
      messages: [
        {
          home: longName,
          heading: longName,
          status: text("Mistake"),
          from: text("From before, at {0}", "21:04:11"),
          say: text("The result above is from before this mistake."),
          mistake: "TemplateSyntaxError: " + sensor.id,
          help: "",
          fill: text("Fill In {0}", "trigger"),
          main: "fill",
          canRun: true,
          byHand: true,
          blank: false,
          result: {
            type: text("Text"),
            old: true,
            text: sensor.id.repeat(12),
            note: text("Cut here. {0} more lines.", "9,500"),
            listens: [text("Entities · {0}", sensor.id)],
          },
          samples: {
            text: "trigger:\n  entity_id: " + sensor.id,
            title: text("Sample Values ({0})", 1),
            note: "",
            wrong: false,
            take: true,
          },
          goto: true,
        },
      ],
    },
    icons: {
      html: iconPage("https://media.test/icons.js", true),
      icons: true,
    },
    sidebar: {
      html: iconPage("https://media.test/icons.js", false),
      icons: true,
    },
    welcome: {
      html: welcomeHtml("layout", "web", webview),
      messages: [
        {
          view: "start",
          title: text("Welcome to Spook"),
          detail: "",
          away: false,
        },
        { looking: text("Looking for homes on your network…") },
        { id: 1, name: longName, address: busy.home, nearby: false },
        { id: 2, name: "Home", address: busy.home, nearby: true },
        { notice: text("Connect to Home Assistant to browse icons.") },
      ],
    },
    connected: {
      html: welcomeHtml("layout", "desktop", webview),
      messages: [connectedHome(text("Connected to {0}", longName), true)],
    },
    entity: {
      html: entity(),
      messages: [
        inspected,
        history(
          [
            { timestamp: 0, state: "1013.25" },
            { timestamp: 40000000, state: "1016.5" },
            { timestamp: 60000000, state: "unavailable" },
          ],
          "hPa",
        ),
      ],
    },
    entityStates: {
      html: entity(),
      messages: [
        inspected,
        history([
          { timestamp: 0, state: "armed_away" },
          { timestamp: 30000000, state: "disarmed" },
          { timestamp: 60000000, state: "armed_away" },
        ]),
      ],
    },
    usage: {
      html: entity(),
      tab: "#usage-tab",
      messages: [inspected, references],
    },
    device: {
      html: inspection({
        home: longName,
        title: longName,
        id: "a".repeat(32),
        leaves: [sensor, { ...sensor, name: "Lux" }],
        device: true,
        folders: false,
        location: "Ground floor › Hallway",
      }),
      messages: [{ ...inspected, values: ["1,013.25 hPa", longName] }],
    },
  };
}

export async function fillFullPanel(tab, { messages, icons, tab: open }) {
  if (open) await tab.locator(open).click();
  await tab.evaluate(
    ({ messages, icons, drawing }) => {
      const send = (data) =>
        window.dispatchEvent(new MessageEvent("message", { data }));
      for (const message of messages ?? []) send(message);
      if (!icons) return;

      send({
        type: "reset",
        generation: 1,
        home: "one",
        sets: ["mdi", "material-symbols-light"],
      });
      const names = ["home-thermometer-outline", "lamp", "lamp-off", "stairs"];
      send({
        type: "results",
        generation: 1,
        request: window.lastMessage.request,
        offset: 0,
        total: 14000,
        countLabel: "14,000",
        items: names.map((name, i) => ({
          id: "material-symbols-light:" + name,
          keywords: [],
          image: i < 3 ? drawing : undefined,
        })),
      });
    },
    { messages, icons, drawing },
  );
  // Closed details hold text as well.
  await tab.evaluate(() => {
    for (const node of document.querySelectorAll("details")) node.open = true;
  });
}

export async function openPanel(browser, html) {
  const tab = await browser.newPage();
  const errors = [];
  tab.on("pageerror", (error) => errors.push(error.message));
  await tab.evaluate(() => {
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.lastMessage = message;
      },
      getState() {},
      setState() {},
    });
  });
  await tab.route("https://media.test/**", (route) => {
    const file = new URL(route.request().url()).pathname;
    assert.ok(
      file === "/icons.js" || /^\/\w+-(dark|light)\.(gif|svg)$/.test(file),
    );
    return route.fulfill({
      path: new URL("../../media" + file, import.meta.url).pathname,
    });
  });
  await tab.setContent(
    html.replace("<head>", "<head><style>" + defaultStyles + "</style>"),
  );
  return { tab, errors };
}

export async function fillPanel(tab, view, bundle) {
  await tab.evaluate(
    ({ view, sensor, longName, countLabel, welcome, looking, connected }) => {
      const send = (data) =>
        window.dispatchEvent(new MessageEvent("message", { data }));
      if (view === "connected") {
        send(connected);
      } else if (view === "welcome") {
        send({ view: "start", title: welcome, detail: "", away: false });
        send({ looking });
        send({
          id: 1,
          name: longName,
          address: "https://canal-house.example.test:8123/",
          nearby: true,
        });
      } else if (view === "icons" || view === "sidebar") {
        send({
          type: "reset",
          generation: 1,
          home: "one",
          sets: ["mdi", "spook"],
        });
        send({
          type: "results",
          generation: 1,
          request: window.lastMessage.request,
          offset: 0,
          total: 2,
          countLabel,
          items: [
            { id: "mdi:home-thermometer-outline", keywords: [] },
            { id: "mdi:lamp", keywords: [] },
          ],
        });
      } else if (view === "device" || view === "entity") {
        send({
          values: ["19.4 °C"],
          status: "Live",
          hours: 3,
          device: true,
          rows: [["Device", longName]],
          attributes: [
            {
              key: "friendly_name",
              label: "friendly_name",
              description: longName,
            },
          ],
        });
        send({
          usage: [{ kind: "Automation", label: longName }],
          version: 1,
        });
        send({
          usageIcons: [{ viewBox: "0 0 24 24", path: "M1 1L12 12Z" }],
          version: 1,
        });
        if (view === "entity")
          send({
            history: {
              start: 0,
              end: 3600000,
              unit: "°C",
              items: [
                { timestamp: 0, state: "19" },
                { timestamp: 1800000, state: "19.4" },
              ],
            },
          });
      } else if (view === "dashboard") {
        send({
          model: {
            title: longName,
            tabs: ["Home", longName],
            index: 0,
            cards: [{ kind: "row", id: sensor.id }],
          },
          values: [[sensor.id, { name: longName, value: "19.4 °C" }]],
          status: "Live",
        });
      }
    },
    {
      view,
      sensor,
      longName,
      countLabel: bundle["{0} icons"].replace("{0}", "2"),
      welcome: bundle["Welcome to Spook"],
      looking: bundle["Looking for homes on your network…"],
      connected: connectedHome(
        bundle["Connected to {0}"].replace("{0}", longName),
        true,
      ),
    },
  );
}
