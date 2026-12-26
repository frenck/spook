import {
  commands,
  type Disposable,
  type TextEditor,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { errorCode } from "../../protocol/values.ts";
import { tellAway } from "../away-notice.ts";
import type { Kind } from "../dry-run/facts.ts";
import type { HomeData } from "../home/home-data.ts";
import { showFailure } from "../open-update.ts";
import { foundRun, type RunMatch } from "../runs/run-matches.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { requireSpook } from "../too-old.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import type { savedItems } from "../workspace/open-in-home-assistant.ts";
import { type Outcome, runOnce } from "./answer.ts";
import { type FileItem, type Item, ItemLook, same } from "./looking.ts";
import { byHand, offer, refuse } from "./not-run.ts";

// Going to the run by itself is only for who is still there, right after the
// button. Later it would take the screen from what they do now.
const moment = 3000;

export type Host = ReturnType<typeof savedItems> & {
  // Nothing for what is not a YAML file of the home.
  inFile: (
    remote: Remote,
    target: Uri | ExplorerFile | undefined,
  ) => Promise<FileItem | { refused: string } | undefined>;
  current: () => Remote | undefined;
  homeData: () => HomeData | undefined;
  away: () => Away | undefined;
  nameOf: (id: string) => string | undefined;
  open: (
    remote: Remote,
    match: RunMatch,
    visit?: undefined,
    valid?: () => boolean,
  ) => Promise<void>;
};

const showRunsButton = () => t("Show Runs…");

// What to say when Home Assistant ran it, and Spook has no run to open.
function withoutRun(name: string, running: boolean, keepsRuns: boolean) {
  if (running) return t("{0} is still running.", name);
  if (keepsRuns)
    return t(
      "Home Assistant was asked to run {0}. Spook did not find its run.",
      name,
    );
  return t(
    "Home Assistant was asked to run {0}. It keeps no runs of it, so Spook cannot tell more.",
    name,
  );
}

// Runs one item, after a question that says what that does. Every step that
// is not sure ends it.
class RunNow {
  private readonly remote: Remote;
  private readonly host: Host;
  private readonly picked: Item | FileItem;
  private readonly look: ItemLook;

  constructor(remote: Remote, picked: Item | FileItem, host: Host) {
    this.remote = remote;
    this.host = host;
    this.picked = picked;
    this.look = new ItemLook(remote, picked, host);
  }

  async ask() {
    const { look } = this;
    let changed = false;
    let asked = await look.look();
    while (asked && !this.lost) {
      if (!(await this.confirmed(asked.detail, changed))) return;
      if (this.lost) break;

      // It may have been read for a while. It only runs when it still does
      // exactly what the question said.
      const now = await look.look();
      if (!now || this.lost) break;
      changed = !same(asked, now);
      if (changed) {
        // Reading the same words again does not say what is different.
        if (now.says === asked.says && now.does !== asked.does)
          now.detail = now.exactly;
        asked = now;
        continue;
      }

      const pressed = { at: Date.now(), front: window.activeTextEditor };
      const result = await this.run(now.revision);
      // Saved or loaded in the last moment, from another window or browser.
      if (
        result.started === "no" &&
        result.because === "changed" &&
        !this.lost
      ) {
        changed = true;
        asked = await look.look();
        continue;
      }
      return this.showResult(result, pressed);
    }
    if (this.lost)
      void window.showWarningMessage(
        t(
          "{0} was not run: the connection to your home changed. Try again.",
          look.name,
        ),
      );
  }

  private get lost() {
    return this.host.current() !== this.remote;
  }

  private async confirmed(detail: string, changed: boolean) {
    const run = t("Run Now");
    const answer = await window.showWarningMessage(
      t("Run {0} now?", this.look.name),
      {
        modal: true,
        detail: changed
          ? t("This changed while you were looking. It does this now.") +
            "\n\n" +
            detail
          : detail,
      },
      run,
    );
    return answer === run;
  }

  private run(revision: string) {
    const { remote, picked, look } = this;
    const { kind, key } = picked;
    return takingItsTime(
      runOnce(remote, {
        kind,
        key,
        revision,
        ...("config" in picked && { loaded: true as const }),
        ...(look.variables && { variables: look.variables }),
      }),
    );
  }

  private showResult(
    result: Outcome,
    pressed: { at: number; front?: TextEditor },
  ) {
    const { name, item } = this.look;
    if (result.started === "no")
      return refuse(this.remote, item, name, result.because);
    if (result.started === "unknown")
      return this.offerRuns(
        window.showWarningMessage(
          t(
            "Spook does not know whether {0} ran. Look at its runs before you run it again.",
            name,
          ),
          showRunsButton(),
        ),
      );

    const { run, running, keepsRuns } = result;
    if (!run) {
      const text = withoutRun(name, running, keepsRuns);
      if (keepsRuns)
        this.offerRuns(window.showInformationMessage(text, showRunsButton()));
      else void window.showInformationMessage(text);
      return;
    }

    const match: RunMatch = {
      domain: item.kind,
      id: item.ref.id,
      key: item.key,
      run: foundRun(run),
    };
    if (running) return this.offerRun(t("{0} is still running.", name), match);
    return this.openRun(match, pressed);
  }

  private async openRun(
    match: RunMatch,
    pressed: { at: number; front?: TextEditor },
  ) {
    const { host, remote } = this;
    const { name } = this.look;
    let late = false;
    try {
      await host.open(remote, match, undefined, () => {
        late ||=
          Date.now() - pressed.at > moment ||
          window.activeTextEditor !== pressed.front;
        return !late;
      });
    } catch {
      this.offerRuns(
        window.showWarningMessage(
          t("{0} ran. Spook could not open its run.", name),
          showRunsButton(),
        ),
      );
      return;
    }
    if (late || this.lost) this.offerRun(t("{0} ran.", name), match);
  }

  private offerRuns(message: Thenable<string | undefined>) {
    // The message can stay for a long time. Holding on to `this` would keep
    // the values that were filled in, and one can be a password.
    const { remote } = this;
    const { ref, key } = this.look.item;
    offer(message, showRunsButton(), () =>
      commands.executeCommand("spook.showItemRuns", {
        remote,
        ref,
        savedKey: key,
      }),
    );
  }

  private offerRun(text: string, match: RunMatch) {
    const { host, remote } = this;
    const open = t("Open Run");
    offer(window.showInformationMessage(text, open), open, () =>
      host.open(connected(host, remote.home, match.domain), match),
    );
  }
}

function connected(host: Host, home: string, kind: Kind) {
  const remote = host.current();
  if (remote?.home === home) return remote;
  throw new Error(t("Connect to the home that owns this {0} first.", t(kind)));
}

export function registerRunNow(host: Host): Disposable {
  const busy = new Set<string>();

  // What to run, or nothing after a message that says why not.
  async function itemFor(remote: Remote, target?: Uri | ExplorerFile) {
    const inFile = await host.inFile(remote, target);
    if (inFile && "refused" in inFile) {
      void window.showWarningMessage(inFile.refused);
      return;
    }
    const item = inFile ?? (await host.selected(target));
    const { kind } = item.ref;
    if (kind !== "automation" && kind !== "script")
      throw new Error(t("Open an automation or script first."));
    connected(host, item.home, kind);
    return { ...item, kind };
  }

  async function runNow(target?: Uri | ExplorerFile) {
    if (!workspace.isTrusted) return;

    let working: string | undefined;
    try {
      const remote = host.current();
      const away = host.away();
      if (!remote) {
        if (away) await tellAway(away);
        return;
      }
      const item = await itemFor(remote, target);
      if (!item) return;
      requireSpook(remote, "editor.dry_run", "runNow");
      requireSpook(remote, "editor.run_now", "runNow");

      // A second press while the first is on its way does nothing.
      const id = JSON.stringify([item.home, item.kind, item.key]);
      if (busy.has(id)) return;
      busy.add(id);
      working = id;
      await new RunNow(remote, item, host).ask();
    } catch (error) {
      // The home only opens what it can edit. That is no answer to a run.
      if (target && "ref" in target && errorCode(error) === "not_editable")
        void window.showWarningMessage(byHand(target.ref.id));
      else showFailure(error, t("Could not run this."));
    } finally {
      if (working) busy.delete(working);
    }
  }

  return commands.registerCommand("spook.runNow", runNow);
}
