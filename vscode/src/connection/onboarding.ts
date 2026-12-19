import { window, workspace } from "vscode";
import type { EditorClient } from "../protocol/client.ts";
import { configure } from "../protocol/onboarding/config-flow.ts";
import { install, lookup } from "../protocol/onboarding/marketplace.ts";
import {
  diagnoseSetup,
  SetupRequired,
  type SetupHandler,
} from "../protocol/setup.ts";
import { homeURL, studioHome } from "./home.ts";

export function setup(
  home: string,
  token: string,
  version: string,
  signal: AbortSignal,
): SetupHandler {
  const tried = new Set<string>();
  const stopped = () => signal.aborted || !workspace.isTrusted;
  const manual = "Continue in Home Assistant";

  return async ({ issue }, request, homeassistant) => {
    if (stopped()) return "cancel";
    if (
      home === studioHome ||
      !token ||
      (issue !== "missing" && issue !== "unconfigured") ||
      tried.has(issue)
    )
      return "manual";
    tried.add(issue);

    let guided = false;
    async function approve(action: string, detail: string) {
      if (stopped()) return false;
      const choice = await window.showWarningMessage(
        `${action} on ${homeURL(home)}?`,
        { modal: true, detail },
        action,
        manual,
      );
      guided = choice === manual;
      return !stopped() && choice === action;
    }

    try {
      if (issue === "unconfigured") {
        const result = await configure(
          home,
          token,
          () =>
            approve(
              "Set Up Spook",
              "Spook is a custom integration outside Home Assistant Core. It checks automations, scripts and dashboards for missing references, reports issues under Repairs and adds actions, triggers, conditions and helpers.",
            ),
          signal,
        );
        if (stopped()) return "cancel";
        if (result === "created") return "retry";
        return guided || result === "manual" ? "manual" : "cancel";
      }

      // Cancellation during a Marketplace read must also prevent the next write.
      const guarded: EditorClient["request"] = (type, fields) => {
        if (stopped()) throw new Error("Setup cancelled.");
        return request(type, fields);
      };
      // An absent manifest can still leave saved or disabled entries behind.
      async function noEntries() {
        const entries = await guarded("config_entries/get", {
          domain: "spook",
        });
        return Array.isArray(entries) && !entries.length;
      }
      if (!(await noEntries())) return stopped() ? "cancel" : "manual";
      const offer = await lookup(guarded, homeassistant, version);
      if (stopped()) return "cancel";
      if (!offer) return "manual";
      if (
        !(await approve(
          "Install Spook",
          `Install frenck/spook ${offer.version} from the Marketplace for Home Assistant ${homeassistant}? This custom integration runs with Home Assistant’s permissions. You’ll confirm setup separately. If a restart is needed, you decide when.`,
        ))
      )
        return !stopped() && guided ? "manual" : "cancel";

      try {
        await diagnoseSetup(guarded);
        return "manual";
      } catch (error) {
        if (!(error instanceof SetupRequired && error.issue === "missing"))
          throw error;
      }
      if (!(await noEntries())) return stopped() ? "cancel" : "manual";
      await install(guarded, offer);
      return stopped() ? "cancel" : "retry";
    } catch {
      return stopped() ? "cancel" : "manual";
    }
  };
}
