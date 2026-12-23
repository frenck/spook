import { t } from "../../i18n.ts";
import { editorError } from "../../protocol/client.ts";
import { awayState, type Away } from "../../connection/away.ts";
import { homeHost } from "../../connection/home.ts";
import { resumable } from "../../connection/reconnect.ts";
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
    return t("Local drafts and unsaved edits in VS Code are not part of it.");
  return unsaved === 1
    ? t(
        "1 editor has unsaved changes. Those, and local drafts, are not part of it.",
      )
    : t(
        "{0} editors have unsaved changes. Those, and local drafts, are not part of it.",
        unsaved,
      );
}

export function checkStarted(remote: Remote) {
  return t("Checking the configuration saved on {0}…", remote.name);
}

export function checkPassed(remote: Remote, unsaved: number): Notice {
  return {
    level: "info",
    message: t(
      "The configuration saved on {0} is valid. {1}",
      homeLabel(remote),
      unsavedNote(unsaved),
    ),
  };
}

export function checkCancelled(remote: Remote): Notice {
  return {
    level: "info",
    message: t(
      "Stopped waiting. {0} may still finish checking its configuration.",
      remote.name,
    ),
  };
}

export function reloadConfirmation(
  remote: Remote,
  target: ReloadTarget,
): Confirmation {
  const lines = [
    homeLabel(remote),
    t("Reloads: {0}", target.scope),
    t(
      "Home Assistant replaces what is loaded with what is saved on its server. Local drafts and unsaved edits are not part of it.",
    ),
  ];

  if (target.broad)
    lines.push(
      t(
        "This is wider than saving one item. Home Assistant checks the configuration first and reloads nothing when it is not valid. Entities of the reloaded integrations can be briefly unavailable.",
      ),
    );

  return {
    message: t("Reload {0} on {1}?", target.label.toLowerCase(), remote.name),
    detail: lines.join("\n\n"),
    action: t("Reload"),
  };
}

export function reloadStarted(remote: Remote, target: ReloadTarget) {
  return t("Reloading {0} on {1}…", target.label.toLowerCase(), remote.name);
}

// Home Assistant answers a reload when it is done. It does not fail the call
// for a file it could not load, it logs that instead.
export function reloadDone(remote: Remote, target: ReloadTarget): Notice {
  return {
    level: "info",
    message: t(
      "Home Assistant finished reloading {0} on {1}. Problems in the files are logged, not reported here. Check the logs if something is missing.",
      target.label.toLowerCase(),
      remote.name,
    ),
  };
}

export function reloadCancelled(remote: Remote, target: ReloadTarget): Notice {
  return {
    level: "info",
    message: t(
      "Stopped waiting. {0} was asked to reload {1} and may still finish.",
      remote.name,
      target.label.toLowerCase(),
    ),
  };
}

export function restartConfirmation(
  remote: Remote,
  unsaved: number,
): Confirmation {
  return {
    message: t("Restart Home Assistant on {0}?", remote.name),
    detail: [
      homeLabel(remote),
      t(
        "This restarts the Home Assistant process. It does not reboot the host.",
      ),
      t(
        "Home Assistant stops completely and starts again. Automations, scripts, dashboards and every integration are unavailable until it is back, often for a few minutes.",
      ),
      t(
        "Home Assistant checks the saved configuration first and keeps running when it is not valid.",
      ),
      [
        resumable(remote.home)
          ? t("VS Code reconnects when the home is back.")
          : t("Connect again yourself when the home is back."),
        unsavedNote(unsaved),
      ].join(" "),
    ].join("\n\n"),
    action: t("Restart Home Assistant"),
  };
}

export function restartStarted(remote: Remote) {
  return t("Asking {0} to restart…", remote.name);
}

export function restartWaiting(remote: Remote, acknowledged: boolean) {
  return acknowledged
    ? t("Restart accepted. Waiting for {0} to come back…", remote.name)
    : t("Restart unconfirmed. Waiting for {0} to reconnect…", remote.name);
}

// The last part of a restart, as it really goes.
export function restartReturning(
  remote: Remote,
  away: Away | undefined,
  live: Remote | undefined,
) {
  if (live)
    return live.starting ? t("{0} is starting", remote.name) : undefined;
  return away ? awayState(away) : undefined;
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
            message: t(
              "Home Assistant on {0} restarted and VS Code is connected again.",
              home,
            ),
          }
        : {
            level: "warning",
            message: t(
              "VS Code is connected to {0} again, but Home Assistant never confirmed the restart. Check whether it restarted.",
              home,
            ),
          };
    case "other-home":
      return {
        level: "warning",
        message: t(
          "Stopped waiting: VS Code is connected to another home now. {0} was asked to restart.",
          home,
        ),
      };
    case "never-stopped":
      return {
        level: "warning",
        message: acknowledged
          ? t(
              "{0} accepted the restart, but the connection stayed open. Check whether it restarted.",
              home,
            )
          : t(
              "{0} never confirmed the restart and the connection stayed open. Check whether it restarted.",
              home,
            ),
      };
    case "still-starting":
      return {
        level: "warning",
        message: t(
          "{0} answers again, but it is still starting. Some integrations may be missing until it is done.",
          home,
        ),
      };
    case "not-back":
      return {
        level: "warning",
        message: t(
          "{0} has not come back yet. Spook keeps trying. Check the host if this takes too long.",
          home,
        ),
      };
    case "stopped-trying":
      return {
        level: "warning",
        message: t(
          "{0} is not connected. Connect again from Spook when it is back.",
          home,
        ),
      };
    case "cancelled":
      return {
        level: "info",
        message: t(
          "Stopped waiting. {0} was asked to restart and may still be restarting.",
          home,
        ),
      };
  }
}

export function homeChanged() {
  return t(
    "VS Code is connected to a different home now. Nothing was changed.",
  );
}

export function noHome() {
  return t("Connect to a Home Assistant home first.");
}

export function noReloads(remote: Remote) {
  return t("{0} does not offer any reload.", remote.name);
}

export function errorCode(error: unknown) {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : undefined;
}

// The connection reports only a code for a failed call, never Home
// Assistant's own words. For `error` this says what that means for the
// operation, and where the details are.
const refused: Record<Operation, () => string> = {
  check: () =>
    t(
      "Home Assistant reports that the saved configuration is not valid, or it could not finish the check. The details are in its logs.",
    ),
  reload: () =>
    t(
      "Home Assistant could not finish the reload. For a wide reload it checks the configuration first and does nothing when it is not valid. Some parts may have reloaded. The details are in its logs.",
    ),
  restart: () =>
    t(
      "Home Assistant did not restart and is still running. Its configuration is not valid, or a database upgrade is in progress. The details are in its logs.",
    ),
};

const unknownOutcome: Record<Operation, () => string> = {
  check: () => t("The connection dropped before Home Assistant answered."),
  reload: () =>
    t(
      "The connection dropped before Home Assistant answered. The reload may or may not have finished.",
    ),
  restart: () =>
    t(
      "The connection dropped before Home Assistant answered. It may be restarting.",
    ),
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
    message = refused[operation]();
  else if (code === "not_found" && operation === "reload")
    message = t("Home Assistant no longer offers this reload.");
  else if (code === "disconnected" || code === "timeout")
    message = t(
      "{0} Reconnect and check the logs.",
      unknownOutcome[operation](),
    );
  else if (operation === "check")
    message = editorError(code ?? "error").message;
  else if (error instanceof Error) message = error.message;
  else message = t("Home Assistant could not complete the request.");

  return { level: "error", message: `${home}: ${message}` };
}
