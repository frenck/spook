import { commands, window, type Uri, type ExtensionContext } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { Entity } from "../home/entities.ts";
import { entityRuns, type RunMatch } from "./run-matches.ts";
import { runTimestamp, runDuration, type RecordedVisit } from "./trace-data.ts";

const evidence = {
  target: "$(target) Action targeted entity",
  context: "$(link) Shares current state context",
  configured: "$(file-code) Target in YAML only",
};

function visitChoices(visits: RecordedVisit[]) {
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
  const digits = new Intl.NumberFormat(undefined, { minimumIntegerDigits: 3 });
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
      label: "Visit " + (index + 1) + " · " + stamp,
      description:
        total > 1
          ? path + " · Occurrence " + occurrence + " of " + total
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
    if (!remote.client.result.capabilities.includes("entity.runs"))
      throw new Error(
        "Update Spook in Home Assistant and reconnect to search recorded runs by entity.",
      );
    const result = await remote.client.request("spook/editor/entity_runs", {
      entity_id: id,
    });
    if (remote !== current()) return;
    const { matches, limited } = entityRuns(result);
    if (!matches.length) {
      void window.showInformationMessage(
        "No matching runs found for " +
          id +
          (limited ? " in the partial search." : " in retained traces.") +
          " Indirect targets may be missing.",
      );
      return;
    }
    const picked = await window.showQuickPick(
      matches.map((match) => {
        const name = nameOf?.(match.id);
        const count = match.visits?.length ?? 0;
        const description = [
          match.run.outcome,
          runDuration(match.run),
          count > 1 ? count + " visits" : undefined,
          match.visitsLimited ? "Partial visit history" : undefined,
          match.sharedContext ? "Shares current state context" : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
        return {
          label: evidence[match.evidence] + (name ? " · " + display(name) : ""),
          description,
          detail: match.id + " · " + runTimestamp(match.run),
          match,
        };
      }),
      {
        title: id + " · " + (limited ? "Partial results" : "Retained runs"),
        placeHolder:
          "Choose a run to inspect. A match does not confirm a state change.",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked || current() !== remote) return;
    const { match } = picked;
    const visits = match.visits;
    if (visits && visits.length > 1) {
      const choice = await window.showQuickPick(visitChoices(visits), {
        title: id + " · " + match.id,
        placeHolder: match.visitsLimited
          ? "Only the first " +
            visits.length +
            " visits are available. Choose one to inspect."
          : "Choose the recorded action to inspect.",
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
          throw new Error("Connect to the home that owns this draft first.");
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
              title: "Find recorded runs · " + remote.name,
              placeHolder: "Choose an entity by name or ID",
              matchOnDescription: true,
            },
          ));
        if (!entity || remote !== current()) return;
        await investigate(remote, entity.id);
      } catch (error) {
        if (current() === remote)
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : "Could not search recorded runs.",
          );
      }
    }),
  );
  return investigate;
}
