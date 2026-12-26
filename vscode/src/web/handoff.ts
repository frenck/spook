import { type ExtensionContext, window } from "vscode";

import {
  type OpenSaved,
  type OpenTemplate,
  redeem,
} from "../connection/handoff.ts";
import { studioHome } from "../connection/home.ts";
import type { Remote } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { can } from "../protocol/capabilities.ts";
import { mapping } from "../protocol/values.ts";

// Studio Code Server connects as the Supervisor, so Home Assistant has another
// way to hand it something.
const receives = (remote: Remote) =>
  remote.home === studioHome
    ? can(remote, "editor.studio_handoff")
    : can(remote, "editor.web_handoff") && can(remote, "editor.handoff");

// Web tabs receive a ticket over their existing authenticated socket. The
// window code distinguishes recipients and grants no access by itself.
export function registerWebHandoff(
  context: ExtensionContext,
  current: () => Remote | undefined,
  open: OpenSaved,
  openTemplate: OpenTemplate,
) {
  const status = window.createStatusBarItem();
  status.name = t("Spook web window");
  status.tooltip = t(
    "Choose this window in Home Assistant’s Open in VS Code dialog.",
  );
  let connected: Remote | undefined;
  let generation = 0;
  let stop: (() => void) | undefined;

  function update(remote?: Remote) {
    if (remote === connected) return;
    const session = ++generation;
    connected = remote;
    status.hide();
    stop?.();
    stop = undefined;
    if (!remote || !receives(remote)) return;
    const active = () => generation === session && current() === remote;
    let ready = false;
    void remote.client
      .subscribe("spook/editor/web_listen", {}, (event) => {
        if (!active() || !mapping(event)) return;
        if (event.not_loaded === true) {
          ready = false;
          status.hide();
          return;
        }
        if (
          typeof event.session === "string" &&
          /^[0-9a-f]{12}$/.test(event.session)
        ) {
          ready = true;
          status.text = "$(browser) " + event.session;
          status.show();
        } else if (ready && typeof event.ticket === "string") {
          void redeem(remote, event.ticket, active, open, openTemplate);
        }
      })
      .then((unsubscribe) => {
        if (active()) stop = unsubscribe;
        else unsubscribe();
      })
      .catch(() => {
        if (active()) {
          ready = false;
          status.hide();
        }
      });
  }

  context.subscriptions.push({
    dispose() {
      update();
      status.dispose();
    },
  });
  return update;
}
