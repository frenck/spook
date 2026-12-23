import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { initializeTranslations } from "../../src/i18n.ts";
import { welcomeHtml } from "../../src/connection/welcome-html.ts";
import { page as inspection } from "../../src/editor/explore/inspection/page.ts";

import { detailsPage } from "../../src/connection/details/page.ts";
import { connectionReport } from "../../src/connection/details/report.ts";
import { detailHtml } from "../../src/editor/diagnostics/detail.ts";
import { graphHtml } from "../../src/editor/explore/xray/graph/layout.ts";
import { iconPage } from "../../src/editor/icons/icon-page.ts";
import { inputPage } from "../../src/editor/templates/input-page.ts";
import { previewPage } from "../../src/editor/dashboards/preview-page.ts";
const longName = "Canal House · Upstairs hallway and staircase lighting";
const sensor = {
  name: longName,
  id: "sensor.upstairs_hallway_temperature_and_humidity_monitor",
};
const remote = {
  name: longName,
  home: "https://example.test/",
  client: {
    result: { capabilities: ["script.open"] },
    request: async () => ({}),
    activity: () => ({ count: 9, groups: [] }),
  },
};
const browser = await chromium.launch();
try {
  for (const language of [
    "en",
    "de",
    "es",
    "fr",
    "it",
    "ja",
    "nl",
    "pt-br",
    "zh-cn",
  ]) {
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
    const pages = {
      connection: detailsPage(
        remote,
        await connectionReport(remote),
        true,
        "1.0",
        true,
      ),
      repairForm: detailHtml(
        {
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
        false,
        3,
        false,
        true,
        undefined,
        {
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
      ),
      repair: detailHtml(
        {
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
        false,
        1,
        false,
        true,
        "scripts.yaml · Line 12",
      ),
      log: detailHtml(
        {
          type: "log",
          item: {
            key: "group",
            logger: "test.integration",
            level: "ERROR",
            count: 3,
            messages: ["First failure", "Second failure"],
            exception: "Traceback",
          },
        },
        false,
        2,
        false,
        true,
      ),
      dashboard: previewPage(),
      template: inputPage(remote.name, "{{ trigger.entity_id }}", true),
      graph: graphHtml(
        {
          title: "Hallway climate",
          subtitle: "sensor.hallway_temperature",
          notes: [],
          coverage: "partial",
          retry: true,
          back: true,
          inspect: true,
          groups: [
            {
              label: bundle.Automations,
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
        },
        "graph",
      ),
      icons: iconPage(
        "https://media.test",
        (file) => "https://media.test/" + file,
        true,
      ),
      sidebar: iconPage(
        "https://media.test",
        (file) => "https://media.test/" + file,
        false,
      ),
      welcome: welcomeHtml("layout", "data:", () => "data:,", true),
      entity: inspection(
        "Canal House",
        longName,
        sensor.id,
        [sensor],
        false,
        false,
        "Ground floor › Hallway",
      ),
      device: inspection(
        "Canal House",
        longName,
        "a".repeat(32),
        [sensor],
        true,
        false,
        "Ground floor › Hallway",
      ),
    };
    for (const [view, html] of Object.entries(pages)) {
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
        assert.ok(["/icons.js", "/icons.css"].includes(file));
        return route.fulfill({
          path: new URL("../../media" + file, import.meta.url).pathname,
        });
      });
      await tab.setContent(html);
      assert.equal(
        await tab.locator("html").getAttribute("lang"),
        Intl.getCanonicalLocales(language)[0],
      );
      const heading = {
        welcome: "Welcome to Spook",
        dashboard: "Dashboard preview",
        icons: "Icons",
      }[view];
      if (heading)
        assert.equal(await tab.locator("h1").textContent(), bundle[heading]);
      if (view === "entity" || view === "device")
        assert.equal(
          await tab.locator("#overview-tab").textContent(),
          bundle.Overview,
        );
      if (view === "sidebar")
        assert.equal(
          await tab.locator("input").getAttribute("placeholder"),
          bundle["Search icons"],
        );
      await tab.evaluate(
        ({ view, sensor, longName, countLabel }) => {
          const send = (data) =>
            window.dispatchEvent(new MessageEvent("message", { data }));
          if (view === "welcome") {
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
        },
      );
      const populated = {
        icons: "[role=option]",
        sidebar: "[role=option]",
        welcome: "#nearby button",
        dashboard: "main strong",
        device: ".member b",
        entity: "#facts dd",
        graph: ".node",
      }[view];
      if (populated) assert.ok(await tab.locator(populated).count(), view);
      for (const [width, fontSize, contrast] of [
        [1024, 14, false],
        [320, 14, false],
        [320, 20, true],
      ]) {
        await tab.setViewportSize({ width, height: 800 });
        await tab.emulateMedia({
          forcedColors: contrast ? "active" : "none",
          reducedMotion: "reduce",
        });
        await tab.evaluate((size) => {
          document.documentElement.style.fontSize = size + "px";
          document.documentElement.style.setProperty(
            "--vscode-font-size",
            size + "px",
          );
          document.body.style.fontSize = size + "px";
          for (const node of document.querySelectorAll("button,input,select"))
            node.style.fontSize = "inherit";
        }, fontSize);
        const overflow = await tab.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll("button,h1")]
            .filter(
              (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1,
            )
            .map((el) => el.tagName + " " + el.textContent.trim().slice(0, 40)),
        );
        assert.deepEqual(
          overflow,
          [],
          language + " " + view + " " + width + " " + fontSize,
        );
      }
      await verifyKeyboard(tab, view, bundle);
      assert.deepEqual(errors, []);
      await tab.close();
    }
  }
} finally {
  await browser.close();
}

async function verifyKeyboard(tab, view, bundle) {
  const press = (key) => tab.keyboard.press(key);
  const focused = (selector) =>
    tab.locator(selector).evaluate((el) => document.activeElement === el);
  const lastMessage = () => tab.evaluate(() => window.lastMessage);
  tab.setDefaultTimeout(2000);
  if (view === "repairForm") {
    const submit = tab.getByRole("button", {
      name: bundle.Submit,
      exact: true,
    });
    await submit.focus();
    await press("Enter");
    assert.ok(await focused(".flow input"));
    await press("Space");
    await submit.focus();
    await press("Enter");
    assert.deepEqual(await lastMessage(), {
      version: 3,
      action: "submit",
      values: ["configure"],
    });
    assert.ok(await submit.isDisabled());
  } else if (view === "repair" || view === "log") {
    const fix = tab.getByRole("button", {
      name: bundle["Fix with Copilot…"],
      exact: true,
    });
    assert.equal(await fix.count(), 1);
    assert.ok(await fix.isVisible());
    await fix.focus();
    await press("Enter");
    // The host resolves the current row. No diagnostic text crosses here.
    assert.deepEqual(await lastMessage(), {
      action: "copilot",
      version: view === "repair" ? 1 : 2,
    });
    await tab.locator('button[data-action="home"]').focus();
    await press("Space");
    assert.deepEqual(await lastMessage(), {
      action: "home",
      version: view === "repair" ? 1 : 2,
    });
  } else if (view === "sidebar" || view === "icons") {
    const search = tab.getByRole("searchbox", { name: bundle["Search icons"] });
    await search.focus();
    await press("ArrowDown");
    await press("ArrowRight");
    const selected = "[role=option][aria-selected=true]";
    assert.ok(await focused(selected));
    assert.equal(
      await tab.locator(selected).getAttribute("aria-label"),
      "mdi:lamp",
    );
    await press("Enter");
    await press("Tab");
    const copy = tab.getByRole("button", {
      name: bundle["Copy ID"] + " mdi:lamp",
      exact: true,
    });
    assert.ok(await copy.evaluate((el) => document.activeElement === el));
    await press("Space");
    assert.deepEqual(await lastMessage(), {
      type: "copy",
      generation: 1,
      id: "mdi:lamp",
    });
    await press("Escape");
    assert.ok(await focused(selected));
    await press("Escape");
    assert.ok(await focused("input[type=search]"));
  } else if (view === "dashboard") {
    await tab.locator("nav button").first().focus();
    await press("Tab");
    await press("Enter");
    assert.equal(await lastMessage(), 1);
  } else if (view === "graph") {
    await press("/");
    assert.ok(await focused("input[type=search]"));
    await tab.keyboard.type("upstairs");
    await press("ArrowDown");
    assert.ok(await focused("button[data-action=open]"));
    await press("Enter");
    assert.deepEqual(await lastMessage(), { action: "open", key: "one" });
  } else if (view === "entity" || view === "device") {
    await tab.locator("#overview-tab").focus();
    await press("ArrowRight");
    assert.ok(await focused("#usage-tab"));
    assert.equal(
      await tab
        .getByRole("tab", { selected: true })
        .getAttribute("aria-controls"),
      "usage",
    );
    assert.equal(await tab.getByRole("tabpanel").getAttribute("id"), "usage");
    assert.equal(await tab.locator("#matches .symbol path").count(), 1);
    await tab.locator("#matches button").focus();
    await press("Enter");
    assert.deepEqual(await lastMessage(), { index: 0, version: 1 });
    await tab.locator("#usage-tab").focus();
    await press("Home");
    assert.ok(await focused("#overview-tab"));
    if (view === "device") {
      await tab.locator("[data-index]").first().focus();
      await press("Enter");
      assert.equal(await lastMessage(), 0);
      return;
    }
    const slider = tab.getByRole("slider", { name: bundle["Recorded states"] });
    await slider.focus();
    await press("Home");
    assert.equal(await slider.getAttribute("aria-valuenow"), "0");
    await press("ArrowRight");
    assert.equal(await slider.getAttribute("aria-valuenow"), "1");
    assert.match(await slider.getAttribute("aria-valuetext"), /19[.,]4 °C/);
    await tab.locator("#facts button").focus();
    await tab.evaluate(() =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            values: ["20 °C"],
            status: "Live",
            hours: 3,
            device: true,
            rows: [["Device", "Climate"]],
            attributes: [],
          },
        }),
      ),
    );
    assert.ok(await focused("#facts button"));
    await press("Enter");
    assert.equal(await lastMessage(), "device");
  }
}
