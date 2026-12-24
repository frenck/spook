const messages = JSON.parse(
  decodeURIComponent(document.getElementById("app").dataset.messages || "{}"),
);
function label(key) {
  return messages[key] ?? key;
}
const vscode = acquireVsCodeApi();

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

const expanded = document.getElementById("app").classList.contains("expanded");
const filters = element("header");
const query = element("input");
query.type = "search";
query.maxLength = 200;
query.placeholder = label("Search icons");
query.setAttribute("aria-label", query.placeholder);
const sets = element("select");
sets.setAttribute("aria-label", label("Icon set"));
const status = element("div", label("Loading icons…"));
status.setAttribute("role", "status");
if (expanded) filters.append(element("h1", label("Icons")));
filters.append(query, sets, status);

const viewport = element("section");
const grid = element("div");
grid.id = "icon-results";
query.setAttribute("aria-controls", grid.id);
grid.setAttribute("role", "listbox");
grid.setAttribute("aria-label", label("Icons"));
const more = element("button", label("Load more icons"));
more.hidden = true;
viewport.append(grid, more);

// Beside the line that says nothing was found. Only the tab has room for him.
const ghost = document.getElementById("ghost");
if (ghost) {
  ghost.hidden = true;
  viewport.append(ghost);
}

const detail = element("footer");
detail.hidden = true;
const preview = element("div");
const name = element("code");
const actions = element("div");
const insert = element("button", label("Insert"));
insert.className = "primary";
const copy = element("button", label("Copy ID"));
actions.append(insert, copy);
detail.append(preview, name, actions);
document.getElementById("app").append(filters, viewport, detail);

let generation = -1;
let home;
let request = 0;
let loading = false;
let selected;
let pendingIndex;
let items = [];
const observer =
  typeof IntersectionObserver === "function"
    ? new IntersectionObserver(
        ([entry]) => {
          if (entry.isIntersecting) loadMore();
        },
        { root: viewport, rootMargin: "100px" },
      )
    : undefined;

function clearResults() {
  loading = false;
  observer?.disconnect();
  more.hidden = detail.hidden = true;
  if (ghost) ghost.hidden = true;
  grid.replaceChildren();
  selected = undefined;
  pendingIndex = undefined;
  items = [];
  viewport.scrollTop = 0;
}

function search() {
  if (!home) return;
  clearResults();
  const state = { home, query: query.value, set: sets.value };
  vscode.setState(state);
  status.textContent = label("Searching…");
  loading = true;
  vscode.postMessage({
    type: "search",
    generation,
    query: state.query,
    set: state.set,
    request: ++request,
  });
}

function loadMore() {
  if (loading || more.hidden) return;
  loading = true;
  more.textContent = label("Loading…");
  observer?.disconnect();
  vscode.postMessage({
    type: "more",
    generation,
    request,
    offset: items.length,
  });
}

function drawing(item) {
  if (!item.image?.startsWith("data:image/svg+xml;base64,")) {
    return element("span", item.id.split(":")[1]);
  }
  const image = element("img");
  image.alt = "";
  image.src = item.image;
  return image;
}

function select(index, focus = false) {
  pendingIndex = undefined;
  const previous = grid.children[selected];
  if (previous) {
    previous.tabIndex = -1;
    previous.setAttribute("aria-selected", "false");
  }
  selected = index;
  const option = grid.children[index];
  option.tabIndex = 0;
  option.setAttribute("aria-selected", "true");
  const item = items[index];
  preview.replaceChildren(drawing(item));
  name.textContent = name.title = item.id;
  insert.setAttribute("aria-label", label("Insert") + " " + item.id);
  copy.setAttribute("aria-label", label("Copy ID") + " " + item.id);
  detail.hidden = false;
  if (focus) {
    option.focus({ preventScroll: true });
    option.scrollIntoView({ block: "nearest" });
  }
}

