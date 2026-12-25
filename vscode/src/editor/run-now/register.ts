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
import { mapping } from "../../protocol/values.ts";
import { tellAway } from "../away-notice.ts";
import type { Kind } from "../dry-run/facts.ts";
import type { HomeData } from "../home/home-data.ts";
import { showFailure } from "../open-update.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { requireSpook } from "../too-old.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import type { savedItems } from "../workspace/open-in-home-assistant.ts";
import { type Outcome, runOnce } from "./answer.ts";
import { type FileItem, type Item, lookAt, same } from "./looking.ts";
import { byHand, offer, refuse } from "./not-run.ts";

// Going to the run by itself is only for somebody who is still there, right
// after the button. Later it would take the screen from what they do now.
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

export function registerRunNow(host: Host): Disposable {
  const busy = new Set<string>();

  function connected(home: string, kind: Kind) {
    const remote = host.current();
    if (remote?.home === home) return remote;
    throw new Error(
      t("Connect to the home that owns this {0} first.", t(kind)),
    );
  }

  function showRuns(remote: Remote, { ref, key }: Item) {
    return commands.executeCommand("spook.showItemRuns", {
      remote,
      ref,
      savedKey: key,
    });
  }

  // Runs one item, after a question that says what that does. Every step that
  // is not sure ends it.
  async function ask(remote: Remote, picked: Item | FileItem) {
    const { kind, key } = picked;
    const looking = lookAt(remote, picked, host);
    const lost = () => host.current() !== remote;

    const run = t("Run Now");
    let changed = false;
    let asked = await looking.look();
    while (asked && !lost()) {
      const answer = await window.showWarningMessage(
        t("Run {0} now?", looking.name),
        {
          modal: true,
          detail: changed
            ? t("This changed while you were looking. It does this now.") +
              "\n\n" +
              asked.detail
            : asked.detail,
        },
        run,
      );
      if (answer !== run) return;
      if (lost()) break;

      // Somebody may have looked at it for a while. It only runs when it still
      // does exactly what they said yes to.
      const now = await looking.look();
      if (!now || lost()) break;
      changed = !same(asked, now);
      if (changed) {
        // Reading the same words again tells nobody what is different.
        if (now.says === asked.says && now.does !== asked.does)
          now.detail = now.exactly;
        asked = now;
        continue;
      }

      const pressed = { at: Date.now(), front: window.activeTextEditor };
      const result = await takingItsTime(
        runOnce(remote, {
          kind,
          key,
          revision: now.revision,
          ...("config" in picked && { loaded: true as const }),
          ...(looking.variables && { variables: looking.variables }),
        }),
      );
      // Saved or loaded by somebody else in the last moment.
      if (result.started === "no" && result.because === "changed" && !lost()) {
        changed = true;
        asked = await looking.look();
        continue;
      }
      return after(remote, looking.item, looking.name, result, pressed);
    }
    if (lost())
      void window.showWarningMessage(
        t(
          "{0} was not run: the connection to your home changed. Try again.",
          looking.name,
        ),
      );
  }

  async function after(
    remote: Remote,
    item: Item,
    name: string,
    result: Outcome,
    pressed: { at: number; front?: TextEditor },
  ) {
    const { kind, key, ref } = item;
    const runs = t("Show Runs…");
    const offerRuns = (shown: Thenable<string | undefined>) =>
      offer(shown, runs, () => showRuns(remote, item));

    if (result.started === "no")
      return refuse(remote, item, name, result.because);
    if (result.started === "unknown")
      return offerRuns(
        window.showWarningMessage(
          t(
            "Spook does not know whether {0} ran. Look at its runs before you run it again.",
            name,
          ),
          runs,
        ),
      );

    const { run, running, keepsRuns } = result;
    if (!run) {
      const text = running
        ? t("{0} is still running.", name)
        : keepsRuns
          ? t(
              "Home Assistant was asked to run {0}. Spook did not find its run.",
              name,
            )
          : t(
              "Home Assistant was asked to run {0}. It keeps no runs of it, so Spook cannot tell more.",
              name,
            );
      if (!keepsRuns) return void window.showInformationMessage(text);
      return offerRuns(window.showInformationMessage(text, runs));
    }

    const match: RunMatch = {
      domain: kind,
      id: ref.id,
      key,
      // The run itself is read when it opens. This is only what finds it.
      run: { ...run, outcome: "Unknown outcome", failed: false },
    };
    const offerRun = (text: string) => {
      const open = t("Open Run");
      offer(window.showInformationMessage(text, open), open, () =>
        host.open(connected(remote.home, kind), match),
      );
    };
    if (running) return offerRun(t("{0} is still running.", name));

    let late = false;
    try {
      await host.open(remote, match, undefined, () => {
        late ||=
          Date.now() - pressed.at > moment ||
          window.activeTextEditor !== pressed.front;
        return !late;
      });
    } catch {
      return offerRuns(
        window.showWarningMessage(
          t("{0} ran. Spook could not open its run.", name),
          runs,
        ),
      );
    }
    if (late || host.current() !== remote) offerRun(t("{0} ran.", name));
  }

  async function runNow(target?: Uri | ExplorerFile) {
    if (!workspace.isTrusted) return;

    let working: string | undefined;
    try {
      const remote = host.current();
      const away = host.away();
      if (!remote) return void (away && (await tellAway(away)));

      const inFile = await host.inFile(remote, target);
      if (inFile && "refused" in inFile)
        return void window.showWarningMessage(inFile.refused);
      const item = inFile ?? (await host.selected(target));
      const { kind } = item.ref;
      if (kind !== "automation" && kind !== "script")
        throw new Error(t("Open an automation or script first."));
      connected(item.home, kind);
      requireSpook(remote, "editor.dry_run", "runNow");
      requireSpook(remote, "editor.run_now", "runNow");

      // A second press while the first is on its way does nothing.
      const id = JSON.stringify([item.home, kind, item.key]);
      if (busy.has(id)) return;
      busy.add(id);
      working = id;
      await ask(remote, { ...item, kind });
    } catch (error) {
      // The home only opens what it can edit. That is no answer to a run.
      if (
        target &&
        "ref" in target &&
        mapping(error) &&
        error.code === "not_editable"
      )
        void window.showWarningMessage(byHand(target.ref.id));
      else showFailure(error, t("Could not run this."));
    } finally {
      if (working) busy.delete(working);
    }
  }

  return commands.registerCommand("spook.runNow", runNow);
}
