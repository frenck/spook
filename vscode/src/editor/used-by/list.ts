import {
  commands,
  type QuickPickItem,
  QuickPickItemKind,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import type { User } from "./count.ts";
import type { Finding } from "./gather.ts";
import { misfitDetail, type UserKind } from "./words.ts";

export type UsageList = {
  title: string;
  users: User[];
  findings: Finding[];
  // They use it in a way Spook cannot hold against the change.
  unchecked: User[];
  notes: string[];
  doors: { connect: boolean; back: boolean; again: boolean; link: boolean };
};

// A row goes to a user of it, starts a command, or asks once more. A note only
// has something to say.
type Row = QuickPickItem & { user?: User; command?: string; again?: true };

const icons: Record<UserKind, string> = {
  automation: "robot",
  script: "play",
  dashboard: "dashboard",
  template: "symbol-variable",
  macro: "symbol-function",
  file: "file-code",
};

function placeOf({ place, name }: User) {
  const id =
    "ref" in place ? place.ref.id : "path" in place ? place.path : place.entity;
  return id === name ? undefined : id;
}

function userRow(shown: UsageList, user: User): Row {
  const { findings, unchecked } = shown;
  const misfits = findings
    .filter(({ users }) => users.includes(user))
    .map(({ misfit }) => misfitDetail(misfit));
  const details = [
    ...misfits,
    user.unsaved && t("Has unsaved changes. Those are what counts here."),
    unchecked.includes(user) &&
      t("Spook cannot check this one against your change."),
  ].filter(Boolean);
  return {
    label: `$(${misfits.length ? "warning" : icons[user.kind]}) ` + user.name,
    description: placeOf(user),
    ...(details.length && { detail: details.join(" ") }),
    user,
  };
}

function separator(label: string): Row {
  return { label, kind: QuickPickItemKind.Separator };
}

function rowsOf(shown: UsageList): Row[] {
  const misfits = new Set(shown.findings.flatMap(({ users }) => users));
  const first = shown.users.filter((user) => misfits.has(user));
  const rest = shown.users.filter((user) => !misfits.has(user));
  const rows: Row[] = [...first, ...rest].map((user) => userRow(shown, user));

  const { connect, back, again, link } = shown.doors;
  const doors: Row[] = [];
  if (connect)
    doors.push({
      label: "$(plug) " + t("Connect to Home Assistant"),
      command: "spook.connect",
    });
  if (back)
    doors.push({
      label: "$(refresh) " + t("Try Again"),
      command: "spook.tryAgain",
    });
  if (again) doors.push({ label: "$(refresh) " + t("Try Again"), again });
  if (link)
    doors.push({
      label: "$(link) " + t("Link Configuration…"),
      command: "spook.linkConfiguration",
    });

  if (shown.notes.length)
    rows.push(
      separator(t("Good to know")),
      ...shown.notes.map((note) => ({ label: "$(info) " + note })),
    );
  if (doors.length) rows.push(separator(""), ...doors);
  return rows;
}

// Everything that uses it, by name. Selecting one goes there.
export async function showUsers(options: {
  view(): UsageList | undefined;
  // Asks for everything there is to know. With `again`, the home has to
  // answer once more.
  refresh(again: boolean): Promise<void>;
  open(user: User): Promise<void>;
  // Hands over a way to close the list from outside.
  opened?(close: () => void): void;
}) {
  const first = options.view();
  if (!first) return;
  const picker = window.createQuickPick<Row>();
  let closed = false;
  let latest = "";

  function paint() {
    const shown = options.view();
    if (!shown || closed) return;
    const rows = rowsOf(shown);
    const next = JSON.stringify([shown.title, rows]);
    if (next === latest) return;
    latest = next;
    const active = picker.activeItems[0]?.label;
    picker.title = shown.title;
    picker.items = rows;
    const same = rows.find(({ label }) => label === active);
    if (same) picker.activeItems = [same];
  }

  async function refresh(again: boolean) {
    picker.busy = true;
    try {
      await options.refresh(again);
    } catch {
      // What was found before it went wrong is still worth showing.
    } finally {
      if (!closed) picker.busy = false;
    }
    paint();
  }

  picker.placeholder = t("Select one to go to it");
  picker.matchOnDescription = true;
  paint();
  try {
    const chosen = await new Promise<Row | undefined>((resolve) => {
      picker.onDidAccept(() => {
        const row = picker.activeItems[0];
        if (row?.again) void refresh(true);
        else if (row?.user || row?.command) resolve(row);
      });
      picker.onDidHide(() => resolve(undefined));
      picker.show();
      options.opened?.(() => {
        if (!closed) picker.hide();
      });
      void refresh(false);
    });
    closed = true;
    picker.hide();
    if (chosen?.user) await options.open(chosen.user);
    if (chosen?.command) await commands.executeCommand(chosen.command);
  } finally {
    closed = true;
    picker.dispose();
  }
}
