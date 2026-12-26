import { t } from "../../i18n.ts";
import type { OutlineItem } from "../navigation/outline-item.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import type { Span } from "../yaml/spans.ts";
import type { Content, Input, Use } from "./content.ts";

// What a row shows depends on the home, so the node only says what it is.
// The view adds the state of an entity when it draws the row.
export type Node = {
  id: string;
  label: string;
  description?: string;
  accessibilityLabel?: string;
  icon: string;
  // Where a click goes, in document offsets.
  target?: Span;
  match?: RunMatch;
  entity?: { id: string; uses: number };
  children: Node[];
};

// These run other things, so a document relies on them being there.
const dependencyDomains = new Set(["script", "automation"]);

// Lines are counted by the editor, so the document that was read answers.
type LineOf = (offset: number) => number | undefined;

const icons = {
  group: "symbol-namespace",
  view: "symbol-module",
  section: "symbol-namespace",
  card: "symbol-object",
  badge: "symbol-constant",
  entity: "symbol-property",
  step: "symbol-function",
  trigger: "symbol-event",
  condition: "symbol-boolean",
} satisfies Record<OutlineItem["kind"], string>;

function structureNodes(items: OutlineItem[], prefix = "structure"): Node[] {
  const rows = items.map((item, index) => {
    const id = prefix + "/" + index;
    return {
      id,
      label: item.name,
      description: item.detail,
      icon: icons[item.kind],
      target: { start: item.selectionStart, end: item.selectionEnd },
      children: structureNodes(item.children, id),
    };
  });

  // Identical steps or dashboard parts can share a line in flow YAML.
  // Number only indistinguishable siblings and keep their details visible.
  if (rows.length > 1) {
    const siblings = new Map<string, Node[]>();
    for (const [index, row] of rows.entries()) {
      const { kind } = items[index];
      if (kind === "entity") continue;
      const key = JSON.stringify([kind, row.label, row.description]);
      const matches = siblings.get(key);
      if (matches) matches.push(row);
      else siblings.set(key, [row]);
    }
    for (const matches of siblings.values()) {
      if (matches.length < 2) continue;
      matches.forEach((row, index) => {
        row.description = [
          row.description,
          t("{0} of {1}", index + 1, matches.length),
        ]
          .filter(Boolean)
          .join(" · ");
        row.accessibilityLabel = [row.label, row.description].join(", ");
      });
    }
  }
  return rows;
}

// Where in the structure an offset sits, from the outside in. Dashboard
// entities are structure too, but naming the entity under itself says nothing.
function placeOf(items: readonly OutlineItem[], offset: number): string[] {
  const item = items.find(
    ({ kind, start, end }) =>
      kind !== "entity" && offset >= start && offset <= end,
  );
  return item ? [item.name, ...placeOf(item.children, offset)] : [];
}

// A repeated entity lists every place it is used, so each can be reached.
function occurrenceNodes(
  id: string,
  starts: number[],
  prefix: string,
  structure: readonly OutlineItem[],
  lineOf: LineOf,
): Node[] {
  if (starts.length < 2) return [];
  return starts.map((start, index) => {
    const line = lineOf(start);
    return {
      id: prefix + "/" + id + "/" + index,
      label:
        line === undefined
          ? t("Occurrence {0}", index + 1)
          : t("Line {0}", line),
      description: placeOf(structure, start).join(" › ") || undefined,
      icon: "location",
      target: { start, end: start + id.length },
      children: [],
    };
  });
}

// One row per entity, in the order the document first mentions it.
function entityNodes(
  uses: Use[],
  prefix: string,
  structure: readonly OutlineItem[],
  lineOf: LineOf,
): Node[] {
  const rows = new Map<string, number[]>();
  for (const { id, start } of [...uses].sort((a, b) => a.start - b.start)) {
    const starts = rows.get(id);
    if (starts) starts.push(start);
    else rows.set(id, [start]);
  }
  return Array.from(rows, ([id, starts]) => ({
    id: prefix + "/" + id,
    label: id,
    icon: icons.entity,
    target: { start: starts[0], end: starts[0] + id.length },
    entity: { id, uses: starts.length },
    children: occurrenceNodes(id, starts, prefix, structure, lineOf),
  }));
}

function group(id: string, label: string, children: Node[]): Node {
  return {
    id,
    label,
    description: String(children.length),
    icon: icons.group,
    children,
  };
}

function blueprintNode({
  path,
  start,
  end,
}: NonNullable<Content["blueprint"]>) {
  return {
    id: "blueprint",
    label: path,
    description: t("Blueprint"),
    icon: "file-code",
    target: { start, end },
    children: [],
  } satisfies Node;
}

function inputNode(
  { name, value, start, end, refs }: Input,
  lineOf: LineOf,
): Node {
  return {
    id: "input/" + name,
    label: name,
    description: value,
    icon: "symbol-parameter",
    target: { start, end },
    children: (refs ?? []).map((target, index) => {
      const line = lineOf(target.start);
      return {
        id: "input-use/" + name + "/" + index,
        label:
          line === undefined
            ? t("Occurrence {0}", index + 1)
            : t("Line {0}", line),
        description: "!input " + name,
        icon: "location",
        target,
        children: [],
      };
    }),
  };
}

function unreadable(): Node {
  return {
    id: "entities",
    label: t("Entities"),
    icon: icons.group,
    children: [
      {
        id: "entities/unreadable",
        label: t("Fix the YAML errors to list entities"),
        icon: "warning",
        children: [],
      },
    ],
  };
}

function isDependency({ id }: Use) {
  return dependencyDomains.has(id.split(".")[0]);
}

export function outlineNodes(
  { structure, uses, blueprint, declarations }: Content,
  lineOf: LineOf = () => undefined,
): Node[] {
  const nodes = structureNodes(structure);
  const entities = entityNodes(
    (uses ?? []).filter((use) => !isDependency(use)),
    "entity",
    structure,
    lineOf,
  );
  const dependencies = entityNodes(
    (uses ?? []).filter(isDependency),
    "dependency",
    structure,
    lineOf,
  );
  if (blueprint) dependencies.unshift(blueprintNode(blueprint));

  // An instance has no triggers or actions of its own. Its inputs are what
  // the document is about, so they come first.
  const inputs = blueprint?.inputs ?? declarations;
  if (inputs?.length)
    nodes.unshift(
      group(
        "inputs",
        t("Inputs"),
        inputs.map((input) => inputNode(input, lineOf)),
      ),
    );
  if (!uses) nodes.push(unreadable());
  else if (entities.length)
    nodes.push(group("entities", t("Entities"), entities));
  if (dependencies.length)
    nodes.push(group("dependencies", t("Dependencies"), dependencies));
  return nodes;
}

function* walk(nodes: readonly Node[]): Generator<Node> {
  for (const node of nodes) {
    yield node;
    yield* walk(node.children);
  }
}

// What the view needs to answer a click and to look up states.
export function indexNodes(nodes: readonly Node[]) {
  const places = new Map<string, Span>();
  const entities = new Set<string>();
  for (const node of walk(nodes)) {
    if (node.target) places.set(node.id, node.target);
    if (node.entity) entities.add(node.entity.id);
  }
  return { places, entities: [...entities] };
}
