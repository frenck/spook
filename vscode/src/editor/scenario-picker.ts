import { window } from "vscode";
import type { Remote } from "../connection/session.ts";
import { describeExpectation, type Expectation } from "./dry-expectation.ts";
import { triggerFingerprints } from "./scenario-trigger.ts";
import {
  listScenarios,
  resolveTrigger,
  scenarios,
  type Scenario,
  type ScenarioDomain,
} from "./scenarios.ts";

type Document = { domain: ScenarioDomain; key: string; id: string };
type Check = {
  assume: Record<string, string>;
  trigger?: number;
  expect: Expectation;
};

function nameInput(name?: string) {
  return window.showInputBox({
    title: name ? "Rename scenario" : "Save scenario in Home Assistant",
    value: name,
    placeHolder: "Leave the hallway lights off in daylight",
    prompt:
      "The name, assumed states and expectation will be visible to administrators of this home.",
    validateInput: (text) =>
      !text.trim() || text.trim().length > 100
        ? "Use 1 to 100 characters."
        : undefined,
  });
}

export function scenarioPicker(
  remote: Remote,
  doc: Document,
  config: Record<string, unknown>,
  stale: () => boolean,
  refresh: () => void,
) {
  const { domain, key } = doc;
  async function save(check: Check, update?: Scenario) {
    let trigger: string | undefined;
    if (domain === "automation") {
      const fingerprints = await triggerFingerprints(config);
      trigger =
        check.trigger === undefined
          ? undefined
          : fingerprints.get(check.trigger);
      if (!trigger)
        throw new Error(
          "Choose a unique, enabled trigger before saving a scenario.",
        );
    }
    const name = update?.name ?? (await nameInput())?.trim();
    if (!name || stale()) return;
    const scenario = {
      name,
      assume: check.assume,
      expect: check.expect,
      ...(trigger && { trigger }),
    };
    await scenarios(
      remote,
      domain,
      key,
      update
        ? {
            operation: "update",
            scenario_id: update.id,
            revision: update.revision,
            scenario,
          }
        : { operation: "create", scenario },
    );
    refresh();
    window.setStatusBarMessage("$(check) Saved scenario · " + name, 4000);
  }

  async function browse(check?: Check) {
    const saved = await listScenarios(remote, domain, key);
    if (stale()) return;
    if (!saved.length) {
      void window.showInformationMessage(
        "No saved scenarios yet. Add an expectation to a dry run, then choose Save as New Scenario.",
      );
      return;
    }
    const picked = await window.showQuickPick(
      saved.map((scenario) => ({
        label: scenario.name,
        description: describeExpectation(scenario.expect),
        detail:
          Object.entries(scenario.assume)
            .map(([id, value]) => id + " = " + value)
            .join(" · ") || "Use current home states",
        scenario,
      })),
      {
        title: "Saved scenarios · " + doc.id,
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked || stale()) return;
    const { scenario } = picked;
    const choice = await window.showQuickPick(
      [
        { label: "$(folder-opened) Load into dry run", action: "load" },
        ...(check
          ? [{ label: "$(save) Replace with current check", action: "update" }]
          : []),
        { label: "$(edit) Rename scenario", action: "rename" },
        { label: "$(trash) Delete scenario", action: "delete" },
      ],
      { title: scenario.name },
    );
    if (!choice || stale()) return;
    const {
      id: scenario_id,
      revision,
      name,
      assume,
      expect,
      trigger,
    } = scenario;
    if (choice.action === "load")
      return {
        assume,
        expect,
        trigger: await resolveTrigger(config, scenario),
      };
    if (choice.action === "rename") {
      const next = (await nameInput(name))?.trim();
      if (!next || next === name || stale()) return;
      await scenarios(remote, domain, key, {
        operation: "update",
        scenario_id,
        revision,
        scenario: { name: next, assume, expect, trigger },
      });
    } else {
      const remove = choice.action === "delete";
      const confirmed = await window.showWarningMessage(
        remove
          ? "Delete “" + name + "” from " + remote.name + "?"
          : "Replace the saved assumptions and expectation for “" +
              name +
              "” on " +
              remote.name +
              "?",
        { modal: true },
        remove ? "Delete" : "Replace",
      );
      if (!confirmed || stale()) return;
      if (!remove && check) return save(check, scenario);
      if (!remove) return;
      await scenarios(remote, domain, key, {
        operation: "delete",
        scenario_id,
        revision,
      });
    }
    refresh();
  }
  return { save, browse };
}
