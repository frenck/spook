import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { graphHtml } from "../../../../../src/editor/explore/xray/graph/layout.ts";
import type {
  GraphModel,
  GraphRow,
  GraphSide,
} from "../../../../../src/editor/explore/xray/graph/model.ts";
import { pageScript } from "../../../page-script.ts";

const lamp: GraphRow = {
  key: "a1",
  name: "Hall light",
  id: "light.hall",
  kind: "entity",
  missing: false,
  evidence: "Action",
};
const side: GraphSide = {
  groups: [],
  notes: [],
  coverage: "read",
  retry: false,
};
const model: GraphModel = {
  title: "Welcome",
  subtitle: "automation.welcome",
  back: false,
  inspect: true,
  panel: false,
  uses: { ...side, groups: [{ label: "Uses", rows: [lamp] }] },
  usedBy: side,
};

function columns(html: string) {
  const [uses, rest] = html.split("<header>");
  const [middle, usedBy] = rest.split("</header>");
  return { uses, middle, usedBy };
}

test("relationships expose evidence and only the available actions", () => {
  const html = graphHtml(
    {
      ...model,
      back: true,
      uses: {
        ...side,
        groups: [
          {
            label: "Uses",
            rows: [
              { ...lamp, source: true },
              {
                ...lamp,
                name: "Gone",
                id: "light.gone",
                key: "b2",
                missing: true,
              },
            ],
          },
        ],
      },
    },
    "abc",
  );
  for (const action of ["back", "refresh", "inspect"])
    assert.ok(html.includes(`data-action="${action}"`));
  assert.match(html, /type="search"/);
  assert.match(html, /Uses<\/span> <small>2/);
  assert.match(html, /data-action="open" data-key="a1"/);
  assert.match(html, /data-action="source" data-key="a1"/);
  assert.match(html, /Hall light.*light\.hall.*Action/s);
  assert.match(html, /disabled>.*Missing.*light\.gone/s);
  assert.doesNotMatch(html, /data-key="b2"/);
});

test("read from left to right: what it uses, itself, what uses it", () => {
  const html = graphHtml(
    {
      ...model,
      panel: true,
      uses: {
        ...side,
        groups: [
          { label: "Uses", rows: [lamp] },
          { label: "Calls", rows: [{ ...lamp, id: "script.dawn" }] },
        ],
      },
      usedBy: {
        ...side,
        groups: [{ label: "Used by", rows: [{ ...lamp, id: "scene.dusk" }] }],
      },
    },
    "abc",
  );
  const { uses, middle, usedBy } = columns(html);
  assert.match(uses, /<h2><span id="uses">Uses<\/span> <small>2/);
  assert.match(uses, /<h3><span id="uses-1">Calls<\/span> <small>1/);
  assert.match(
    uses,
    /<ul role="list" aria-labelledby="uses-1">.*script\.dawn/s,
  );
  assert.match(middle, /<h1.*Welcome.*data-action="panel"/s);
  assert.match(usedBy, /<h2><span id="usedBy">Used by<\/span> <small>1/);
  assert.match(
    usedBy,
    /<ul role="list" aria-labelledby="usedBy">.*scene\.dusk/s,
  );
  assert.doesNotMatch(usedBy, /<h3>/, "the column already has that name");
});

test("a side says it when it could not be read, the other side is not touched", () => {
  const html = graphHtml(
    {
      ...model,
      inspect: false,
      uses: {
        ...side,
        notes: ["Spook could not read what this uses."],
        coverage: "failed",
        retry: true,
      },
    },
    "abc",
  );
  const { uses, usedBy } = columns(html);
  assert.match(uses, /could not read what this uses\./);
  assert.match(uses, /data-action="refresh">Try Again/);
  assert.doesNotMatch(uses, /No relationships found|<small>/);
  assert.match(usedBy, /Used by<\/span> <small>0.*No relationships found\./s);
  assert.doesNotMatch(usedBy, /Try Again|class="notes"/);
  assert.doesNotMatch(html, /data-action="(?:back|inspect|panel)"|<input/);
});

