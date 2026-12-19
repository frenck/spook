const vscode = acquireVsCodeApi();

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

const filters = element("header");
const query = element("input");
query.type = "search";
query.maxLength = 200;
query.placeholder = "Search icons";
query.setAttribute("aria-label", query.placeholder);
const sets = element("select");
sets.setAttribute("aria-label", "Icon set");
const status = element("div", "Loading icons…");
status.setAttribute("role", "status");
filters.append(query, sets, status);

const viewport = element("section");
const grid = element("div");
grid.setAttribute("role", "listbox");
grid.setAttribute("aria-label", "Icons");
const more = element("button", "Load more icons");
more.hidden = true;
viewport.append(grid, more);

const detail = element("footer");
detail.hidden = true;
const preview = element("div");
const name = element("code");
const actions = element("div");
const insert = element("button", "Insert");
const copy = element("button", "Copy ID");
actions.append(insert, copy);
detail.append(preview, name, actions);
document.getElementById("app").append(filters, viewport, detail);

let generation = -1;
let home;
let request = 0;
let loading = false;
let selected;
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
  grid.replaceChildren();
  selected = undefined;
  items = [];
  viewport.scrollTop = 0;
}

function search() {
  if (!home) return;
  clearResults();
  const state = { home, query: query.value, set: sets.value };
  vscode.setState(state);
  status.textContent = "Searching…";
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
  more.textContent = "Loading…";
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
  insert.setAttribute("aria-label", "Insert " + item.id);
  copy.setAttribute("aria-label", "Copy " + item.id);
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
    option.append(drawing(item));
    option.onclick = () => select(index, true);
    grid.append(option);
  }
  status.textContent = page.total
    ? page.total.toLocaleString() + (page.total === 1 ? " icon" : " icons")
    : "No icons found. Try another name or set.";
  if (
    page.items.length &&
    (selected === undefined || document.activeElement === more)
  )
    select(page.offset, page.offset > 0);
  more.textContent = "Load more icons";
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
    const option = element("option", set || "All sets");
    option.value = set;
    sets.append(option);
  }
  const saved = vscode.getState();
  const restore = saved && saved.home === data.home && !initialQuery;
  query.value = restore ? saved.query : initialQuery;
  if (restore && data.sets.includes(saved.set)) sets.value = saved.set;
  if (home) search();
  else {
    clearResults();
    status.textContent =
      data.message || "Connect to Home Assistant to browse icons.";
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
    if (index >= items.length) loadMore();
    select(Math.min(items.length - 1, Math.max(0, index)), true);
  } else if (event.key === "Enter") insert.focus();
  else if (event.key === "Escape") query.focus();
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
