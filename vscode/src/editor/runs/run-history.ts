import {
  commands,
  type ExtensionContext,
  type QuickPickItem,
  QuickPickItemKind,
  type TextDocument,
  Uri,
  window,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { type Draft, render } from "../drafts/draft.ts";
import { type HomeClock, homeClockNotice, homeFormat } from "../home-time.ts";
import { showFailure } from "../open-update.ts";
import { takingItsTime } from "../taking-its-time.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import { documentOwnership } from "../workspace/ownership.ts";
import { canKeepMore, keepsSource, keepsText } from "./keep-more-runs.ts";
import { tellNoRuns } from "./no-runs.ts";
import { recordedInputs } from "./recorded-inputs.ts";
import type { Recording, RunSource } from "./recording.ts";
import { chooseLinkedRun } from "./run-links.ts";
import { itemRuns, limitedText, runIcon, type RunItem } from "./run-list.ts";
import { calls, type RunMatch } from "./run-matches.ts";
import { runEnding, runStory, settledRun, stepError } from "./run-story.ts";
import { anotherVersion } from "./run-version.ts";
import {
  type ChangeRow,
  moreVariables,
  summarizeChanges,
} from "./step-changes.ts";
import { stepLabels } from "./step-labels.ts";
import {
  recordedRun,
  type RecordedVisit,
  type Run,
  runDuration,
  runs,
  runTimestamp,
  type Step,
} from "./trace-data.ts";
import type { MatchesDraft, ReopenDraft } from "./trace-navigation.ts";
import { traceRanges } from "./trace-paths.ts";
import { registerTraceViewer } from "./trace-viewer.ts";

type Item = RunItem & { home: string; key?: string };

// What the rest of the editor does for a run.
type Host = {
  matches: MatchesDraft;
  nameOf: (id: string) => string | undefined;
  // What is saved now. A home that does not say has no answer.
  saved: (
    home: string,
    ref: RunRef,
  ) => Promise<{ key: string; config: Record<string, unknown> } | undefined>;
  edit: (remote: Remote, item: RunItem, inFile: boolean) => Promise<unknown>;
  keepMore: (
    remote: Remote,
    item: RunItem,
    key: string,
    keeps: number,
  ) => Promise<void>;
};
type RunRef = { kind: "automation" | "script"; id: string };

type Choice = QuickPickItem & { match?: RunMatch; keeps?: true };

function description(home: HomeClock, run: Run) {
  return [runTimestamp(home, run), runDuration(run)]
    .filter(Boolean)
    .join(" · ");
}

function choices(home: HomeClock, matches: RunMatch[]) {
  const day = homeFormat(home, { dateStyle: "full" });
  const items: Choice[] = [];
  let previous: string | undefined;
  for (const match of matches) {
    const { run } = match;
    const label = day.format(run.start);
    if (label !== previous) {
      items.push({ label, kind: QuickPickItemKind.Separator });
      previous = label;
    }
    items.push({
      label: `$(${runIcon(match)}) ` + t(run.outcome),
      description: description(home, run),
      detail: run.trigger,
      match,
    });
  }
  return items;
}

// What goes below the oldest run.
function below(domain: Item["domain"], keeps: number, managed: boolean) {
  const kept = keepsText(domain, keeps);
  const items: Choice[] = [
    { label: "", kind: QuickPickItemKind.Separator },
    managed
      ? {
          label: "$(add) " + t("Keep More Runs…"),
          detail: kept,
          keeps: true,
          alwaysShow: true,
        }
      : {
          label: "$(go-to-file) " + t("Open YAML File"),
          detail: kept + " " + keepsSource(),
          keeps: true,
          alwaysShow: true,
        },
  ];
  return items;
}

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

  // Everything there is of one item, and what somebody can do about it.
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
    const picked = await pick(remote, id, list.matches, limited, {
      title: t("Recorded runs"),
      placeHolder: t("Choose a run to inspect its recorded YAML"),
      last: more && managed !== undefined ? below(domain, keeps, managed) : [],
    });
    if (!picked || stale()) return;
    if (picked.keeps) {
      if (!managed) return host.edit(remote, item, true);
      return host.keepMore(remote, item, list.matches[0].key, keeps!);
    }
    await open(remote, picked.match!, undefined, valid);
  }

  function pick(
    remote: Remote,
    id: string,
    matches: RunMatch[],
    limited: boolean,
    texts: { title: string; placeHolder: string; last?: Choice[] },
  ) {
    const end: Choice[] = limited
      ? [
          {
            label: limitedText(matches.length),
            kind: QuickPickItemKind.Separator,
          },
        ]
      : [];
    return window.showQuickPick(
      [...choices(remote, matches), ...end, ...(texts.last ?? [])],
      {
        title: texts.title + " · " + id,
        placeHolder: [texts.placeHolder, homeClockNotice(remote)]
          .filter(Boolean)
          .join(" · "),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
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
    const picked = await pick(remote, id, matches, list.limited, {
      title: exclude ? t("Compare recorded runs") : t("Recorded runs"),
      placeHolder: exclude
        ? t("Compare with {0}", description(remote, exclude)) +
          " · " +
          t(exclude.outcome)
        : t(purpose),
    });
    if (!picked?.match || stale()) return;
    return load(remote, target, picked.match.run, stale);
  }

  async function load(
    remote: Remote,
    target: RunSource,
    run: Run,
    stale: () => boolean,
  ) {
    const { domain, key, id, home } = target;
    const [value, ending, saved] = await Promise.all([
      remote.client
        .request("trace/get", { domain, item_id: key, run_id: run.id })
        .catch(() => {
          if (!stale())
            throw new Error(
              t(
                "Could not load this run. Home Assistant may have removed it from history.",
              ),
            );
        }),
      runEnding(remote, { domain, key, runId: run.id }),
      // Only to tell whether the run is from before the last save.
      host.saved(home, { kind: domain, id }).catch(() => undefined),
    ]);
    if (stale()) return;
    // Bound the hover cache across the entire run. Never retain the raw trace.
    const changes = new Map<Step, ChangeRow[]>();
    const budget = { remaining: 500 };
    const trace = recordedRun(
      value,
      domain,
      key,
      run.id,
      (step, variables, config) => {
        if (budget.remaining <= 0) return;
        const all = summarizeChanges(variables, config, step.path, budget);
        const rows = all.slice(0, 8);
        if (all.length > rows.length) rows.push(moreVariables(rows.length));
        if (rows.length) changes.set(step, rows);
        budget.remaining -= rows.length;
      },
    );
    if (!trace)
      throw new Error(t("This run has no usable recorded configuration."));
    const text = render(trace.config);
    const steps = trace.steps;
    const paths = steps.map((step) => step.path);
    const ranges = traceRanges(text, domain, paths);
    const labels = stepLabels(trace.config, paths);
    const errors = new Map<Step, string>();
    for (const step of steps) {
      const error = step.failed && stepError(ending, step);
      if (error) errors.set(step, error);
    }
    return {
      source: target.source,
      domain,
      key,
      id,
      home,
      clock: { timeZone: remote.timeZone },
      text,
      changes,
      errors,
      inputs: recordedInputs(value, domain, trace.config, steps[0]),
      steps,
      ranges,
      labels,
      run: settledRun(runs([value], domain, key)[0] ?? run, ending),
      story: runStory(value, trace.config, steps, labels, ending, host.nameOf),
      older: saved?.key === key && anotherVersion(value, saved.config),
    };
  }

  const show = registerTraceViewer(
    context,
    reopen,
    choose,
    async (doc, source, step, direct) => {
      const remote = current(source.home);
      if (!remote || remote.home !== source.home)
        throw new Error(t("Connect to the original home to follow this run."));
      const link = await chooseLinkedRun(
        remote,
        doc,
        source,
        step,
        () => current(source.home),
        direct,
      );
      if (!link || current(source.home) !== remote || doc.isClosed) return;
      const recording = await loadMatch(remote, link, () => !doc.isClosed);
      if (!recording || doc.isClosed || current(source.home) !== remote) return;
      if (link.relation === "caller" && !calls(recording.steps, link, source))
        throw new Error(t("The recorded call is no longer available."));
      await show(recording, link.relation === "caller" ? link.call : undefined);
    },
    host.matches,
    current,
  );
  // The editor in front, or what somebody selected in the Home view.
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
    return load(
      remote,
      { source, domain, key, id, home: remote.home },
      run,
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
      await show(recording, visit);
  }
  // One command with two names. A menu says what it does in fewer words.
  context.subscriptions.push(
    commands.registerCommand("spook.runHistory", history),
    commands.registerCommand("spook.showItemRuns", history),
  );
  return { open, choose, snapshot: show.snapshot };
}
