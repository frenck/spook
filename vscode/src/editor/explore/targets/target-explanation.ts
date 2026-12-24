import { t } from "../../../i18n.ts";
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  visit,
  type YAMLMap,
} from "yaml";
import { mapping } from "../../../protocol/values.ts";
import { platformRows } from "../../automations/automation-rows.ts";
import { actionName, actionSteps } from "../../completion/action-position.ts";
import { targetFields } from "../../targets/target-position.ts";
import {
  validTargetId,
  type TargetStep,
} from "../../targets/target-references.ts";
import type { TargetKind } from "../../targets/target-registry.ts";

type Field = (typeof targetFields)[number];
type Selection = Partial<Record<Field, string[]>>;
type Target = Selection & { exclude?: Selection };
export type Source = { type: TargetKind; id: string };

type Unresolved = {
  field: Field | "target";
  exclude: boolean;
  start: number;
  end: number;
};

function dynamic(node: unknown) {
  return isScalar(node) &&
    typeof node.value === "string" &&
    /\{[{%#]/.test(node.value)
    ? node.range
    : undefined;
}

export function readTarget(block: YAMLMap): Target | undefined {
  return collect(block, false);
}

// Only the explicit preview tracks unresolved fields. Every other caller
// requires a complete target, including all exclusions.
function collect(
  block: YAMLMap,
  exclude: boolean,
  unresolved?: Unresolved[],
): Target | undefined {
  const target: Target = {};
  let hasTemplate = false;
  for (const { key, value } of block.items) {
    if (!isScalar(key) || typeof key.value !== "string") return;
    if (key.value === "exclude" && !exclude) {
      const range = dynamic(value);
      if (range && unresolved) {
        unresolved.push({
          field: "target",
          exclude: true,
          start: range[0],
          end: range[1],
        });
        continue;
      }
      if (!isMap(value)) return;
      const removed = collect(value, true, unresolved);
      if (!removed) return;
      if (Object.keys(removed).length) target.exclude = removed;
      continue;
    }
    const field = targetFields.find((field) => field === key.value);
    if (!field) return;
    const kind = field.slice(0, -3) as TargetKind;
    const ids = new Set<string>();
    const nodes = isSeq(value) ? value.items : [value];
    if (!nodes.length) return;
    for (const node of nodes) {
      const range = dynamic(node);
      if (range && unresolved) {
        unresolved.push({ field, exclude, start: range[0], end: range[1] });
        hasTemplate = true;
        continue;
      }
      if (
        !isScalar(node) ||
        typeof node.value !== "string" ||
        !validTargetId(kind, node.value) ||
        node.type === "BLOCK_LITERAL" ||
        node.type === "BLOCK_FOLDED"
      )
        return;
      ids.add(node.value);
    }
    if (ids.size) target[field] = [...ids];
  }
  if (hasTemplate || targetFields.some((field) => target[field])) return target;
}

type Step = Pick<TargetStep, "scope" | "name">;
type Owner = { row: YAMLMap; identity: string; step: Step };
type Path = (string | number)[];

function* owners(root: YAMLMap): Generator<Owner> {
  for (const step of actionSteps(root)) {
    const name = actionName(step);
    if (
      name &&
      !(step.has("action") && step.has("service")) &&
      !step.has("service_template")
    )
      yield {
        row: step,
        identity: "action " + name,
        step: { scope: "action", name },
      };
  }
  for (const { row, platform, scope } of platformRows(root))
    if (platform.includes("."))
      yield {
        row,
        identity: scope + " " + platform,
        step: { scope, name: platform },
      };
}

// Parse only what can be read without guessing: no errors, no aliases, anchors,
// tags or merge keys, no blueprint and one unambiguous action section.
export function parseTargetDocument(
  text: string,
  doc = parseDocument(text, {
    stringKeys: true,
    prettyErrors: false,
    logLevel: "error",
  }),
) {
  const root = doc.contents;
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(root) ||
    root.has("use_blueprint") ||
    [root.has("actions"), root.has("action"), root.has("sequence")].filter(
      Boolean,
    ).length > 1
  )
    return;
  let ambiguous = false;
  visit(doc, {
    Node(_, node) {
      if (
        isAlias(node) ||
        node.anchor ||
        node.tag ||
        (isMap(node) && node.has("<<"))
      ) {
        ambiguous = true;
        return visit.BREAK;
      }
    },
  });
  if (!ambiguous) return root;
}

function targetPair(row: YAMLMap) {
  return row.items.find(({ key }) => isScalar(key) && key.value === "target");
}

function selectedOwner(root: YAMLMap, offset: number) {
  for (const owner of owners(root)) {
    const pair = targetPair(owner.row);
    if (
      !pair ||
      !isScalar(pair.key) ||
      !pair.key.range ||
      !(isMap(pair.value) || isScalar(pair.value)) ||
      !pair.value.range
    )
      continue;
    const action =
      owner.row.get("action", true) ??
      owner.row.get("service", true) ??
      owner.row.get("trigger", true) ??
      owner.row.get("platform", true) ??
      owner.row.get("condition", true);
    if (
      (offset >= pair.key.range[0] && offset < pair.value.range[1]) ||
      (isScalar(action) &&
        action.range &&
        offset >= action.range[0] &&
        offset < action.range[1])
    )
      return { owner, target: pair.value };
  }
}

// Reconstruct the request from whitelisted scalar IDs. Never serialize a YAML
// node or silently drop a dynamic exclusion from a larger selection.
export function targetAt(text: string, offset: number) {
  const root = parseTargetDocument(text);
  const selected = root && selectedOwner(root, offset);
  if (selected && isMap(selected.target)) return readTarget(selected.target);
}

export function targetPreview(text: string, offset: number) {
  const root = parseTargetDocument(text);
  const selected = root && selectedOwner(root, offset);
  if (!selected) return;
  const { step } = selected.owner;
  const unresolved: Unresolved[] = [];
  if (!isMap(selected.target)) {
    const range = dynamic(selected.target);
    if (!range) return;
    unresolved.push({
      field: "target",
      exclude: false,
      start: range[0],
      end: range[1],
    });
    return { target: undefined, unresolved, step };
  }
  const target = collect(selected.target, false, unresolved);
  if (!target) return;
  return {
    target: targetFields.some((field) => target[field]) ? target : undefined,
    unresolved,
    step,
  };
}

function locate(
  node: unknown,
  wanted: YAMLMap,
  path: Path = [],
): Path | undefined {
  if (node === wanted) return path;
  if (isMap(node)) {
    for (const { key, value } of node.items) {
      if (!isScalar(key) || typeof key.value !== "string") continue;
      const found = locate(value, wanted, [...path, key.value]);
      if (found) return found;
    }
  }
  if (isSeq(node)) {
    for (const [index, item] of node.items.entries()) {
      const found = locate(item, wanted, [...path, index]);
      if (found) return found;
    }
  }
}

function placements(root: YAMLMap, identity: string) {
  return [...owners(root)]
    .filter((owner) => owner.identity === identity)
    .map(({ row }) => JSON.stringify(locate(root, row)));
}

export type TargetComparison =
  | { before: Target | undefined; after: Target; step: Step }
  | { reason: "current" | "saved" | "moved" };

// Pair the selected step with the saved step at the same place running the same
// action or platform. When any step with that identity was added, removed or
// moved, there is no honest pairing: refuse rather than compare the wrong step.
export function compareTargetsAt(
  saved: string,
  current: string,
  offset: number,
): TargetComparison {
  const root = parseTargetDocument(current);
  const selected = root && selectedOwner(root, offset);
  const after =
    selected && isMap(selected.target) && readTarget(selected.target);
  if (!root || !selected || !after) return { reason: "current" };

  const savedRoot = parseTargetDocument(saved);
  if (!savedRoot) return { reason: "saved" };

  const { identity, row, step } = selected.owner;
  const path = locate(root, row);
  const counterpart = path && savedRoot.getIn(path, true);
  const before = [...owners(savedRoot)].find(
    (owner) => owner.row === counterpart && owner.identity === identity,
  );
  if (
    !before ||
    placements(root, identity).join() !== placements(savedRoot, identity).join()
  )
    return { reason: "moved" };

  const pair = targetPair(before.row);
  if (!pair) return { before: undefined, after, step };
  const target = isMap(pair.value) ? readTarget(pair.value) : undefined;
  return target ? { before: target, after, step } : { reason: "saved" };
}

function source(item: unknown): Source {
  if (
    mapping(item) &&
    typeof item.type === "string" &&
    targetFields.some((field) => field === item.type + "_id") &&
    typeof item.id === "string" &&
    validTargetId(item.type as TargetKind, item.id)
  )
    return { type: item.type as TargetKind, id: item.id };
  throw invalid();
}

function invalid() {
  return new Error(
    t("Home Assistant returned an incomplete target explanation."),
  );
}

function members(item: unknown) {
  if (!mapping(item) || !Array.isArray(item.entities)) throw invalid();
  return item.entities.map((id) => {
    if (typeof id !== "string" || !validTargetId("entity", id)) throw invalid();
    return id;
  });
}

type Reasons = { includes: Source[]; excludes: Source[] };

export function explanation(raw: unknown) {
  if (
    !mapping(raw) ||
    !Array.isArray(raw.includes) ||
    !raw.includes.length ||
    !Array.isArray(raw.excludes)
  )
    throw invalid();
  const entities = new Map<string, Reasons>();
  const empty: Source[] = [];
  const ineffective: Source[] = [];
  for (const item of raw.includes) {
    const from = source(item);
    const ids = members(item);
    if (!ids.length) empty.push(from);
    for (const id of ids) {
      const entry: Reasons = entities.get(id) ?? { includes: [], excludes: [] };
      entry.includes.push(from);
      entities.set(id, entry);
    }
  }
  for (const item of raw.excludes) {
    const by = source(item);
    if (!mapping(item) || !Array.isArray(item.removed)) throw invalid();
    // An exclusion may remove the same entity from several include groups.
    const removed = new Set(item.removed.flatMap(members));
    if (!removed.size) ineffective.push(by);
    for (const id of removed) {
      const entry = entities.get(id);
      if (!entry) throw invalid();
      entry.excludes.push(by);
    }
  }
  return { entities, empty, ineffective };
}

export type Explanation = ReturnType<typeof explanation>;

function effective({ entities }: Explanation, takes: (id: string) => boolean) {
  return new Set(
    [...entities]
      .filter(([id, reasons]) => !reasons.excludes.length && takes(id))
      .map(([id]) => id),
  );
}

// Compare what the target reaches, after exclusions. A saved step without a
// target reached nothing, so everything the draft reaches is new.
export function targetChange(
  before: Explanation | undefined,
  after: Explanation,
  // What the step can use of all that.
  takes = (_id: string) => true,
) {
  const previous = before ? effective(before, takes) : new Set<string>();
  const next = effective(after, takes);
  return {
    added: [...next].filter((id) => !previous.has(id)).sort(),
    removed: [...previous].filter((id) => !next.has(id)).sort(),
    kept: [...next].filter((id) => previous.has(id)).length,
  };
}
