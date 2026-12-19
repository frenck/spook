import { editorError } from "../../protocol/client.ts";
import { homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import type { RestartOutcome } from "./reconnection.ts";
import type { ReloadTarget } from "./reloads.ts";

export type Operation = "check" | "reload" | "restart";

export interface Confirmation {
  message: string;
  detail: string;
  action: string;
}

export interface Notice {
  level: "info" | "warning" | "error";
  message: string;
}

// Always name the home by what the person sees in Home Assistant and where
// it lives. Two homes can share a name.
export function homeLabel(remote: Remote) {
  return `${remote.name} · ${homeHost(remote.home)}`;
}

function unsavedNote(unsaved: number) {
  if (unsaved === 0)
    return "Local drafts and unsaved edits in VS Code are not part of it.";
  const editors = unsaved === 1 ? "1 editor has" : `${unsaved} editors have`;
  return `${editors} unsaved changes. Those, and local drafts, are not part of it.`;
}

export function checkStarted(remote: Remote) {
  return `Checking the configuration saved on ${remote.name}…`;
}

export function checkPassed(remote: Remote, unsaved: number): Notice {
  return {
    level: "info",
    message: `The configuration saved on ${homeLabel(remote)} is valid. ${unsavedNote(unsaved)}`,
  };
}

export function reloadConfirmation(
  remote: Remote,
  target: ReloadTarget,
): Confirmation {
  const lines = [
    homeLabel(remote),
    `Reloads: ${target.scope}`,
    "Home Assistant replaces what is loaded with what is saved on its server. Local drafts and unsaved edits are not part of it.",
  ];

  if (target.broad)
    lines.push(
      "This is wider than saving one item. Home Assistant checks the configuration first and reloads nothing when it is not valid. Entities of the reloaded integrations can be briefly unavailable.",
    );

  return {
    message: `Reload ${target.label.toLowerCase()} on ${remote.name}?`,
    detail: lines.join("\n\n"),
    action: "Reload",
  };
}

export function reloadStarted(remote: Remote, target: ReloadTarget) {
  return `Reloading ${target.label.toLowerCase()} on ${remote.name}…`;
}

// Home Assistant answers a reload when it is done. It does not fail the call
// for a file it could not load, it logs that instead.
export function reloadDone(remote: Remote, target: ReloadTarget): Notice {
  return {
    level: "info",
    message: `Home Assistant finished reloading ${target.label.toLowerCase()} on ${remote.name}. Problems in the files are logged, not reported here. Check the logs if something is missing.`,
  };
}

export function restartConfirmation(
  remote: Remote,
  unsaved: number,
): Confirmation {
  return {
    message: `Restart Home Assistant on ${remote.name}?`,
    detail: [
      homeLabel(remote),
      "This restarts the Home Assistant process. It does not reboot the host.",
      "Home Assistant stops completely and starts again. Automations, scripts, dashboards and every integration are unavailable until it is back, often for a few minutes.",
      "Home Assistant checks the saved configuration first and keeps running when it is not valid.",
      `VS Code reconnects when the home is back. ${unsavedNote(unsaved)}`,
    ].join("\n\n"),
    action: "Restart Home Assistant",
  };
}

export function restartStarted(remote: Remote) {
  return `Asking ${remote.name} to restart…`;
}

export function restartWaiting(remote: Remote, acknowledged: boolean) {
  return acknowledged
    ? `Restart accepted. Waiting for ${remote.name} to come back…`
    : `Restart unconfirmed. Waiting for ${remote.name} to reconnect…`;
}

// `acknowledged` is false when the connection dropped before Home Assistant
// answered. A reconnect then proves nothing about a restart.
export function restartOutcome(
  outcome: RestartOutcome,
  remote: Remote,
  acknowledged: boolean,
): Notice {
  const home = remote.name;

  switch (outcome) {
    case "reconnected":
      return acknowledged
        ? {
            level: "info",
            message: `Home Assistant on ${home} restarted and VS Code is connected again.`,
          }
        : {
            level: "warning",
            message: `VS Code is connected to ${home} again, but Home Assistant never confirmed the restart. Check whether it restarted.`,
          };
    case "other-home":
      return {
        level: "warning",
        message: `Stopped waiting: VS Code is connected to another home now. ${home} was asked to restart.`,
      };
    case "never-stopped":
      return {
        level: "warning",
        message: acknowledged
          ? `${home} accepted the restart, but the connection stayed open. Check whether it restarted.`
          : `${home} never confirmed the restart and the connection stayed open. Check whether it restarted.`,
      };
    case "not-back":
      return {
        level: "warning",
        message: `${home} has not come back yet. It may still be starting. Connect again from Spook when it is up, or check the host.`,
      };
    case "cancelled":
      return {
        level: "info",
        message: `Stopped waiting. ${home} was asked to restart and may still be restarting.`,
      };
  }
}

export function homeChanged() {
  return "VS Code is connected to a different home now. Nothing was changed.";
}

export function noHome() {
  return "Connect to a Home Assistant home first.";
}

export function noReloads(remote: Remote) {
  return `${remote.name} does not offer any reload.`;
}

export function errorCode(error: unknown) {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : undefined;
}

// The connection reports only a code for a failed call, never Home
// Assistant's own words. For `error` this says what that means for the
// operation, and where the details are.
const refused: Record<Operation, string> = {
  check:
    "Home Assistant reports that the saved configuration is not valid, or it could not finish the check. The details are in its logs.",
  reload:
    "Home Assistant could not finish the reload. For a wide reload it checks the configuration first and does nothing when it is not valid. Some parts may have reloaded. The details are in its logs.",
  restart:
    "Home Assistant did not restart and is still running. Its configuration is not valid, or a database upgrade is in progress. The details are in its logs.",
};

const unknownOutcome: Record<Operation, string> = {
  check: "The connection dropped before Home Assistant answered.",
  reload:
    "The connection dropped before Home Assistant answered. The reload may or may not have finished.",
  restart:
    "The connection dropped before Home Assistant answered. It may be restarting.",
};

export function failure(
  operation: Operation,
  error: unknown,
  remote: Remote,
): Notice {
  const code = errorCode(error);
  const home = remote.name;

  let message: string;
  if (code === "error" || (operation === "check" && code === "invalid_config"))
    message = refused[operation];
  else if (code === "not_found" && operation === "reload")
    message = "Home Assistant no longer offers this reload.";
  else if (code === "disconnected" || code === "timeout")
    message = `${unknownOutcome[operation]} Reconnect and check the logs.`;
  else if (operation === "check")
    message = editorError(code ?? "error").message;
  else if (error instanceof Error) message = error.message;
  else message = "Home Assistant could not complete the request.";

  return { level: "error", message: `${home}: ${message}` };
}
