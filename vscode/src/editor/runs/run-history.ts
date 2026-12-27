import {
  commands,
  type ExtensionContext,
  type TextDocument,
  Uri,
  window,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Draft } from "../drafts/draft.ts";
import { showFailure } from "../open-update.ts";
import { takingItsTime } from "../taking-its-time.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import { documentOwnership } from "../workspace/ownership.ts";
import { canKeepMore } from "./keep-more-runs.ts";
import {
  loadRecording,
  type RecordingHost,
  type RunRef,
} from "./load-recording.ts";
import { tellNoRuns } from "./no-runs.ts";
import type { Recording, RunSource } from "./recording.ts";
import { calledRun, chooseLinkedRun } from "./run-links.ts";
import { itemRuns, type RunItem } from "./run-list.ts";
import { calls, type RunMatch } from "./run-matches.ts";
import { keepMoreChoices, pickRun, runDescription } from "./run-picker.ts";
import type { RecordedVisit, Run } from "./trace-data.ts";
import type { MatchesDraft, ReopenDraft } from "./trace-navigation.ts";
import { registerTraceViewer } from "./trace-viewer.ts";

type Item = RunItem & { home: string; key?: string };

// What the rest of the editor does for a run.
type Host = RecordingHost & {
  matches: MatchesDraft;
  edit: (remote: Remote, item: RunItem, inFile: boolean) => Promise<unknown>;
  keepMore: (
    remote: Remote,
    item: RunItem,
    key: string,
    keeps: number,
  ) => Promise<void>;
};

