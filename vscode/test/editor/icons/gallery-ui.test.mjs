import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

// This test runs in the frontend job, where the DOM test environment is installed.
const { Window } = createRequire(
  new URL("../../../../frontend/package.json", import.meta.url),
)("happy-dom");
const script = readFileSync(
  new URL("../../../media/icons.js", import.meta.url),
  "utf8",
);

function openGallery(t) {
  const window = new Window();
  t.after(() => window.close());
  const { document } = window;
  const root = document.createElement("main");
  root.id = "app";
  document.body.append(root);
  let state;
  const messages = [];
  const api = {
    getState: () => state,
    setState: (value) => (state = value),
    postMessage: (message) => messages.push(message),
  };
  new Function(
    "document",
    "window",
    "acquireVsCodeApi",
    "getComputedStyle",
    script,
  )(document, window, () => api, window.getComputedStyle.bind(window));
  function send(data) {
    window.dispatchEvent(new window.MessageEvent("message", { data }));
  }
  assert.deepEqual(messages.pop(), { type: "ready" });
  const reset = (generation, home) =>
    send({ type: "reset", generation, home, sets: ["mdi", "spook"] });
  reset(1, "one");
  const find = (selector) => root.querySelector(selector);
  return { find, reset, messages, send, window };
}

test("search, filter and copy the selected icon in the sidebar without opening a picker", (t) => {
  const { find, reset, messages, send, window } = openGallery(t);
  const search = find("input");
  const set = find("select");
  search.value = "lamp";
  search.dispatchEvent(new window.Event("input"));
  const old = messages.at(-1);
  set.value = "mdi";
  set.dispatchEvent(new window.Event("change"));
  const { query, request } = messages.at(-1);
  assert.equal(query, "lamp");
  assert.equal(messages.at(-1).set, "mdi");
  const result = {
    type: "results",
    generation: 1,
    request,
    offset: 0,
    total: 1,
    items: [
      {
        id: "mdi:lamp",
        keywords: ["light"],
        image: "data:image/svg+xml;base64,QQ==",
      },
    ],
  };
  send({ ...result, request: old.request });
  assert.equal(find("[role=option]"), null);
  send(result);
  assert.equal(find("footer code").textContent, "mdi:lamp");
  assert.ok(find("footer img"));
  find("footer button:last-child").click();
  assert.deepEqual(messages.pop(), {
    type: "copy",
    generation: 1,
    id: "mdi:lamp",
  });
  find("footer button").click();
  assert.deepEqual(messages.pop(), {
    type: "insert",
    generation: 1,
    id: "mdi:lamp",
  });
  reset(2, "one");
  assert.equal(search.value, "lamp");
  reset(3, "other");
  assert.equal(search.value, "");
  assert.equal(set.value, "");
  send(result);
  assert.equal(find("[role=option]"), null);
  assert.ok(find("footer").hidden);
});

test("browse further results directly in the grid and navigate using the keyboard", (t) => {
  const { find, messages, send, window } = openGallery(t);
  const { request } = messages.at(-1);
  const result = {
    type: "results",
    generation: 1,
    request,
    offset: 0,
    total: 2,
    items: [{ id: "custom:desk", keywords: ["<script>"] }],
  };
  send(result);
  find("section button").click();
  assert.deepEqual(messages.pop(), {
    type: "more",
    generation: 1,
    request,
    offset: 1,
  });
  send({
    ...result,
    offset: 1,
    items: [{ id: "custom:desk-light", keywords: [] }],
  });
  assert.equal(find("script"), null);
  assert.equal(find("section button").hidden, true);
  find("[role=listbox]").dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "ArrowRight" }),
  );
  assert.equal(find("footer code").textContent, "custom:desk-light");
});
