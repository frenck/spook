import { commands, type ExtensionContext, type Uri, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { locale, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Entity } from "../home/entities.ts";
import { type HomeClock, homeFormat } from "../home-time.ts";
import { showFailure } from "../open-update.ts";
import { requireSpook } from "../too-old.ts";
import { type EntityMatch, entityRuns, type RunMatch } from "./run-matches.ts";
import { type RecordedVisit, runDuration, runTimestamp } from "./trace-data.ts";

function evidence(kind: EntityMatch["evidence"]) {
  switch (kind) {
    case "target":
      return "$(target) " + t("Action targeted entity");
    case "context":
      return "$(link) " + t("Shares current state context");
    case "configured":
      return "$(file-code) " + t("Target in YAML only");
  }
}

function visitChoices(home: HomeClock, visits: RecordedVisit[]) {
  const clock = homeFormat(home, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
  const digits = new Intl.NumberFormat(locale, { minimumIntegerDigits: 3 });
  const totals = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const { path } of visits) totals.set(path, (totals.get(path) ?? 0) + 1);
  return visits.map((visit, index) => {
    const { path, time } = visit;
    const occurrence = (seen.get(path) ?? 0) + 1;
    seen.set(path, occurrence);
    const total = totals.get(path)!;
    // Intl formats milliseconds. Keep Home Assistant's remaining three
    // digits next to them, before any localized day period.
    const ms = Math.floor(time);
    const micros = Math.round((time - ms) * 1000);
    const stamp = clock
      .formatToParts(ms)
      .map(({ type, value }) =>
        type === "fractionalSecond" && micros
          ? value + digits.format(micros)
          : value,
      )
      .join("");
    return {
      label: t("Visit {0}", index + 1) + " · " + stamp,
      description:
        total > 1
          ? path + " · " + t("Occurrence {0} of {1}", occurrence, total)
          : path,
      visit,
    };
  });
}

export function registerEntityInvestigation(
  context: ExtensionContext,
  current: () => Remote | undefined,
  entities: () => Promise<Entity[]> | undefined,
  draftHome: (uri: Uri) => string | undefined,

  open: (
    remote: Remote,
    target: RunMatch,
    visit?: RecordedVisit,
  ) => Promise<void>,
  selected?: (node: unknown) => string | undefined,
  nameOf?: (id: string) => string | undefined,
) {
  async function investigate(remote: Remote, id: string) {
    if (remote !== current()) return;
    requireSpook(remote, "entity.runs", "entityRuns");
    const result = await remote.client.request("spook/editor/entity_runs", {
      entity_id: id,
    });
    if (remote !== current()) return;
    const { matches, limited } = entityRuns(result);
    if (!matches.length) {
      void window.showInformationMessage(
        limited
          ? t(
              "No matching runs found for {0} in the partial search. Indirect targets may be missing.",
              id,
            )
          : t(
              "No matching runs found for {0} in retained traces. Indirect targets may be missing.",
              id,
            ),
      );
      return;
    }
    const picked = await window.showQuickPick(
      matches.map((match) => {
        const name = nameOf?.(match.id);
        const count = match.visits?.length ?? 0;
        const description = [
          t(match.run.outcome),
          runDuration(match.run),
          count > 1 ? t("{0} visits", count.toLocaleString(locale)) : undefined,
          match.visitsLimited ? t("Partial visit history") : undefined,
          match.sharedContext ? t("Shares current state context") : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          label: evidence(match.evidence) + (name ? " · " + display(name) : ""),
          description,
          detail: match.id + " · " + runTimestamp(remote, match.run),
          match,
        };
      }),
      {
        title:
          id + " · " + (limited ? t("Partial results") : t("Retained runs")),
        placeHolder: t(
          "Choose a run to inspect. A match does not confirm a state change.",
        ),
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked || current() !== remote) return;
    const { match } = picked;
    const visits = match.visits;
    if (visits && visits.length > 1) {
      const choice = await window.showQuickPick(visitChoices(remote, visits), {
        title: id + " · " + match.id,
        placeHolder: match.visitsLimited
          ? t(
              "Only the first {0} visits are available. Choose one to inspect.",
              visits.length.toLocaleString(locale),
            )
          : t("Choose the recorded action to inspect."),
        matchOnDescription: true,
      });
      if (!choice || current() !== remote) return;
      return open(remote, match, choice.visit);
    }
    await open(remote, match, visits?.[0] ?? match.visit);
  }
  context.subscriptions.push(
    commands.registerCommand("spook.entityRuns", async (node?: unknown) => {
      const remote = current();
      if (!remote) return;
      try {
        // The editor context menu can pass its resource URI. A stale tree
        // selection must never fall back to the current editor.
        const editor = window.activeTextEditor;
        const doc = editor?.document;
        if (
          node !== undefined &&
          !(
            doc &&
            typeof node === "object" &&
            node &&
            "scheme" in node &&
            node.toString() === doc.uri.toString()
          )
        ) {
          const id = selected?.(node);
          if (id) await investigate(remote, id);
          return;
        }
        const home = doc && draftHome(doc.uri);
        if (home && home !== remote.home)
          throw new Error(t("Connect to the home that owns this draft first."));
        const range =
          home &&
          editor &&
          editor.document.getWordRangeAtPosition(
            editor.selection.active,
            /[a-z0-9_]+\.[a-z0-9_]+/,
          );
        const candidate = range && doc?.getText(range);
        const catalog = await entities();
        if (!catalog || remote !== current()) return;
        const entity =
          catalog.find((item) => item.id === candidate) ??
          (await window.showQuickPick(
            catalog.map(({ id, name }) => ({
              id,
              label: name ? display(name) : id,
              description: name ? id : undefined,
            })),
            {
              title:
                t("Find runs that used an entity") + " · " + homeName(remote),
              placeHolder: t("Choose an entity by name or ID"),
              matchOnDescription: true,
            },
          ));
        if (!entity || remote !== current()) return;
        await investigate(remote, entity.id);
      } catch (error) {
        if (current() === remote)
          showFailure(error, t("Could not search recorded runs."));
      }
    }),
  );
  return investigate;
}
