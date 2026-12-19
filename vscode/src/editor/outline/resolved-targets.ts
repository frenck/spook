import { isMap, type YAMLMap } from "yaml";
import type { Remote } from "../../connection/session.ts";
import { actionName, actionSteps } from "../completion/action-position.ts";
import type { CompletionSource } from "../completion/source.ts";
import {
  explanation,
  parseTargetDocument,
  readTarget,
  targetChange,
} from "../explore/targets/target-explanation.ts";
import { targetFields } from "../targets/target-position.ts";
import type { Node } from "./nodes.ts";

const maxSteps = 8;
const maxEntities = 32;
const maxSelectorIds = 32;

function ambiguous(row: YAMLMap) {
  if (
    row.has("action") === row.has("service") ||
    row.has("service_template") ||
    targetFields.some((key) => row.has(key))
  )
    return true;
  for (const key of ["data", "data_template"]) {
    if (!row.has(key)) continue;
    const data = row.get(key, true);
    if (!isMap(data) || targetFields.some((field) => data.has(field)))
      return true;
  }
  return false;
}

// Only the reconstructed selector is sent. Equivalent lists and mappings share
// one explanation, even when two steps perform different actions.
function selector(block: YAMLMap) {
  const target = readTarget(block);
  if (
    !target ||
    !targetFields.some((key) => key !== "entity_id" && target[key])
  )
    return;
  let count = 0;
  for (const selection of [target, target.exclude]) {
    for (const field of targetFields) {
      const ids = selection?.[field];
      if (!ids) continue;
      count += ids.length;
      if (count > maxSelectorIds || ids.some((id) => id.length > 255)) return;
      ids.sort();
    }
  }
  return target;
}

export async function resolvedTargets(
  remote: Remote,
  source: CompletionSource,
  cancelled: () => boolean,
): Promise<Node | undefined> {
  const stale = () => cancelled() || !source.current();
  if (
    stale() ||
    source.documentEntities ||
    (source.kind !== "automation" && source.kind !== "script") ||
    !source.text.includes("target")
  )
    return;
  const root = parseTargetDocument(source.text);
  if (
    !root ||
    root.has("blueprint") ||
    root.has("sequence") !== (source.kind === "script")
  )
    return;

  let partial = false;
  const children: Node[] = [];
  const cache = new Map<string, string[]>();
  for (const step of actionSteps(root)) {
    const name = actionName(step);
    const block = step.get("target", true);
    if (!name || !isMap(block) || !block.range || ambiguous(step)) continue;
    const target = selector(block);
    if (!target) continue;
    if (children.length === maxSteps) {
      partial = true;
      break;
    }
    const key = JSON.stringify(target, [...targetFields, "exclude"]);
    let ids = cache.get(key);
    if (!ids) {
      if (stale()) return;
      try {
        const raw = await remote.client.request("explain_target", { target });
        if (stale()) return;
        ids = targetChange(undefined, explanation(raw)).added;
        cache.set(key, ids);
      } catch {
        // Older homes may not support target explanations.
        partial = true;
        break;
      }
    }
    const id = "resolved-targets/" + children.length;
    const place = {
      start: source.start + block.range[0],
      end: source.start + block.range[1],
    };
    const count =
      ids.length > maxEntities
        ? `${maxEntities} of ${ids.length}`
        : String(ids.length);
    const selectors = targetFields.flatMap((field) => target[field] ?? []);
    const summary =
      selectors[0].slice(0, 40) +
      (selectors.length > 1 || selectors[0].length > 40 ? "…" : "");
    children.push({
      id,
      label: name,
      icon: "symbol-function",
      target: place,
      description: `${count} · ${summary}`,
      children: ids.slice(0, maxEntities).map((entity) => ({
        id: id + "/" + entity,
        label: entity,
        icon: "symbol-property",
        entity: { id: entity, uses: 1 },
        target: place,
        children: [],
      })),
    });
  }
  if (!children.length || stale()) return;
  return {
    id: "resolved-targets",
    label: "Resolved targets",
    description: partial
      ? "Partial · Before action-specific filtering"
      : "Before action-specific filtering",
    icon: "target",
    children,
  };
}
