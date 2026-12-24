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

function openGallery(t, expanded = false) {
  const window = new Window();
  t.after(() => window.close());
  const { document } = window;
  const root = document.createElement("main");
  root.id = "app";
  if (expanded) {
    root.className = "expanded";
    root.innerHTML = '<img id="ghost">';
  }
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
    countLabel: "1 icoon",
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
  assert.equal(find("[role=status]").textContent, "1 icoon");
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
    countLabel: "2 icons",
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

test("one arrow crosses a page boundary unless focus has left the icons", (t) => {
  const { find, messages, send, window } = openGallery(t);
  const { request } = messages.at(-1);
  function result(offset, id) {
    send({
      type: "results",
      generation: 1,
      request,
      offset,
      total: 4,
      countLabel: "4 icons",
      items: [{ id, keywords: [] }],
    });
  }
  function press(key) {
    window.document.activeElement.dispatchEvent(
      new window.KeyboardEvent("keydown", { key, bubbles: true }),
    );
  }
  result(0, "mdi:lamp");
  const search = find("input");
  search.focus();
  press("ArrowDown");
  press("ArrowRight");
  assert.equal(messages.at(-1).offset, 1);
  result(1, "mdi:desk");
  const desk = find('[aria-label="mdi:desk"]');
  assert.ok(window.document.activeElement === desk);
  assert.equal(desk.getAttribute("aria-selected"), "true");
  assert.equal(desk.tabIndex, 0);
  assert.equal(find("footer code").textContent, "mdi:desk");

  press("ArrowRight");
  assert.equal(messages.at(-1).offset, 2);
  press("Escape");
  assert.ok(window.document.activeElement === search);
  // Tabbing back to the selected option must not resume the old arrow key.
  desk.focus();
  result(2, "mdi:chair");
  assert.ok(window.document.activeElement === desk);
  assert.equal(desk.getAttribute("aria-selected"), "true");

  press("ArrowRight");
  press("ArrowRight");
  assert.equal(messages.at(-1).offset, 3);
  press("Escape");
  result(3, "mdi:table");
  assert.ok(window.document.activeElement === search);
  assert.equal(find("footer code").textContent, "mdi:chair");
});

test("the full-size gallery starts with sidebar filters and labels each icon", (t) => {
  const { find, send, messages, reset } = openGallery(t, true);
  send({
    type: "reset",
    generation: 2,
    home: "one",
    sets: ["mdi"],
    filters: { query: "lamp", set: "mdi" },
  });
  const request = messages.at(-1);
  assert.equal(request.set, "mdi");
  assert.equal(request.query, "lamp");
  assert.equal(find("h1").textContent, "Icons");
  send({
    type: "results",
    generation: 2,
    request: request.request,
    offset: 0,
    total: 1,
    countLabel: "1 icoon",
    items: [
      { id: "mdi:lamp", keywords: [], image: "data:image/svg+xml;base64,QQ==" },
    ],
  });
  assert.equal(find("[role=option] span").textContent, "lamp");
  reset(3, "other");
  assert.equal(find("input").value, "");
  assert.equal(find("select").value, "");
});

test("only a search that found nothing brings the ghost, and only in the tab", (t) => {
  const { find, messages, send, window } = openGallery(t, true);
  const found = (items) =>
    send({
      type: "results",
      generation: 1,
      request: messages.at(-1).request,
      offset: 0,
      total: items.length,
      countLabel: "1 icon",
      items,
    });
  const ghost = find("#ghost");
  assert.equal(ghost.hidden, true, "not while Spook searches");
  found([]);
  assert.equal(ghost.hidden, false);

  find("input").value = "lamp";
  find("input").dispatchEvent(new window.Event("input"));
  assert.equal(ghost.hidden, true);
  found([{ id: "mdi:lamp", keywords: [] }]);
  assert.equal(ghost.hidden, true);

  const sidebar = openGallery(t);
  assert.equal(sidebar.find("#ghost"), null);
});
