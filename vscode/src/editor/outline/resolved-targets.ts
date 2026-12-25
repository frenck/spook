import { isMap, type YAMLMap } from "yaml";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { actionName, actionSteps } from "../automations/automation-rows.ts";
import type { CompletionSource } from "../completion/source.ts";
import {
  type Explanation,
  explanation,
  parseTargetDocument,
  readTarget,
  targetChange,
} from "../explore/targets/target-explanation.ts";
import {
  stepEvidence,
  stepFilter,
  usable,
} from "../targets/reach/step-filter.ts";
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
  parsed?: Parameters<typeof parseTargetDocument>[1],
): Promise<Node | undefined> {
  const stale = () => cancelled() || !source.current();
  if (
    stale() ||
    source.documentEntities ||
    (source.kind !== "automation" && source.kind !== "script") ||
    !source.text.includes("target")
  )
    return;
  const root = parseTargetDocument(source.text, parsed);
  if (
    !root ||
    root.has("blueprint") ||
    root.has("sequence") !== (source.kind === "script")
  )
    return;

  let partial = false;
  const children: Node[] = [];
  const steps = [];
  const requests = new Map<string, Record<string, unknown>>();
  const { data } = source;
  for (const step of actionSteps(root)) {
    const name = actionName(step);
    const block = step.get("target", true);
    if (!name || !isMap(block) || !block.range || ambiguous(step)) continue;
    const target = selector(block);
    if (!target) continue;
    if (steps.length === maxSteps) {
      partial = true;
      break;
    }
    const filter =
      data &&
      (await stepFilter(data, { scope: "action", name }).catch(
        () => undefined,
      ));
    if (stale()) return;
    // Two steps with the same target can still see another part of it.
    const everything = filter?.secondary === true;
    const key =
      everything + JSON.stringify(target, [...targetFields, "exclude"]);
    requests.set(key, {
      target,
      ...(everything && { primary_entities_only: false }),
    });
    const place = {
      start: source.start + block.range[0],
      end: source.start + block.range[1],
    };
    steps.push({ name, key, target, place, filter });
  }
  // Without evidence everything a target reaches counts.
  const evidence =
    data &&
    (await stepEvidence(
      data,
      steps.some(({ filter }) => filter?.needsStates),
    ).catch(() => undefined));

  // Probe support once before overlapping up to four distinct lookups.
  const entries = [...requests];
  const answers = new Map<string, Explanation>();
  while (entries.length) {
    if (stale()) return;
    const batch = entries.splice(0, answers.size ? 4 : 1);
    const results = await Promise.allSettled(
      batch.map(async ([key, request]) => {
        if (stale()) return;
        const raw = await remote.client.request("explain_target", request);
        if (!stale()) answers.set(key, explanation(raw));
      }),
    );
    if (stale()) return;
    if (results.some((result) => result.status === "rejected")) {
      partial = true;
      break;
    }
  }

  // Without what the step can use, this is everything its target reaches.
  let everything = false;
  for (const { name, key, target, place, filter } of steps) {
    const answer = answers.get(key);
    if (!answer) continue;
    const known = filter?.needsStates ? evidence?.states : evidence;
    everything ||= !filter || !known;
    const takes = usable(known && filter, evidence);
    const ids = targetChange(undefined, answer, takes).added;
    const id = "resolved-targets/" + children.length;
    const count =
      ids.length > maxEntities
        ? t("{0} of {1}", maxEntities, ids.length)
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
    label: t("Resolved targets"),
    description: everything
      ? partial
        ? t("Partial · Before action-specific filtering")
        : t("Before action-specific filtering")
      : partial
        ? t("Partial results")
        : undefined,
    icon: "target",
    children,
  };
}
