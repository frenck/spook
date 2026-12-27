import { window, workspace } from "vscode";

import { t } from "../i18n.ts";
import type { EditorClient } from "../protocol/client.ts";
import {
  configure,
  type FlowRequest,
} from "../protocol/onboarding/config-flow.ts";
import { install, lookup } from "../protocol/onboarding/marketplace.ts";
import { type SetupHandler, setupIssue } from "../protocol/setup.ts";
import { answerLost } from "../protocol/values.ts";
import { type Address, displayName, studioHome } from "./home.ts";

// The home of the app has no address to show, so its own name has to do.
async function destination(address: Address, request: EditorClient["request"]) {
  if (address !== studioHome) return address;
  const config = await request<{ location_name?: unknown }>("get_config").catch(
    () => undefined,
  );
  return displayName(config?.location_name, "Home Assistant");
}

export function setup(
  address: Address,
  flow: FlowRequest | undefined,
  version: string,
  signal: AbortSignal,
): SetupHandler {
  const tried = new Set<string>();
  const stopped = () => signal.aborted || !workspace.isTrusted;
  const manual = { title: t("Continue in Home Assistant") };

  return async ({ issue }, request, homeassistant) => {
    if (stopped()) return "cancel";
    if ((issue !== "missing" && issue !== "unconfigured") || tried.has(issue))
      return "manual";
    tried.add(issue);

    let guided = false;
    async function approve(action: string, detail: string) {
      const place = await destination(address, request);
      if (stopped()) return false;
      const approveAction = { title: action };
      const choice = await window.showWarningMessage(
        t("{0} on {1}?", action, place),
        { modal: true, detail },
        approveAction,
        manual,
      );
      guided = choice === manual;
      return !stopped() && choice === approveAction;
    }

    try {
      if (issue === "unconfigured") {
        if (!flow) return "manual";
        const result = await configure(
          flow,
          () =>
            approve(
              t("Set Up Spook"),
              t(
                "Spook is a custom integration outside Home Assistant Core. It checks automations, scripts and dashboards for missing references, reports issues under Repairs and adds actions, triggers, conditions and helpers.",
              ),
            ),
          signal,
        );
        if (stopped()) return "cancel";
        if (result === "created") return "retry";
        if (guided) return "manual";
        if (result === "cancelled") return "cancel";
        // Home Assistant also refuses when somebody did it there meanwhile.
        const now = await setupIssue(request);
        return now?.issue === "unconfigured" ? "manual" : "retry";
      }

      // Every app is the same user to Home Assistant. Accepting what the
      // Marketplace says about custom integrations is up to a person.
      if (address === studioHome) return "manual";

      // Cancellation during a Marketplace read must also prevent the next write.
      const guarded: EditorClient["request"] = (type, fields) => {
        if (stopped()) throw new Error(t("Setup cancelled."));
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
          t("Install Spook"),
          t(
            "Install frenck/spook {0} from the Marketplace for Home Assistant {1}? This custom integration runs with Home Assistant’s permissions. You’ll confirm setup separately. If a restart is needed, you decide when.",
            offer.version,
            homeassistant,
          ),
        ))
      )
        return !stopped() && guided ? "manual" : "cancel";

      if ((await setupIssue(guarded))?.issue !== "missing") return "manual";
      if (!(await noEntries())) return stopped() ? "cancel" : "manual";
      await install(guarded, offer);
      return stopped() ? "cancel" : "retry";
    } catch (error) {
      if (stopped()) return "cancel";
      // Home Assistant can restart right after a step, and nobody can go on
      // there until it is back. Not every connection notices that it is gone.
      if (answerLost(error)) throw error;
      return "manual";
    }
  };
}