test("treat Home Assistant text as data and allow only nonced styles and script", () => {
  const payload = `'"><script>bad()</script>&`;
  const html = graphHtml(
    {
      ...model,
      title: payload,
      subtitle: payload,
      view: { query: payload, scroll: 0, key: payload },
      uses: {
        ...side,
        notes: [payload],
        groups: [
          {
            label: payload,
            rows: [
              {
                ...lamp,
                key: payload,
                name: payload,
                evidence: payload,
                source: true,
              },
              { ...lamp, id: payload },
            ],
          },
        ],
      },
    },
    "abc",
  );
  assert.doesNotMatch(html, /<script>|unsafe-inline|unsafe-eval/);
  assert.match(
    html,
    /data-key="&#39;&quot;&gt;&lt;script&gt;bad\(\)&lt;\/script&gt;&amp;"/,
  );
  assert.match(html, /default-src 'none'/);
  for (const tag of ["style", "script"]) {
    assert.ok(html.includes(`${tag}-src 'nonce-abc'`));
    assert.ok(html.includes(`<${tag} nonce="abc">`));
  }
});

test("a side is only empty after a complete answer", () => {
  const empty = (coverage: GraphSide["coverage"]) =>
    columns(graphHtml({ ...model, uses: { ...side, coverage } }, "abc")).uses;
  assert.match(empty("read"), /No relationships found\./);
  for (const coverage of ["partial", "limited"] as const) {
    assert.doesNotMatch(empty(coverage), /No relationships found|<small>/);
    assert.match(empty(coverage), /Nothing found in what Spook could read\./);
  }
  assert.match(empty("limited"), /only knows the full list for automations/);
  assert.doesNotMatch(empty("partial"), /only knows the full list/);
});

type Listener = (event?: unknown) => void;
type State = Record<string, unknown> | undefined;

// Runs the script of a page that has no rows to filter.
function run(
  state: State,
  subject: string,
  { focused = true, view }: { focused?: boolean; view?: object } = {},
) {
  const listeners = new Map<string, Listener>();
  const focus: string[] = [];
  const scrolls: number[] = [];
  const posted: Record<string, unknown>[] = [];
  const listen = (name: string, handler: Listener) =>
    listeners.set(name, handler);
  const page = { state };
  const empty = { ...model, uses: side };
  runInNewContext(pageScript(graphHtml(empty, "abc")), {
    acquireVsCodeApi: () => ({
      postMessage: (message: Record<string, unknown>) => posted.push(message),
      getState: () => page.state,
      setState: (next: State) => (page.state = next),
    }),
    document: {
      body: { dataset: { subject, view: view && JSON.stringify(view) } },
      hasFocus: () => focused,
      querySelector: (selector: string) =>
        selector === "input"
          ? null
          : {
              focus: () => focus.push(selector),
              getClientRects: () => [],
            },
      addEventListener: listen,
    },
    window: {
      scrollY: 12,
      scrollTo: (_: number, top: number) => scrolls.push(top),
      addEventListener: listen,
    },
  });
  return {
    page,
    focus,
    scrolls,
    posted,
    comeBack: () => listeners.get("focus")?.(),
    press: (action: string, key?: string) =>
      listeners.get("click")!({
        target: {
          closest: () => ({
            dataset: { action, key },
            getAttribute: () => null,
          }),
        },
      }),
  };
}

const refresh = "nav [data-action=refresh]";

test("Refresh keeps the focus, also in the new page that answers it", () => {
  const first = run(undefined, "light.hall");
  assert.deepEqual(first.focus, []);
  first.press("refresh");
  const second = run(first.page.state, "light.hall");
  assert.deepEqual(second.focus, [refresh]);
  assert.deepEqual(second.scrolls, [12]);

  // A page that comes back without a press leaves the focus alone.
  assert.deepEqual(run(second.page.state, "light.hall").focus, []);

  // Somebody typing in the editor by now is not pulled out of it.
  second.press("refresh");
  const away = run(second.page.state, "light.hall", { focused: false });
  assert.deepEqual(away.focus, []);
  away.comeBack();
  assert.deepEqual(away.focus, [refresh]);
});

test("a selected item starts at its name, and Back returns to its row", () => {
  const first = run(undefined, "light.hall");
  first.press("open", "a1");
  assert.deepEqual(
    { ...first.posted.at(-1) },
    { action: "open", key: "a1", query: "", scroll: 12 },
  );

  const next = run(first.page.state, "light.kitchen");
  assert.deepEqual(next.focus, ["h1"]);
  assert.deepEqual(next.scrolls, []);

  next.press("back");
  const back = run(next.page.state, "light.hall", {
    view: { query: "", scroll: 420, key: "b2" },
  });
  assert.deepEqual(back.focus, ['[data-action=open][data-key="b2"]']);
  assert.deepEqual(back.scrolls, [420]);
});
