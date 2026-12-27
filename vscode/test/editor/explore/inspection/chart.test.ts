import assert from "node:assert/strict";
import test from "node:test";

import {
  type ChartHistory,
  chartScript,
  chartSeries,
} from "../../../../src/editor/explore/inspection/chart.ts";

const period = { start: 0, end: 1000 };
test("the last state before history starts carries forward and duplicate changes collapse", () => {
  const items = [
    { timestamp: 1, state: "2" },
    { timestamp: -100, state: "old" },
    { timestamp: -1, state: "10" },
    { timestamp: 1, state: "unknown" },
    { timestamp: 1001, state: "future" },
  ];
  assert.deepEqual(chartSeries({ ...period, items }), [
    { timestamp: 0, state: "10", missing: false, value: 10 },
    { timestamp: 1, state: "unknown", missing: true, value: undefined },
  ]);
});

// Execute the same standalone script as the webview without a browser dependency.
class Node {
  readonly props = new Map<string, string>();
  children: Node[] = [];
  clientWidth = 620;
  textContent = "";
  tag: string;
  onkeydown?: (event: { key: string; preventDefault: () => void }) => void;
  constructor(tag: string) {
    this.tag = tag;
  }
  setAttribute(key: string, value: string) {
    this.props.set(key, value);
  }
  append(...nodes: Node[]) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: Node[]) {
    this.children = nodes;
  }
  contains(child: Node) {
    return this.children.includes(child);
  }
}
function host() {
  const root = new Node("div");
  const document = {
    documentElement: { lang: "en" },
    getElementById: () => root,
    createElement: (tag: string) => new Node(tag),
    createElementNS: (_: string, tag: string) => new Node(tag),
  };
  const render = new Function(
    "document",
    "ResizeObserver",
    chartScript() + "\nreturn renderChart;",
  )(
    document,
    class {
      observe() {}
    },
  ) as (input: ChartHistory) => void;
  return { root, render };
}
test("a stepped numeric trace breaks at unavailable, tracks keyboard selection and resumes live", () => {
  const { root, render } = host();
  const items = [
    { timestamp: 0, state: "10" },
    { timestamp: 250, state: "unavailable" },
    { timestamp: 500, state: "20" },
    { timestamp: 750, state: "12" },
  ];
  render({ ...period, items, unit: "lx" });
  const svg = root.children[1];
  const path = svg.children
    .find((n) => n.props.get("class") === "trace")
    ?.props.get("d");
  assert.match(
    path!,
    /^M[\d.]+ [\d.]+H[\d.]+M[\d.]+ [\d.]+H[\d.]+V[\d.]+H620$/,
  );
  assert.match(svg.props.get("aria-valuetext")!, /^12 lx/);
  const key = (key: string) => svg.onkeydown!({ key, preventDefault() {} });
  key("ArrowLeft");
  assert.match(svg.props.get("aria-valuetext")!, /^20 lx/);
  items.push({ timestamp: 900, state: "3" });
  render({ ...period, items, unit: "lx" });
  assert.match(svg.props.get("aria-valuetext")!, /^20 lx/);
  key("End");
  assert.match(svg.props.get("aria-valuetext")!, /^3 lx/);
});
test("state bands use actual durations and single or empty series remain readable", () => {
  const { root, render } = host();
  render({ ...period, items: [] });
  assert.match(root.textContent, /No recorded/);
  render({ ...period, items: [{ timestamp: 0, state: "11" }] });
  const svg = root.children[1];
  assert.equal(svg.props.get("aria-valuenow"), "0");
  render({
    ...period,
    items: [
      { timestamp: 0, state: "on" },
      { timestamp: 250, state: "off" },
    ],
  });
  assert.deepEqual(
    svg.children
      .filter((n) => n.tag === "rect")
      .map((n) => n.props.get("width")),
    ["155", "465"],
  );
  assert.ok(svg.children.every((n) => ![...n.props.values()].includes("NaN")));
});

test("narrowing history keeps keyboard and accessible selection on a visible reading", () => {
  const { root, render } = host();
  const items = [
    { timestamp: 0, state: "10" },
    { timestamp: 500, state: "20" },
    { timestamp: 750, state: "30" },
  ];
  render({ ...period, items });
  const svg = root.children[1];
  const key = (key: string) => svg.onkeydown!({ key, preventDefault() {} });
  key("Home");
  render({ ...period, start: 400, items: items.slice(1) });
  assert.equal(svg.props.get("aria-valuenow"), "0");
  assert.match(svg.props.get("aria-valuetext")!, /^20 /);
  key("ArrowRight");
  assert.match(svg.props.get("aria-valuetext")!, /^30 /);
});

test("a meter that counts far still gets a different number on every line", () => {
  const axis = (...states: string[]) => {
    const { root, render } = host();
    const items = states.map((state, i) => ({ state, timestamp: i * 100 }));
    render({ ...period, items, unit: "kWh" });
    return root.children[1].children
      .filter((n) => n.tag === "text")
      .map((n) => n.textContent)
      .filter((label) => !label.includes(":")); // The times below the chart.
  };
  assert.deepEqual(axis("12345.6", "12346.6"), [
    "12,345.6",
    "12,346.1",
    "12,346.6",
  ]);
  assert.deepEqual(axis("1234567", "1234587"), [
    "1,234,567",
    "1,234,577",
    "1,234,587",
  ]);
  assert.deepEqual(axis("0", "0.0004"), ["0", "0.0002", "0.0004"]);

  // A flat line has no span to follow.
  assert.deepEqual(axis("12345.67"), ["12,345.67"]);
  assert.deepEqual(axis("21.299999237"), ["21.3"]);
  assert.deepEqual(axis("0.00042"), ["0.00042"]);
});
