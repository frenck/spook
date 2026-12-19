import { commands, window, type Uri } from "vscode";
import type { Remote } from "../connection/session.ts";
import type { Entity } from "./entities.ts";
import { entityRuns } from "./entity-runs.ts";
import { runTimestamp, type Run, type RecordedVisit } from "./trace-data.ts";
import type { RunSource } from "./trace-viewer.ts";

const evidence = {
  target: "$(target) Action targeted entity",
  context: "$(link) Shares current state context",
  configured: "$(file-code) Target in YAML only",
};

type SourceUri = (
  home: string,
  ref: { kind: "automation" | "script"; id: string },
  key: string,
) => Promise<Uri>;

export function registerEntityInvestigation(
  current: () => Remote | undefined,
  entities: () => Promise<Entity[]> | undefined,
  draftHome: (uri: Uri) => string | undefined,
  sourceUri: SourceUri,
  open: (
    remote: Remote,
    target: RunSource,
    run: Run,
    visit?: RecordedVisit,
  ) => Promise<void>,
) {
  return commands.registerCommand("spook.entityRuns", async () => {
    const remote = current();
    if (!remote) return;
    try {
      if (!remote.client.result.capabilities.includes("entity.runs"))
        throw new Error(
          "Update Spook in Home Assistant and reconnect to search recorded runs by entity.",
        );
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
      const result = await remote.client.request("spook/editor/entity_runs", {
        entity_id: entity.id,
      });
      if (remote !== current()) return;
      const { matches, limited } = entityRuns(result);
      if (!matches.length) {
        void window.showInformationMessage(
          "No matching runs found for " +
            entity.id +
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
          title:
            entity.id + " · " + (limited ? "Partial results" : "Retained runs"),
          placeHolder:
            "Choose a run to inspect. A match does not confirm a state change.",
          matchOnDescription: true,
          matchOnDetail: true,
        },
      );
      if (!picked || current() !== remote) return;
      const { id, key, domain, run, visit } = picked.match;
      const source = await sourceUri(remote.home, { kind: domain, id }, key);
      if (remote === current())
        await open(
          remote,
          { home: remote.home, id, key, domain, source },
          run,
          visit,
        );
    } catch (error) {
      if (current() === remote)
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not search recorded runs.",
        );
    }
  });
}
