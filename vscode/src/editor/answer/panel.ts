import { commands, ViewColumn, type WebviewPanel, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { homeMoment } from "../home-time.ts";

// What somebody can go to in an answer. Every answer and every question starts
// a new one. What a page sends about an older version is about something that is
// no longer there.
export function answerTargets<Target>() {
  let version = 0;
  let targets: Target[] = [];
  return {
    get version() {
      return version;
    },
    renew() {
      version++;
      targets = [];
    },
    add(next: Target) {
      targets.push(next);
      return targets.length - 1;
    },
    picked(message: Record<string, unknown>) {
      if (typeof message.target !== "number" || message.version !== version)
        return;
      return targets[message.target];
    },
  };
}

// The connection an answer came over, and the question that is on its way. One
// that somebody no longer waits for has nothing to say when it is answered.
export function answerLife(
  first: Remote,
  current: () => Remote | undefined,
  // Whether the panel is still there.
  present: () => boolean,
) {
  let remote = first;
  let offline = false;
  let asking = false;
  let request = 0;
  const valid = () => present() && !offline && current() === remote;

  return {
    get remote() {
      return remote;
    },
    get offline() {
      return offline;
    },
    get asking() {
      return asking;
    },
    valid,
    // For a question over the connection of now.
    use(next: Remote) {
      remote = next;
    },
    // What comes back says whether the answer to this question still counts.
    begin() {
      const mine = ++request;
      asking = true;
      return () => mine === request && valid();
    },
    done() {
      asking = false;
    },
    // Whether there was a question to cut off.
    cutOff() {
      const cut = asking;
      request++;
      asking = false;
      return cut;
    },
    // Whether the panel can stay, and whether that changed something.
    follow(next?: Remote, away?: string): "leave" | "same" | "changed" {
      if (remote.home !== (next?.home ?? away)) return "leave";
      if (next === remote || (!next && offline)) return "same";
      offline = !next;
      if (next) remote = next;
      return "changed";
    },
    status(askedAt: number | undefined) {
      const from =
        askedAt === undefined
          ? ""
          : t("Asked at {0}", homeMoment(remote, askedAt));
      if (offline) return [t("Disconnected"), from].filter(Boolean).join(" · ");
      return asking ? t("Asking your home…") : from;
    },
  };
}

// What opens goes next to the answer, never over it.
export async function besideAnswer(
  panel: WebviewPanel,
  valid: () => boolean,
  work: () => Promise<void>,
) {
  await commands.executeCommand(
    panel.viewColumn === ViewColumn.One
      ? "workbench.action.focusSecondEditorGroup"
      : "workbench.action.focusFirstEditorGroup",
  );
  if (!valid()) return;
  try {
    await work();
  } catch (error) {
    if (!valid()) return;
    panel.reveal();
    void window.showErrorMessage(messageOf(error, t("Could not open it.")));
  }
}
