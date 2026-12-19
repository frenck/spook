import type { TriggerId } from "./trigger-ids.ts";
import { optionItem } from "../completion/completion-items.ts";
import { compact, type HoverCard } from "../completion/hover-card.ts";

export type TriggerGroup = {
  id: string;
  definitions: TriggerId[];
  references: TriggerId[];
};

export function triggerGroups(entries: TriggerId[]) {
  const groups = new Map<string, TriggerGroup>();
  for (const entry of entries) {
    const group = groups.get(entry.id) ?? {
      id: entry.id,
      definitions: [],
      references: [],
    };
    if (entry.role === "definition") group.definitions.push(entry);
    else group.references.push(entry);
    groups.set(entry.id, group);
  }
  return groups;
}

export function triggerProblem(group: TriggerGroup) {
  if (!group.definitions.length)
    return "No trigger in this automation has the ID “" + group.id + "”.";
  if (group.definitions.every((entry) => entry.disabled))
    return "All triggers with the ID “" + group.id + "” are disabled.";
}

export function triggerSummary({ definitions }: TriggerGroup) {
  const first = definitions[0];
  const parts: string[] = [];
  if (definitions.length > 1) parts.push(definitions.length + " triggers");
  else if (first?.implicit) parts.push("Automatic ID");
  if (first?.title) parts.push(compact(first.title, 50));
  if (definitions.length && definitions.every((d) => d.disabled))
    parts.push("Disabled");
  return parts.join(" · ");
}

export function triggerOptions(definitions: TriggerId[], quote: string) {
  return [...triggerGroups(definitions).values()].map((group) => {
    const detail = triggerSummary(group);
    return {
      ...optionItem({ value: group.id }, quote),
      detail,
      description:
        group.definitions.length > 1
          ? group.definitions.map((d) => d.title).join(" · ")
          : undefined,
      filterText: [group.id, ...group.definitions.map((d) => d.title)].join(
        " ",
      ),
    };
  });
}

export function triggerCard(group: TriggerGroup): HoverCard {
  const { definitions, references } = group;
  const count = references.length;
  const titles = definitions.slice(0, 3).map((entry) => {
    const label = entry.title || "Trigger";
    return entry.disabled ? label + " (disabled)" : label;
  });
  if (definitions.length > titles.length)
    titles.push("+" + (definitions.length - titles.length) + " more");
  return {
    kind: "trigger",
    title: group.id,
    value:
      definitions.length > 1
        ? definitions.length + " triggers"
        : definitions[0]?.implicit
          ? "Automatic trigger ID"
          : "Trigger ID",
    description: [
      ...titles,
      count + " condition " + (count === 1 ? "reference" : "references"),
    ].join(" · "),
  };
}
