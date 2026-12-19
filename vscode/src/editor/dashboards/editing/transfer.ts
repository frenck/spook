import { isMap, isScalar, isSeq, Pair, type YAMLMap } from "yaml";
import { cardAt, matchesDashboardYaml, span } from "./cards.ts";

type Source = NonNullable<ReturnType<typeof cardAt>>;
type Patch = { start: number; end: number; value: string };

function remove(
  text: string,
  { list, index, block }: Source,
  eol: string,
): Patch | undefined {
  const { start, end } = block;
  if (list.flow) {
    if (list.items.length === 1) return { start, end, value: "" };
    const next = span(text, list, index + 1);
    if (next && /^\s*,\s*$/.test(text.slice(end, next.start)))
      return { start, end: next.start, value: "" };
    const prev = span(text, list, index - 1);
    if (prev && /^\s*,\s*$/.test(text.slice(prev.end, start)))
      return { start: prev.end, end, value: "" };
    return;
  }
  if (list.items.length === 1) {
    const before = text.slice(0, start);
    const gap = before.match(/:( *(?:#.*)?)\r?\n$/);
    if (gap)
      return {
        start: start - gap[0].length + 1,
        end,
        value: " []" + gap[1].trimEnd(),
      };
    return { start, end, value: block.raw.match(/^ */)![0] + "  []" };
  }
  if (text.startsWith(eol, end))
    return { start, end: end + eol.length, value: "" };
  if (end === text.length && text.slice(start - eol.length, start) === eol)
    return { start: start - eol.length, end, value: "" };
}

function column(text: string, start: number) {
  return start - text.lastIndexOf("\n", start - 1) - 1;
}

function append(text: string, owner: YAMLMap, source: Source, eol: string) {
  const cards = owner.get("cards", true);
  const { block, list } = source;
  const inline = list.flow
    ? block.raw
    : source.card.flow &&
        block.raw.trim() === "- " + text.slice(block.key, source.card.range![1])
      ? text.slice(block.key, source.card.range![1])
      : undefined;
  if (owner.flow || (isSeq(cards) && cards.flow && cards.items.length)) {
    if (!inline) return;
    const container = isSeq(cards) ? cards : owner;
    const end = container.range![1] - 1;
    const prefix = text.slice(container.range![0] + 1, end).trim();
    if (prefix.includes("\n") || prefix.endsWith(",")) return;
    const lead = (prefix ? ", " : "") + (container === owner ? "cards: [" : "");
    return {
      start: end,
      end,
      value: lead + inline + (container === owner ? "]" : ""),
      cursor: lead.length,
    };
  }

  let start: number, end: number, indent: number, prefix: string;
  if (isSeq(cards) && cards.items.length) {
    const last = span(text, cards, cards.items.length - 1);
    if (!last) return;
    start = end = last.end;
    indent = column(text, cards.range![0]);
    prefix = eol;
  } else if (cards) {
    const key = owner.items.find(
      ({ key }) => isScalar(key) && key.value === "cards",
    )?.key;
    if (
      !isScalar(key) ||
      !key.range ||
      !(isSeq(cards) || isScalar(cards)) ||
      !cards.range
    )
      return;
    const [from, to] = cards.range;
    if (isSeq(cards) && !/^\[ *\]$/.test(text.slice(from, to))) return;
    const between = text.slice(key.range[1], from);
    if (isSeq(cards) && between.includes("\n")) {
      const line = text.lastIndexOf("\n", from - 1) + 1;
      if (!/^ *$/.test(text.slice(line, from))) return;
      start = line;
      indent = from - line;
      end = to;
      prefix = "";
    } else {
      if (!/^ *: *$/.test(between)) return;
      start = key.range[1] + between.indexOf(":") + 1;
      end = text.indexOf("\n", to);
      if (end === -1) end = text.length;
      else if (text[end - 1] === "\r") end--;
      prefix = text.slice(isScalar(cards) ? start : to, end) + eol;
      indent = column(text, key.range[0]) + 2;
    }
  } else {
    const [from, to] = owner.range!;
    start = end = from + text.slice(from, to).trimEnd().length;
    indent = column(text, from) + 2;
    prefix = eol + " ".repeat(indent - 2) + "cards:" + eol;
  }
  const pad = " ".repeat(indent);
  const raw = list.flow ? "- " + block.raw : block.raw;
  const strip = raw.match(/^ */)![0].length;
  const value = raw
    .split("\n")
    .map((row) => (row.trim() ? pad + row.slice(strip) : row))
    .join("\n");
  const dash = /^ *- +/m.exec(value);
  if (!dash) return;
  const cursor = prefix.length + dash.index + dash[0].length;
  return { start, end, value: prefix + value, cursor };
}

function title(map: YAMLMap, fallback: string) {
  const value = map.get("title") ?? map.get("path");
  return typeof value === "string" && value.trim()
    ? value.trim().replace(/\s+/gu, " ").slice(0, 100)
    : fallback;
}

export function cardTransfer(
  text: string,
  offset: number,
  existing = cardAt(text, offset),
) {
  if (
    !existing ||
    !isMap(existing.doc.contents) ||
    existing.doc.contents.has("strategy")
  )
    return;
  const views = existing.doc.contents.get("views", true);
  if (!isSeq(views)) return;
  const source = existing;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const targets: { owner: YAMLMap; label: string; detail: string }[] = [];
  let validSource = false;
  let canMove = false;
  function offer(owner: YAMLMap, label: string, detail: string, panel = false) {
    if (owner.has("strategy")) return;
    const cards = owner.get("cards", true);
    if (
      cards &&
      !isSeq(cards) &&
      !(
        isScalar(cards) &&
        cards.type === "PLAIN" &&
        cards.value === null &&
        cards.source === ""
      )
    )
      return;
    if (isSeq(cards)) {
      if (
        !cards.items.every(
          (item) =>
            isMap(item) &&
            typeof item.get("type") === "string" &&
            item.get("type") !== "",
        )
      )
        return;
      if (
        cards.range &&
        source.block.key >= cards.range[0] &&
        source.block.key < cards.range[1]
      ) {
        validSource = true;
        // A panel needs its single card and a nested stack needs children.
        canMove = cards === source.list ? !panel : source.list.items.length > 1;
        return;
      }
      if (panel && cards.items.length) return;
    }
    if (
      (owner.flow || (isSeq(cards) && cards.flow && cards.items.length)) &&
      !source.card.flow
    )
      return;
    targets.push({ owner, label, detail });
  }

  views.items.forEach((view, i) => {
    if (!isMap(view) || view.has("strategy")) return;
    const detail = "View " + (i + 1);
    const name = title(view, detail);
    const layout =
      view.get("type") ??
      (view.get("panel") === true
        ? "panel"
        : view.has("sections") || !view.has("cards")
          ? "sections"
          : "masonry");
    if (layout === "masonry" || layout === "panel" || layout === "sidebar") {
      offer(view, name, detail, layout === "panel");
      return;
    }
    if (layout !== "sections") return;
    function sections(container: YAMLMap, sidebar: string) {
      const rows = container.get("sections", true);
      if (!isSeq(rows) || container.has("strategy")) return;
      rows.items.forEach((section, j) => {
        if (
          !isMap(section) ||
          (section.has("type") && section.get("type") !== "grid")
        )
          return;
        const part = "Section " + (j + 1);
        offer(
          section,
          name + " › " + sidebar + title(section, part),
          detail + " · " + sidebar + part,
        );
      });
    }
    sections(view, "");
    const sidebar = view.get("sidebar", true);
    if (isMap(sidebar)) sections(sidebar, "Sidebar · ");
  });
  if (!validSource || !targets.length) return;
  function change(index: number, copy: boolean) {
    const target = targets[index];
    if (!target || (!copy && !canMove)) return;
    const { owner } = target;
    const insertion = append(text, owner, source, eol);
    if (!insertion) return;
    const patches: Patch[] = [insertion];
    let cursor = insertion.start + insertion.cursor;
    if (!copy) {
      const deletion = remove(text, source, eol);
      if (!deletion) return;
      if (deletion.end <= insertion.start)
        cursor += deletion.value.length - (deletion.end - deletion.start);
      patches.push(deletion);
    }
    let result = text;
    for (const { start, end, value } of patches.sort(
      (a, b) => b.start - a.start,
    ))
      result = result.slice(0, start) + value + result.slice(end);

    // Check exactly the intended list edits, then restore the reusable parse.
    const { list, card, doc } = source;
    const original = list.items;
    const fields = owner.items;
    const cards = owner.get("cards", true);
    const pair = new Pair("cards", [
      ...(isSeq(cards) ? cards.items : []),
      card,
    ]);
    try {
      if (!copy) list.items = original.filter((_, i) => i !== source.index);
      owner.items = owner.has("cards")
        ? fields.map((item) =>
            isScalar(item.key) && item.key.value === "cards" ? pair : item,
          )
        : [...fields, pair];
      if (matchesDashboardYaml(result, doc.toJS({ maxAliasCount: 0 })))
        return { text: result, cursor };
    } finally {
      list.items = original;
      owner.items = fields;
    }
  }
  return {
    canMove,
    destinations: targets.map(({ label, detail }) => ({ label, detail })),
    change,
  };
}
