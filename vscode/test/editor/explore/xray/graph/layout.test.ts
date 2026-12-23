import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { pageScript } from "../../../page-script.ts";
import { graphHtml } from "../../../../../src/editor/explore/xray/graph/layout.ts";
import type {
  GraphModel,
  GraphRow,
} from "../../../../../src/editor/explore/xray/graph/model.ts";

const lamp: GraphRow = {
  key: "a1",
  name: "Hall light",
  id: "light.hall",
  kind: "entity",
  missing: false,
  evidence: "Action",
};
const model: GraphModel = {
  title: "Welcome",
  subtitle: "automation.welcome",
  back: false,
  inspect: true,
  notes: [],
  coverage: "read",
  retry: false,
  groups: [{ label: "Uses", rows: [lamp] }],
};

test("relationships expose evidence and only the available actions", () => {
  const html = graphHtml(
    {
      ...model,
      back: true,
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

test("show notes even when no relationships were returned", () => {
  const html = graphHtml(
    {
      ...model,
      inspect: false,
      notes: ["Spook could not read what uses this."],
      coverage: "failed",
      retry: true,
      groups: [{ label: "Used by", rows: [] }],
    },
    "abc",
  );
  assert.match(html, /could not read what uses this\./);
  assert.doesNotMatch(html, /No relationships found/);
  assert.match(html, /data-action="refresh">Try Again/);
  assert.doesNotMatch(html, /data-action="(?:back|inspect)"|<input|<section>/);
});

test("treat Home Assistant text as data and allow only nonced styles and script", () => {
  const payload = `'"><script>bad()</script>&`;
  const html = graphHtml(
    {
      ...model,
      title: payload,
      subtitle: payload,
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

test("an empty graph is only empty after a complete answer", () => {
  const empty = (coverage: GraphModel["coverage"]) =>
    graphHtml({ ...model, coverage, groups: [] }, "abc");
  assert.match(empty("read"), /No relationships found\./);
  assert.doesNotMatch(empty("partial"), /No relationships found/);
  assert.match(empty("partial"), /Nothing found in what Spook could read\./);
});

test("Refresh keeps the focus, also in the new page that answers it", () => {
  type Listener = (event?: unknown) => void;
  let state: unknown;

  // Every answer replaces the page. Only the state goes along.
  function answer(subject: string, focused: boolean) {
    const listeners = new Map<string, Listener>();
    let returned = 0;
    const listen = (name: string, handler: Listener) =>
      listeners.set(name, handler);
    runInNewContext(pageScript(graphHtml({ ...model, groups: [] }, "abc")), {
      acquireVsCodeApi: () => ({
        postMessage() {},
        getState: () => state,
        setState: (next: unknown) => (state = next),
      }),
      document: {
        body: { dataset: { subject } },
        hasFocus: () => focused,
        querySelector: (selector: string) =>
          selector === "input" ? null : { focus: () => returned++ },
        addEventListener: listen,
      },
      window: { scrollY: 0, scrollTo() {}, addEventListener: listen },
    });
    return {
      returned: () => returned,
      comeBack: () => listeners.get("focus")?.(),
      press: (action: string) =>
        listeners.get("click")!({
          target: {
            closest: () => ({ dataset: { action }, getAttribute: () => null }),
          },
        }),
    };
  }

  const first = answer("light.hall", true);
  assert.equal(first.returned(), 0);
  first.press("refresh");
  const second = answer("light.hall", true);
  assert.equal(second.returned(), 1);

  // A page that comes back without a press leaves the focus alone.
  assert.equal(answer("light.hall", true).returned(), 0);

  // Somebody typing in the editor by now is not pulled out of it.
  second.press("refresh");
  const away = answer("light.hall", false);
  assert.equal(away.returned(), 0);
  away.comeBack();
  assert.equal(away.returned(), 1);

  // Another subject starts at the top.
  away.press("open");
  assert.equal(answer("light.kitchen", true).returned(), 0);
});
