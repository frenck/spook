import {
  Range,
  Selection,
  window,
  workspace,
  type Uri,
  type TextEditor,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { parseDraft } from "./draft.ts";
import { prediction, triggerChoices, type Prediction } from "./dry-run.ts";
import type { Entity } from "./entities.ts";
import { traceAssumptions } from "./trace-assumptions.ts";
import type { Step } from "./trace-data.ts";
import { draftStep, traceRanges } from "./trace-paths.ts";

type Item = Prediction & {
  action?: "draft" | "run" | "add" | "edit" | "trigger";
  id?: string;
};

export function dryRunEditor(
  current: () => Remote | undefined,
  entities: () => Promise<Entity[]> | undefined,
) {
  return async function simulate(
    editor: TextEditor,
    source: {
      home: string;
      id: string;
      domain: "automation" | "script";
      steps?: Step[];
      source?: Uri;
    },
    inputs?: { assume: Record<string, string>; trigger?: number },
  ): Promise<void> {
    const remote = current();
    if (!remote || remote.home !== source.home)
      throw new Error("Connect to the original home to simulate this YAML.");
    if (!remote.client.result.capabilities.includes("dry.run"))
      throw new Error(
        "Update Spook in Home Assistant and reconnect to try a dry run.",
      );
    const doc = editor.document;
    const version = doc.version;
    const stale = () =>
      doc.isClosed ||
      doc.version !== version ||
      remote !== current() ||
      window.activeTextEditor !== editor;
    const text = doc.getText();
    const config = parseDraft(text, source.domain);
    const choices =
      source.domain === "automation" ? triggerChoices(config) : [];
    const fired = source.steps?.find((step) =>
      /^trigger\/\d+$/.test(step.path),
    );
    let trigger = choices.find(
      (choice) =>
        inputs?.trigger === choice.index ||
        fired?.path === "trigger/" + choice.index,
    );
    const choose = () =>
      window.showQuickPick(choices, {
        title: "Assume this trigger fired",
        matchOnDescription: true,
      });
    if (source.domain === "automation" && !trigger) {
      if (!choices.length)
        throw new Error(
          "No supported enabled trigger found in this automation.",
        );
      trigger = choices.length === 1 ? choices[0] : await choose();
      if (!trigger) return;
    }
    const recovered = source.steps
      ? traceAssumptions(config, source.steps)
      : {};
    const assume = { ...recovered, ...inputs?.assume };
    const draft =
      source.source &&
      workspace.textDocuments.find(
        (open) => open.uri.toString() === source.source?.toString(),
      );
    let result: ReturnType<typeof prediction> | undefined;
    while (!stale()) {
      const items: Item[] = [
        {
          label: result ? "$(refresh) Run again" : "$(beaker) Simulate",
          action: "run",
          description: trigger && trigger.label + " · " + trigger.description,
          detail:
            "No actions are sent. Unspecified states and attributes come from the connected home.",
        },
      ];
      if (result) items.push(...result.rows);
      if (draft && !draft.isClosed)
        items.push({
          label: "$(go-to-file) Try these assumptions on the draft",
          action: "draft",
        });

      for (const [id, state] of Object.entries(assume)) {
        items.push({
          label: id,
          description: state,
          detail: [
            state === recovered[id] ? "Recorded reading" : "Assumed state",
            result?.usage(id),
          ]
            .filter(Boolean)
            .join(" · "),
          action: "edit",
          id,
        });
      }
      items.push({ label: "$(add) Assume an entity state", action: "add" });
      if (choices.length > 1)
        items.push({ label: "$(zap) Change trigger", action: "trigger" });
      const item = await window.showQuickPick(items, {
        title:
          "Dry run · " +
          (source.steps ? "Recorded YAML" : "Draft") +
          " · " +
          (result?.title ?? source.id),
        placeHolder: result
          ? "Select a step to reveal its YAML or adjust an assumption"
          : "Review assumptions before simulating",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!item || stale()) return;
      if (item.action === "draft" && draft && !draft.isClosed) {
        if (
          trigger &&
          !draftStep(
            text,
            draft.getText(),
            source.domain,
            "trigger/" + trigger.index,
          )
        ) {
          void window.showInformationMessage(
            "The trigger changed or is ambiguous. Start a new dry run from the draft.",
          );
          continue;
        }
        const target = await window.showTextDocument(draft, { preview: false });
        return simulate(
          target,
          { home: source.home, id: source.id, domain: source.domain },
          { assume, trigger: trigger?.index },
        );
      }
      if (item.action === "run") {
        const answer = await remote.client.request("spook/editor/dry_run", {
          entity_id: source.id,
          config,
          assume,
          ...(trigger && { trigger: { index: trigger.index } }),
        });
        if (stale()) return;
        result = prediction(answer);
      } else if (item.action === "trigger") {
        const picked = await choose();
        if (picked) {
          trigger = picked;
          result = undefined;
        }
      } else if (item.action === "add" || item.action === "edit") {
        let id = item.id;
        if (!id) {
          const catalog = await entities();
          if (!catalog || stale()) return;
          const selected = await window.showQuickPick(
            catalog.map((entity) => ({
              label: entity.id,
              description: entity.name,
            })),
            { title: "Choose a state to assume", matchOnDescription: true },
          );
          if (!selected) continue;
          id = selected.label;
        }
        const state = await window.showInputBox({
          title: "Assume " + id,
          value: assume[id],
          prompt:
            "Enter a state such as on, off or 12. Clear to use the live state.",
        });
        if (state === undefined) continue;
        if (state === "") delete assume[id];
        else assume[id] = state;
        result = undefined;
      } else if (item.path) {
        const span = traceRanges(text, source.domain, [item.path]).get(
          item.path,
        );
        if (!span) {
          window.setStatusBarMessage(
            "Spook: No matching YAML for this step.",
            3500,
          );
          continue;
        }
        const start = doc.positionAt(span.start);
        editor.selection = new Selection(start, start);
        editor.revealRange(new Range(start, doc.positionAt(span.end)));
        return;
      }
    }
  };
}
