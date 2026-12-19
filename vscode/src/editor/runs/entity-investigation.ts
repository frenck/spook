import { commands, window, type Uri, type ExtensionContext } from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { Entity } from "../home/entities.ts";
import { entityRuns, type RunMatch } from "./run-matches.ts";
import { runTimestamp, type RecordedVisit } from "./trace-data.ts";

const evidence = {
  target: "$(target) Action targeted entity",
  context: "$(link) Shares current state context",
  configured: "$(file-code) Target in YAML only",
};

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
      matches.map((match) => ({
        label: evidence[match.evidence],
        description: match.run.outcome,
        detail: match.id + " · " + runTimestamp(match.run),
        match,
      })),
      {
        title: id + " · " + (limited ? "Partial results" : "Retained runs"),
        placeHolder:
          "Choose a run to inspect. A match does not confirm a state change.",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked || current() !== remote) return;
    await open(remote, picked.match, picked.match.visit);
  }
  context.subscriptions.push(
    commands.registerCommand("spook.entityRuns", async () => {
      const remote = current();
      if (!remote) return;
      try {
        const editor = window.activeTextEditor;
        const doc = editor?.document;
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
              label: name || id,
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
