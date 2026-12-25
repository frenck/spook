import { commands, ViewColumn, type WebviewPanel, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { ghostFolder } from "../../pages/ghost.ts";
import { messageOf } from "../../protocol/values.ts";
import { homeMoment } from "../home-time.ts";

export function createAnswerPanel(viewType: string, title: string) {
  return window.createWebviewPanel(viewType, title, ViewColumn.Beside, {
    enableScripts: true,
    localResourceRoots: ghostFolder(),
  });
}

// The places an answer has buttons for. Every answer and every question starts
// a new version. What a page sends about an older one is about something that
// is no longer there.
export class AnswerTargets<Target> {
  version = 0;
  private targets: Target[] = [];

  renew() {
    this.version++;
    this.targets = [];
  }

  add(next: Target) {
    this.targets.push(next);
    return this.targets.length - 1;
  }

  picked(message: Record<string, unknown>) {
    if (typeof message.target !== "number" || message.version !== this.version)
      return;
    return this.targets[message.target];
  }
}

// The connection an answer came over, and the question that is on its way. The
// answer to a question that was cut off, or asked again since, is left alone.
export class AnswerLife {
  remote: Remote;
  offline = false;
  asking = false;
  // Whether the panel is still there.
  isOpen = true;
  private request = 0;
  private readonly panel: WebviewPanel;
  private readonly current: () => Remote | undefined;

  constructor(
    panel: WebviewPanel,
    remote: Remote,
    current: () => Remote | undefined,
  ) {
    this.panel = panel;
    this.remote = remote;
    this.current = current;
  }

  // Passed on to what checks it after each wait.
  readonly valid = () =>
    this.isOpen && !this.offline && this.current() === this.remote;

  // What comes back says whether the answer to this question still counts.
  begin() {
    const mine = ++this.request;
    this.asking = true;
    return () => mine === this.request && this.valid();
  }

  done() {
    this.asking = false;
  }

  // Whether there was a question to cut off.
  cutOff() {
    const cut = this.asking;
    this.request++;
    this.asking = false;
    return cut;
  }

  closed() {
    this.cutOff();
    this.isOpen = false;
  }

  // Whether something changed for the answer. It says nothing about another
  // home, so with that one the panel closes.
  follow(next?: Remote, away?: string) {
    if (this.remote.home !== (next?.home ?? away)) {
      this.panel.dispose();
      return false;
    }
    if (next === this.remote || (!next && this.offline)) return false;
    this.offline = !next;
    if (next) this.remote = next;
    return true;
  }

  status(askedAt: number | undefined) {
    const from =
      askedAt === undefined
        ? ""
        : t("Asked at {0}", homeMoment(this.remote, askedAt));
    if (this.offline)
      return [t("Disconnected"), from].filter(Boolean).join(" · ");
    return this.asking ? t("Asking your home…") : from;
  }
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
