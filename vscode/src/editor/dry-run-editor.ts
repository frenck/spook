import {
  Range,
  Selection,
  window,
  workspace,
  type Uri,
  type TextEditor,
  type TextDocument,
} from "vscode";
import type { Remote } from "../connection/session.ts";
import { parseDraft } from "./draft.ts";
import { dryRunItems } from "./dry-run-menu.ts";
import { prediction, triggerChoices } from "./dry-run.ts";
import type { HomeData } from "./home-data.ts";
import type { Expectation } from "./dry-expectation.ts";
import { chooseExpectation } from "./expectation-picker.ts";
import { scenarioPicker } from "./scenario-picker.ts";
import { traceAssumptions } from "./trace-assumptions.ts";
import type { Step } from "./trace-data.ts";
import { draftStep, traceRanges } from "./trace-paths.ts";

type Inputs = {
  assume: Record<string, string>;
  trigger?: number;
  expect?: Expectation;
};

export function dryRunEditor(
  current: () => Remote | undefined,
  data: () => HomeData | undefined,
  refresh: () => void,
) {
  const sessions = new WeakMap<
    Remote,
    WeakMap<TextDocument, { inputs: Inputs; triggers: string | undefined }>
  >();

  return async function simulate(
    editor: TextEditor,
    source: {
      home: string;
      key: string;
      id: string;
      domain: "automation" | "script";
      steps?: Step[];
      source?: Uri;
    },
    inputs?: Inputs,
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
    const home = data();
    if (!home) return;
    const supportsChecks =
      remote.client.result.capabilities.includes("dry.expect");
    const saved =
      supportsChecks &&
      remote.client.result.capabilities.includes("dry.scenarios")
        ? scenarioPicker(remote, source, config, stale, refresh)
        : undefined;
    let sessionsForHome = sessions.get(remote);
    if (!sessionsForHome) {
      sessionsForHome = new WeakMap();
      sessions.set(remote, sessionsForHome);
    }
    const triggers = JSON.stringify(config.triggers ?? config.trigger);
    const previous = sessionsForHome.get(doc);
    if (!inputs && previous) {
      if (previous.triggers === triggers) inputs = previous.inputs;
      else {
        sessionsForHome.delete(doc);
        void window.showInformationMessage(
          "The triggers changed. Set up a new dry run for this draft.",
        );
      }
    }
    let expect = inputs?.expect;
    const choices =
      source.domain === "automation" ? triggerChoices(config) : [];
    const fired = source.steps?.find((step) =>
      /^trigger\/\d+$/.test(step.path),
    );
    const initialTrigger =
      inputs?.trigger ??
      (fired ? Number(fired.path.slice("trigger/".length)) : undefined);
    let trigger = choices.find((choice) => choice.index === initialTrigger);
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
    const assume = { ...(inputs?.assume ?? recovered) };
    const draft =
      source.source &&
      workspace.textDocuments.find(
        (open) => open.uri.toString() === source.source?.toString(),
      );
    let result: ReturnType<typeof prediction> | undefined;
    while (!stale()) {
      if (expect)
        sessionsForHome.set(doc, {
          inputs: { assume, trigger: trigger?.index, expect },
          triggers,
        });
      else sessionsForHome.delete(doc);
      const items = dryRunItems({
        expect,
        trigger,
        multipleTriggers: choices.length > 1,
        result,
        hasDraft: !!draft && !draft.isClosed,
        supportsChecks,
        saved: !!saved,
        assume,
        recovered,
      });
      const item = await window.showQuickPick(items, {
        title:
          "Dry run · " +
          (source.steps ? "Recorded YAML" : "Draft") +
          " · " +
          (result?.check ? source.id : (result?.title ?? source.id)),
        placeHolder: result
          ? "Select a step to reveal its YAML or adjust an assumption"
          : "Review assumptions before simulating",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!item || stale()) return;
      if (saved && (item.action === "browse" || item.action === "save")) {
        const check = expect
          ? { assume, trigger: trigger?.index, expect }
          : undefined;
        if (item.action === "save" && check) await saved.save(check);
        else {
          const loaded = await saved.browse(check);
          if (loaded && !stale()) return simulate(editor, source, loaded);
        }
        continue;
      }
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
        if (sessionsForHome.has(draft)) {
          const replace = await window.showWarningMessage(
            "Replace the draft’s existing check and assumptions with this dry run?",
            "Replace",
          );
          if (!replace || stale() || draft.isClosed) continue;
        }
        const draftVersion = draft.version;
        const target = await window.showTextDocument(draft, { preview: false });
        if (remote !== current() || draft.version !== draftVersion) return;
        return simulate(
          target,
          {
            home: source.home,
            id: source.id,
            domain: source.domain,
            key: source.key,
          },
          { assume, trigger: trigger?.index, expect },
        );
      }
      if (item.action === "expect") {
        const choice = await chooseExpectation(
          home,
          result?.examples ?? [],
          expect,
        );
        if (choice !== undefined) {
          expect = choice ?? undefined;
          if (result) result.check = undefined;
        }
      } else if (item.action === "run") {
        const answer = await remote.client.request("spook/editor/dry_run", {
          entity_id: source.id,
          config,
          assume,
          ...(expect && { expect }),
          ...(trigger && { trigger: { index: trigger.index } }),
        });
        if (stale()) return;
        result = prediction(answer, !!expect);
      } else if (item.action === "trigger") {
        const picked = await choose();
        if (picked) {
          trigger = picked;
          result = undefined;
        }
      } else if (item.action === "add" || item.action === "edit") {
        let id = item.id;
        if (!id) {
          const catalog = await home.entities();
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