export function registerHistory(
  context: ExtensionContext,
  // The connected home, or the one a recorded run belongs to.
  current: (home: string) => Remote | undefined,
  reopen: ReopenDraft,
  sourceUri: (home: string, ref: RunRef, key: string) => Promise<Uri>,
  lookup: (uri: Uri) => Draft | undefined,
  host: Host,
) {
  async function isManaged(remote: Remote, { id }: RunItem) {
    const owned = (await documentOwnership(remote)).get(id);
    return owned && owned.source === "managed";
  }

  function connected(home: string, domain: Item["domain"]) {
    const remote = current(home);
    if (!remote || remote.home !== home)
      throw new Error(
        t("Connect to the home that owns this {0} first.", t(domain)),
      );
    return remote;
  }

  // The runs of one item, or why there are none and what helps against that.
  async function browse(item: Item, valid: () => boolean) {
    const { home, domain, id, key } = item;
    const remote = connected(home, domain);
    const stale = () => !valid() || current(home) !== remote;
    const list = await takingItsTime(itemRuns(remote, item, key)).catch(
      (error) => {
        if (!stale()) throw error;
      },
    );
    if (!list || stale()) return;
    if (!list.matches.length) {
      const managed = await isManaged(remote, item);
      if (stale()) return;
      return tellNoRuns(list.why, item, managed, {
        turnOn: () =>
          commands.executeCommand("spook.turnOnAutomation", {
            remote,
            ref: { kind: domain, id },
          }),
        check: () =>
          commands.executeCommand("spook.validateDraft", {
            remote,
            ref: { kind: domain, id },
          }),
        openFile: () => host.edit(remote, item, true),
        ...(key && {
          keepMore: () => host.keepMore(remote, item, key, 0),
        }),
      });
    }

    const { keeps, limited } = list;
    // The oldest one in a list that was cut off is not the oldest there is.
    const more = keeps !== undefined && !limited && canKeepMore(keeps);
    const managed = more ? await isManaged(remote, item) : undefined;
    if (stale()) return;
    const picked = await pickRun(
      remote,
      list,
      {
        title: t("Recorded runs") + " · " + id,
        placeHolder: t("Choose a run to inspect its recorded YAML"),
      },
      more && managed !== undefined
        ? keepMoreChoices(domain, keeps, managed)
        : [],
    );
    if (!picked || stale()) return;
    if (picked.match) return open(remote, picked.match, undefined, valid);
    if (picked.keeps === undefined) return;
    if (!managed) return host.edit(remote, item, true);
    await host.keepMore(remote, item, list.matches[0].key, picked.keeps);
  }

  async function choose(
    doc: TextDocument,
    target: RunSource,
    exclude?: Run,
    purpose = "Choose a run to inspect its recorded YAML",
  ): Promise<Recording | undefined> {
    const { domain, id, key, home } = target;
    const remote = connected(home, domain);
    const stale = () => doc.isClosed || current(home) !== remote;
    if (stale()) return;
    const list = await itemRuns(remote, { domain, id }, key).catch((error) => {
      if (!stale()) throw error;
    });
    if (!list || stale()) return;
    const matches = list.matches.filter(({ run }) => run.id !== exclude?.id);
    if (!matches.length) {
      void window.showInformationMessage(
        exclude
          ? t("There are no other recorded runs for this {0}.", t(domain))
          : t("Home Assistant has no recorded runs for this {0}.", t(domain)),
      );
      return;
    }
    const texts = exclude
      ? {
          title: t("Compare recorded runs") + " · " + id,
          placeHolder:
            t("Compare with {0}", runDescription(remote, exclude)) +
            " · " +
            t(exclude.outcome),
        }
      : { title: t("Recorded runs") + " · " + id, placeHolder: t(purpose) };
    const { limited } = list;
    const picked = await pickRun(remote, { matches, limited }, texts);
    if (!picked?.match || stale()) return;
    return loadRecording(remote, target, picked.match.run, host, stale);
  }

  const viewer = registerTraceViewer(context, {
    reopen,
    matches: host.matches,
    choose,
    current,
    async follow(doc, source, step, direct) {
      const remote = current(source.home);
      if (!remote || remote.home !== source.home)
        throw new Error(t("Connect to the original home to follow this run."));
      const stale = () => doc.isClosed || current(source.home) !== remote;
      const search = { remote, source, stale };
      const link = direct
        ? await calledRun(search, step)
        : await chooseLinkedRun(search, step);
      if (!link || stale()) return;
      const recording = await loadMatch(remote, link, () => !doc.isClosed);
      if (!recording || stale()) return;
      if (link.relation === "caller" && !calls(recording.steps, link, source))
        throw new Error(t("The recorded call is no longer available."));
      await viewer.show(
        recording,
        link.relation === "caller" ? link.call : undefined,
      );
    },
  });

  // The editor in front, or the row it was selected on in the Home view.
  function selected(target?: Uri | ExplorerFile) {
    if (target && !(target instanceof Uri)) {
      const { remote, ref, savedKey, traceKey } = target;
      const { kind, id } = ref;
      if (kind !== "automation" && kind !== "script") return;
      return {
        item: {
          home: remote.home,
          domain: kind,
          id,
          key: savedKey ?? traceKey,
        },
        valid: () => true,
      };
    }

    const doc = window.activeTextEditor?.document;
    const draft = doc && lookup(doc.uri);
    if (!draft || (target && target.toString() !== doc.uri.toString()))
      throw new Error(t("Select a Spook draft first."));
    const { kind, home, key, ref } = draft;
    if (kind !== "automation" && kind !== "script") return;
    if (draft.isNew)
      throw new Error(t("Save this draft to Home Assistant first."));
    return {
      item: { home, domain: kind, id: ref.id, key },
      valid: () => !doc.isClosed,
    };
  }

  async function history(target?: Uri | ExplorerFile) {
    try {
      const found = selected(target);
      if (found) await browse(found.item, found.valid);
    } catch (error) {
      showFailure(error, t("Could not load the runs."));
    }
  }

  async function loadMatch(
    remote: Remote,
    { id, domain, key, run }: RunMatch,
    valid = () => true,
  ) {
    const source = await sourceUri(remote.home, { kind: domain, id }, key);
    if (remote !== current(remote.home) || !valid()) return;
    return loadRecording(
      remote,
      { source, domain, key, id, home: remote.home },
      run,
      host,
      () => current(remote.home) !== remote || !valid(),
    );
  }

  async function open(
    remote: Remote,
    match: RunMatch,
    visit?: RecordedVisit,
    valid = () => true,
  ) {
    const recording = await loadMatch(remote, match, valid);
    if (recording && remote === current(remote.home) && valid())
      await viewer.show(recording, visit);
  }

  // One command with two names. A menu says what it does in fewer words.
  context.subscriptions.push(
    commands.registerCommand("spook.runHistory", history),
    commands.registerCommand("spook.showItemRuns", history),
  );
  return { open, choose, snapshot: viewer.snapshot };
}
