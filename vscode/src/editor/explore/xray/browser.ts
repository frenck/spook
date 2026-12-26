import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import { validLinkId } from "../../../connection/entity-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { tellTooOld } from "../../open-update.ts";
import { pickFrom, type Spot } from "../spot-picker.ts";
import {
  type Focus,
  readXray,
  type Relationship,
  type Side,
} from "./relationships.ts";

type Choice = QuickPickItem & {
  action?: "back" | "inspect" | "explain" | "again";
  link?: Relationship;
  group?: string;
};

// A name can be there twice: something can use what it is used by.
function rowOf({ action, link, group }: Choice) {
  return link ? [group, link.target.kind, link.target.id].join("/") : action;
}

const icons = {
  entity: "symbol-field",
  device: "circuit-board",
  dashboard: "dashboard",
};

type Groups = Map<string, Relationship[]>;

function relationshipChoice(link: Relationship, group: string): Choice {
  const { target, name, evidence, missing } = link;
  return {
    label: `$(${missing ? "warning" : icons[target.kind]}) ${name}`,
    description: [
      name !== target.id && target.id,
      missing && t("Missing"),
      evidence,
    ]
      .filter(Boolean)
      .join(" · "),
    link,
    group,
  };
}

function choicesFor(
  focus: Focus,
  groups: Groups,
  extra: { previous?: string; explain: boolean; notes: string },
) {
  const choices: Choice[] = [];
  if (extra.previous !== undefined)
    choices.push({
      label: "$(arrow-left) " + t("Back"),
      description: extra.previous,
      action: "back",
    });
  if (focus.kind === "entity")
    choices.push({
      label: "$(inspect) " + t("Inspect entity"),
      description: focus.id,
      action: "inspect",
    });
  if (extra.explain && groups.size)
    choices.push({
      label: "$(sparkle) " + t("Explain with Copilot…"),
      action: "explain",
    });
  if (extra.notes)
    choices.push({
      label: "$(refresh) " + t("Try Again"),
      description: extra.notes,
      action: "again",
    });
  for (const [group, links] of groups)
    choices.push(
      { label: t(group), kind: QuickPickItemKind.Separator },
      ...links.map((link) => relationshipChoice(link, group)),
    );
  return choices;
}

// Only counts. The names of what is in the home stay out of the question.
function summary(focus: Focus, groups: Groups) {
  const counts = Array.from(
    groups,
    ([label, links]) => t(label) + " ×" + links.length,
  );
  const missing = [...groups.values()].flat().filter((link) => link.missing);
  if (missing.length) counts.push(t("Missing") + " ×" + missing.length);
  return [focus.kind === "entity" ? t("Entity") : t("Device"), ...counts];
}

export async function browseXray(
  remote: Remote,
  id: string,
  current: () => boolean,
  {
    data,
    openDashboard,
    explain,
    interrupted,
  }: {
    data: HomeData | undefined;
    openDashboard: (id: string) => Promise<unknown>;
    // Without a chat there is nothing to ask.
    explain: ((summary: string[]) => Promise<void>) | undefined;
    // The home went away while Spook was reading.
    interrupted: () => void;
  },
): Promise<string | undefined> {
  if (!validLinkId("entity", id) || !current()) return;
  if (!can(remote, "xray.browse")) {
    void tellTooOld(remote, "xray");
    return;
  }
  const path: (Focus & { label: string; spot?: Spot })[] = [
    { kind: "entity", id, label: id },
  ];
  while (current()) {
    const focus = path[path.length - 1];
    const { uses, usedBy } = await readXray(remote, focus, data);
    if (!current()) {
      interrupted();
      return;
    }
    // The same order as the columns of the graph, from left to right.
    const groups = new Map([...uses.groups, ...usedBy.groups]);
    const notes = [...new Set([...uses.notes, ...usedBy.notes])].join(" ");
    const picked = await pickFrom(
      choicesFor(focus, groups, {
        previous: path.at(-2)?.label,
        explain: !!explain,
        notes,
      }),
      {
        title: "X-ray · " + focus.label,
        placeholder: placeholder([uses, usedBy], notes),
        matchOnDescription: true,
      },
      rowOf,
      focus.spot,
    );
    if (!picked || !current()) return;

    focus.spot = picked.spot;
    const { action, link } = picked.item;
    if (action === "explain") {
      await explain?.(summary(focus, groups));
      return;
    }
    if (action === "inspect") return focus.id;
    if (action === "back") path.pop();
    if (!link) continue;

    const { target, missing, name } = link;
    if (missing) {
      void window.showInformationMessage(
        t("Home Assistant no longer knows {0}.", target.id),
      );
    } else if (target.kind === "dashboard") {
      await openDashboard(target.id);
      return;
    } else {
      path.push({ ...target, label: name });
    }
  }
}

function placeholder(sides: Side[], notes: string) {
  if (sides.some(({ coverage }) => coverage === "failed")) return notes;
  if (sides.some(({ groups }) => groups.size))
    return t("Follow a relationship or search by name, ID or role");
  return sides.every(({ coverage }) => coverage === "read")
    ? t("No relationships found")
    : t("Nothing found in what Spook could read.");
}
