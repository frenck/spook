import { t } from "../../../i18n.ts";
import type { CompletionSource } from "../../completion/source.ts";
import { type HoverCard, targetCard } from "../../hover/hover-card.ts";
import { visibleVariables } from "../../variables/template-scope.ts";
import { runtimeMembers } from "./runtime.ts";
import { attributes, stateMembers } from "./states.ts";
import {
  templateTriggerMembers,
  triggerEntities,
  triggerMembers,
} from "./trigger.ts";

type Member = {
  name: string;
  detail: string;
  description: string;
  card?: HoverCard;
};
const loopFields = {
  index: "Current iteration, starting at 1.",
  index0: "Current iteration, starting at 0.",
  first: "True on the first iteration.",
  last: "True on the final iteration.",
  length: "Total number of iterations.",
  revindex: "Iterations remaining, including this one.",
  revindex0: "Iterations remaining after this one.",
  previtem: "Previous item. Undefined on the first iteration.",
  nextitem: "Next item. Undefined on the last iteration.",
  depth: "Nesting depth of a recursive loop, starting at 1.",
  depth0: "Nesting depth of a recursive loop, starting at 0.",
};

export async function members(
  source: CompletionSource,
  offset: number,
  path: string[],
): Promise<Member[]> {
  const { text, kind, data } = source;
  const [root, domain] = path;
  if (root === "loop")
    return path.length === 1
      ? Object.entries(loopFields).map(([name, description]) => ({
          name,
          detail: t("Jinja loop"),
          description: t(description),
        }))
      : [];
  if (root === "states") {
    if (
      !data ||
      visibleVariables(source, offset).some((v) => v.name === "states")
    )
      return [];
    const entities = await data.entities();
    const choices = stateMembers(path, entities);
    if (path.length !== 2) return choices;
    const registry = await data.targets().catch(() => undefined);
    const byId = new Map(entities.map((e) => [e.id, e]));
    return choices.map((choice) => {
      const id = domain + "." + choice.name;
      const target = registry?.lookup("entity", id) ?? { id };
      return { ...choice, card: targetCard("entity", target, byId.get(id)) };
    });
  }
  if (source.templateEntity) {
    const binding = source.templateEntity.variables.find(
      (v) => v.name === root,
    );
    if (!binding || binding.definition) return [];
    if (root === "trigger")
      return templateTriggerMembers(source.templateEntity.block, path);
    if (root === "this" && path.length === 1)
      return Object.entries({
        entity_id: "Entity ID of this template entity.",
        state: "Previous state of this template entity.",
        attributes: "Attributes from the previous state.",
        last_changed: "When the previous state last changed.",
        last_updated: "When the previous state or attributes last changed.",
        last_reported: "When the previous state was last reported.",
        context: "Context associated with the previous state.",
      }).map(([name, description]) => ({
        name,
        description: t(description),
        detail: t("Template entity"),
      }));
    return [];
  }
  if (source.templateFlow && root === "this") return [];
  if (!kind || kind === "dashboard") return [];
  if (
    root === "trigger" &&
    kind === "automation" &&
    data &&
    path.length === 3 &&
    ["to_state", "from_state"].includes(path[1]) &&
    path[2] === "attributes"
  ) {
    const ids = new Set(triggerEntities(text, offset));
    if (!ids.size) return [];
    const names = new Map<string, string[]>();
    for (const entity of await data.entities()) {
      if (!ids.has(entity.id)) continue;
      for (const { name } of attributes(entity)) {
        const sources = names.get(name) ?? [];
        sources.push(entity.id);
        names.set(name, sources);
      }
    }
    return [...names].map(([name, sources]) => ({
      name,
      detail: t("State attribute"),
      description:
        sources.length > 3
          ? t(
              "Currently reported by {0} and {1} more. The recorded state may differ.",
              sources.slice(0, 3).join(", "),
              sources.length - 3,
            )
          : t(
              "Currently reported by {0}. The recorded state may differ.",
              sources.join(", "),
            ),
    }));
  }
  return root === "trigger"
    ? triggerMembers(text, offset, kind, path)
    : runtimeMembers(text, offset, kind, path);
}

export function memberCard(path: string[], member: Member): HoverCard {
  return (
    member.card ?? {
      kind: path[0] === "trigger" ? "trigger" : "variable",
      title: [...path, member.name].join("."),
      value: member.detail,
      description: member.description,
    }
  );
}
