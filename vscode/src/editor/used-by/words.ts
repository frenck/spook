import { countText, listText, t } from "../../i18n.ts";
import type { Misfit } from "./fit.ts";

export type SubjectKind = "script" | "blueprint" | "macro";
export type UserKind =
  "automation" | "script" | "dashboard" | "template" | "macro" | "file";

export type Usage = {
  kind: SubjectKind;
  users: { kind: UserKind; misfit: boolean }[];
  // It uses itself, which does not count as a use.
  self: boolean;
  // The home gave no answer, and there were no files to look in either.
  failed: boolean;
  onlyFiles: boolean;
  // What could have been read, and was not.
  gaps: string[];
  // What Spook can never count, so "nobody uses this" would be too much to say.
  doubts: string[];
};

const order: UserKind[] = [
  "automation",
  "script",
  "dashboard",
  "template",
  "macro",
  "file",
];

function counted(kind: UserKind, count: number) {
  switch (kind) {
    case "automation":
      return countText(count, "{0} automation", "{0} automations");
    case "script":
      return countText(count, "{0} script", "{0} scripts");
    case "dashboard":
      return countText(count, "{0} dashboard", "{0} dashboards");
    case "template":
      return countText(count, "{0} template entity", "{0} template entities");
    case "macro":
      return countText(count, "{0} macro", "{0} macros");
    case "file":
      return countText(count, "{0} other file", "{0} other files");
  }
}

function unread(kind: SubjectKind) {
  switch (kind) {
    case "script":
      return t("Could not read who calls this script");
    case "blueprint":
      return t("Could not read who uses this blueprint");
    case "macro":
      return t("Could not read who uses this macro");
  }
}

function unused(kind: SubjectKind) {
  switch (kind) {
    case "script":
      return t("Nobody calls this script");
    case "blueprint":
      return t("Nobody uses this blueprint");
    case "macro":
      return t("Nobody uses this macro");
  }
}

function count({ kind, users }: Usage) {
  const parts = order.flatMap((user) => {
    const number = users.filter((item) => item.kind === user).length;
    return number ? [counted(user, number)] : [];
  });
  return kind === "script"
    ? t("Called by {0}", listText(parts))
    : t("Used by {0}", listText(parts));
}

function start(usage: Usage) {
  const { kind, users, self, failed, onlyFiles, gaps, doubts } = usage;
  if (users.length) return count(usage);
  if (failed) return unread(kind);

  const sure = !onlyFiles && !gaps.length && !doubts.length;
  if (self && sure)
    return kind === "script"
      ? t("Only this script calls itself")
      : t("Only this macro uses itself");
  if (sure) return unused(kind);
  return kind === "script" ? t("No callers found") : t("No uses found");
}

// The one line above a script, a blueprint and a macro.
export function usedByLine(usage: Usage) {
  const { users, failed, onlyFiles, gaps, doubts } = usage;
  const misfits = users.filter((user) => user.misfit).length;
  const whole = !gaps.length && (!!users.length || !doubts.length);
  return [
    start(usage),
    misfits && countText(misfits, "{0} no longer fits", "{0} no longer fit"),
    onlyFiles
      ? t("only the files were counted")
      : !whole && (!failed || !!users.length) && t("not everything was read"),
  ]
    .filter(Boolean)
    .join(" · ");
}

// What the count leaves out, however well everything was read.
export function neverCounted(kind: SubjectKind) {
  switch (kind) {
    case "script":
      return [
        t("A call through a template is not counted."),
        t(
          "A call through a blueprint, an area, a label or a group is not counted.",
        ),
      ];
    case "macro":
      return [t("A name that a template puts together is not counted.")];
    case "blueprint":
      return [];
  }
}

function people(names: string[]) {
  const shown = names.slice(0, names.length > 6 ? 5 : 6);
  const more = names.length - shown.length;
  return listText(more ? [...shown, t("{0} more", more)] : shown);
}

// Why it no longer fits, and for whom.
export function misfitText(
  kind: SubjectKind,
  { reason, name }: Misfit,
  users: string[],
) {
  const who = people(users);
  if (reason === "extra")
    return t("This macro takes fewer arguments now. {0} gives more.", who);
  if (reason === "moved")
    return t(
      "“{0}” has another place in this macro now. {1} gives it by its place.",
      name,
      who,
    );
  const gone = reason === "gone";
  switch (kind) {
    case "script":
      return gone
        ? t("This script no longer takes “{0}”. Still sent by {1}.", name, who)
        : t("This script now requires “{0}”. Not sent by {1}.", name, who);
    case "blueprint":
      return gone
        ? t(
            "This blueprint no longer has the input “{0}”. Still filled in by {1}.",
            name,
            who,
          )
        : t(
            "This blueprint now requires the input “{0}”. Not filled in by {1}.",
            name,
            who,
          );
    case "macro":
      return gone
        ? t("This macro no longer takes “{0}”. Still given by {1}.", name, who)
        : t("“{0}” has no default in this macro. Not given by {1}.", name, who);
  }
}

// The same, next to the name of the one it is about.
export function misfitDetail({ reason, name }: Misfit) {
  switch (reason) {
    case "extra":
      return t("Gives too many arguments.");
    case "moved":
      return t("Gives “{0}” by its old place.", name);
    case "gone":
      return t("Still gives “{0}”.", name);
    case "missing":
      return t("Does not give “{0}”.", name);
  }
}
