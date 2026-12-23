import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { previewPage } from "../../../src/editor/dashboards/preview-page.ts";

test("dashboard live packets write only changed labels, values and status", () => {
  const writes: string[] = [];
  function element() {
    let text = "";
    return {
      get textContent() {
        return text;
      },
      set textContent(value: string) {
        text = value;
        writes.push(value);
      },
      append() {},
      replaceChildren() {},
      contains: () => false,
    };
  }
  let receive!: (event: { data: unknown }) => void;
  const source = previewPage().match(/<script[^>]*>([\s\S]*?)<\/script>/)![1];
  runInNewContext(source, {
    acquireVsCodeApi: () => ({ postMessage() {}, getState() {} }),
    document: { querySelector: element, createElement: element },
    window: {
      scrollTo() {},
      addEventListener(_: string, handler: typeof receive) {
        receive = handler;
      },
    },
  });
  const packet = {
    status: "Connected",
    values: [
      ["sensor.one", { name: "One", value: "12" }],
      ["sensor.two", { name: "Two", value: "18" }],
    ] as const,
  };
  receive({
    data: {
      ...packet,
      model: {
        tabs: [],
        cards: [{ id: "sensor.one" }, { id: "sensor.two", title: "Fixed" }],
      },
    },
  });
  writes.length = 0;
  receive({ data: packet });
  assert.deepEqual(writes, []);
  receive({
    data: {
      ...packet,
      values: [
        ["sensor.one", { name: "First", value: "12" }],
        ["sensor.two", { name: "Second", value: "0" }],
      ],
    },
  });
  assert.deepEqual(writes, ["First", "0"]);
  writes.length = 0;
  receive({ data: { status: "Offline", values: [] } });
  assert.deepEqual(writes, ["Offline", "sensor.one", "—", "—"]);
});

test("oversized views keep the other tabs available even on first load", async () => {
  const { previewModel, ViewLimitError } =
    await import("../../../src/editor/dashboards/preview-model.ts");
  const text =
    "views:\n  - title: Large\n    sections:\n" +
    "      - {}\n".repeat(301) +
    "  - title: Small\n";
  const buttons: { onclick: () => void; textContent: string }[] = [];
  const nav = {
    contains: () => false,
    replaceChildren: () => (buttons.length = 0),
    append: (button: (typeof buttons)[number]) => buttons.push(button),
  };
  const main = { textContent: "", replaceChildren() {} };
  const messages: unknown[] = [];
  let receive!: (event: { data: unknown }) => void;
  runInNewContext(
    previewPage().match(/<script[^>]*>([\s\S]*?)<\/script>/)![1],
    {
      acquireVsCodeApi: () => ({
        postMessage: (data: unknown) => messages.push(data),
        getState() {},
      }),
      document: {
        querySelector: (tag: string) =>
          tag === "nav" ? nav : tag === "main" ? main : {},
        createElement: () => ({ setAttribute() {} }),
      },
      window: {
        scrollTo() {},
        addEventListener(_: string, handler: typeof receive) {
          receive = handler;
        },
      },
    },
  );
  assert.throws(
    () => previewModel(text, 0),
    (error) => {
      assert.ok(error instanceof ViewLimitError);
      receive({ data: { error: error.message, navigation: error.navigation } });
      return true;
    },
  );
  assert.match(main.textContent, /300 cards/);
  assert.deepEqual(
    buttons.map((b) => b.textContent),
    ["Large", "Small"],
  );
  buttons[1].onclick();
  assert.deepEqual(messages, ["ready", 1]);
  receive({
    data: { model: previewModel(text, 0, 1), values: [], status: "" },
  });
  assert.match(main.textContent, /No cards/);
  receive({ data: { error: "YAML error" } });
  assert.equal(buttons.length, 0);
});

test("a new layout keeps focus and scroll, also in a page that was hidden", () => {
  const steps: string[] = [];
  const state = { scroll: 240 };
  const page = { scrollY: 0 };
  const nav = {
    contains: () => true,
    replaceChildren() {},
    append() {},
    children: [{ focus: () => steps.push("focus") }],
  };
  const main = { replaceChildren() {}, append: () => steps.push("card") };
  let receive!: (event: { data: unknown }) => void;
  runInNewContext(
    previewPage().match(/<script[^>]*>([\s\S]*?)<\/script>/)![1],
    {
      acquireVsCodeApi: () => ({
        postMessage() {},
        getState: () => state,
        setState() {},
      }),
      document: {
        querySelector: (tag: string) =>
          tag === "nav" ? nav : tag === "main" ? main : {},
        createElement: () => ({
          setAttribute() {},
          append() {},
          classList: { add() {} },
        }),
      },
      window: Object.assign(page, {
        scrollTo: (_: number, y: number) => steps.push("scroll " + y),
        addEventListener(name: string, handler: typeof receive) {
          if (name === "message") receive = handler;
        },
      }),
    },
  );
  const data = {
    model: { tabs: ["One"], index: 0, cards: [{ kind: "row", title: "A" }] },
    values: [],
    note: "",
    status: "",
  };
  receive({ data });
  page.scrollY = 80;
  receive({ data });
  assert.deepEqual(steps, [
    "card",
    "focus",
    "scroll 240",
    "card",
    "focus",
    "scroll 80",
  ]);
});
