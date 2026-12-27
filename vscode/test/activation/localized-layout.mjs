import assert from "node:assert/strict";

import { chromium } from "playwright";

import { fillPanel, localizedPages, openPanel } from "./panel-pages.mjs";
import { applyTheme } from "./panel-themes.mjs";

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
    const { bundle, pages } = await localizedPages(language);
    for (const [view, html] of Object.entries(pages)) {
      const { tab, errors } = await openPanel(browser, html);
      assert.equal(
        await tab.locator("html").getAttribute("lang"),
        Intl.getCanonicalLocales(language)[0],
      );
      const heading = {
        welcome: "Welcome to Spook",
        connected: "Welcome to Spook",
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
      await fillPanel(tab, view, bundle);
      const populated = {
        icons: "[role=option]",
        sidebar: "[role=option]",
        welcome: "#nearby button:visible",
        connected: "#tryAgain:visible",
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
      if (view === "scratchpad") await verifyScratchpad(tab);
      await verifyKeyboard(tab, view, bundle);
      assert.deepEqual(errors, []);
      await tab.close();
    }
  }
} finally {
  await browser.close();
}

// The result is what somebody sees first, also in a small panel, and stays
// where it is when a mistake comes and goes.
async function verifyScratchpad(tab) {
  await applyTheme(tab, "dark");
  await tab.evaluate(() => (document.body.style.fontSize = ""));
  const lines = (count) =>
    Array.from({ length: count }, (_, i) => "Lamp " + i).join("\n");
  const show = (text, more) =>
    tab.evaluate(
      (data) => window.dispatchEvent(new MessageEvent("message", { data })),
      {
        about: 1,
        home: "",
        heading: "Scratch",
        status: "Live",
        from: "From 10:23 PM",
        say: "",
        mistake: "",
        help: "",
        fill: "",
        canRun: true,
        byHand: false,
        blank: false,
        result: { type: "Text", old: false, text, note: "", listens: ["a.b"] },
        samples: { text: "", title: "Sample", note: "", wrong: false },
        goto: false,
        ...more,
      },
    );
  const boxes = () =>
    tab.evaluate(() =>
      ["value", "run", "given", "samples"].map((id) => {
        const { top, bottom } = document
          .getElementById(id)
          .getBoundingClientRect();
        return { id, top, bottom };
      }),
    );

  for (const [height, open] of [
    [380, false],
    [380, true],
    [800, true],
  ]) {
    await tab.setViewportSize({ width: 400, height });
    await tab.evaluate(
      (on) => (document.getElementById("given").open = on),
      open,
    );
    for (const text of ["5", lines(4), lines(400)]) {
      await show(text);
      const before = await boxes();
      const [value, ...rest] = before;
      const [run] = rest;
      assert.ok(run.top > value.top && run.bottom < value.bottom);
      assert.ok(value.top < 40, "the result is at the top");
      assert.ok(value.bottom <= height, "the result is in view");
      const page = await tab.evaluate(
        () => document.documentElement.scrollHeight,
      );
      assert.equal(page, height, "the page does not scroll");

      await show(text, {
        from: "From before, at 10:23 PM",
        mistake: "TemplateSyntaxError: " + "unexpected end ".repeat(4),
        say: "The result above is from before this mistake.",
        result: { type: "Text", old: true, text, note: "", listens: ["a.b"] },
      });
      const [later, ...others] = await boxes();
      assert.equal(later.top, value.top);
      assert.deepEqual(others, rest, "nothing moves for a mistake");
      const mistake = await tab.locator("#mistake").boundingBox();
      assert.ok(mistake.y >= later.bottom);
      const facts = await tab.locator("#facts").boundingBox();
      assert.ok(mistake.y + mistake.height <= facts.y);
    }
  }
  await tab.locator("#value").focus();
  await tab.keyboard.press("End");
  for (const action of ["run", "copy"]) {
    await tab.keyboard.press("Tab");
    await tab.keyboard.press("Enter");
    assert.equal((await tab.evaluate(() => window.lastMessage)).action, action);
  }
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
    const { scroll, ...opened } = await lastMessage();
    assert.equal(typeof scroll, "number");
    assert.deepEqual(opened, { action: "open", key: "one", query: "upstairs" });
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