function results(page) {
  if (
    !home ||
    !loading ||
    page.generation !== generation ||
    page.request !== request ||
    page.offset !== items.length
  )
    return;
  loading = false;
  for (const item of page.items) {
    const index = items.length;
    items.push(item);
    const option = element("div");
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    option.setAttribute("aria-label", item.id);
    option.setAttribute("aria-posinset", index + 1);
    option.setAttribute("aria-setsize", page.total);
    option.title = [item.id, ...item.keywords].join(" · ");
    option.tabIndex = -1;
    const graphic = drawing(item);
    option.append(graphic);
    if (expanded && graphic.tagName === "IMG")
      option.append(element("span", item.id.split(":")[1]));
    option.onclick = () => select(index, true);
    grid.append(option);
  }
  status.textContent = page.total
    ? page.countLabel
    : label("No icons found. Try another name or set.");
  if (ghost) ghost.hidden = page.total > 0;
  if (page.items.length) {
    if (selected === undefined || document.activeElement === more)
      select(page.offset, page.offset > 0);
    else if (
      pendingIndex !== undefined &&
      document.activeElement === grid.children[selected]
    )
      select(Math.min(pendingIndex, items.length - 1), true);
  }
  pendingIndex = undefined;
  more.textContent = label("Load more icons");
  more.hidden = items.length >= page.total || !page.items.length;
  if (!more.hidden) observer?.observe(more);
}

function reset(data) {
  if (data.generation < generation) return;
  const initialQuery = generation === -1 ? query.value : "";
  generation = data.generation;
  home = data.message ? undefined : data.home;

  query.disabled = sets.disabled = !home;
  sets.replaceChildren();
  for (const set of ["", ...data.sets]) {
    const option = element("option", set || label("All sets"));
    option.value = set;
    sets.append(option);
  }
  const saved = data.filters ? { ...data.filters, home } : vscode.getState();
  const restore = saved && saved.home === data.home && !initialQuery;
  query.value = restore ? saved.query : initialQuery;
  if (restore && data.sets.includes(saved.set)) sets.value = saved.set;
  if (home) search();
  else {
    clearResults();
    status.textContent =
      data.message || label("Connect to Home Assistant to browse icons.");
  }
}

function clear() {
  query.value = sets.value = "";
  search();
  query.focus();
}

query.oninput = sets.onchange = search;
query.onkeydown = (event) => {
  if (event.key === "ArrowDown" && items.length) {
    event.preventDefault();
    select(selected, true);
  }
};
more.onclick = loadMore;
grid.addEventListener("focusout", () => {
  pendingIndex = undefined;
});
grid.onkeydown = (event) => {
  if (!items.length) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  const destinations = {
    ArrowDown: selected + columns,
    ArrowUp: selected - columns,
    ArrowRight: selected + 1,
    ArrowLeft: selected - 1,
    Home: 0,
    End: items.length - 1,
  };
  if (Object.hasOwn(destinations, event.key)) {
    event.preventDefault();
    const index = destinations[event.key];
    // Keep focus on the current icon until the requested option exists.
    if (index >= items.length && !more.hidden) {
      pendingIndex = index;
      loadMore();
      return;
    }
    select(Math.min(items.length - 1, Math.max(0, index)), true);
  } else if (event.key === "Enter") insert.focus();
  else if (event.key === "Escape") query.focus();
};
actions.onkeydown = (event) => {
  if (event.key === "Escape" && items[selected]) select(selected, true);
};
function act(type) {
  if (home && items[selected])
    vscode.postMessage({ type, generation, id: items[selected].id });
}
insert.onclick = () => act("insert");
copy.onclick = () => act("copy");
window.addEventListener("message", ({ data }) => {
  switch (data.type) {
    case "reset":
      reset(data);
      break;
    case "results":
      results(data);
      break;
    case "focus":
      query.focus();
      query.select();
      break;
    case "clear":
      clear();
      break;
  }
});
vscode.postMessage({ type: "ready" });
