import {
  type CancellationToken,
  CancellationTokenSource,
  EventEmitter,
  type ExtensionContext,
  type TerminalDimensions,
  TerminalProfile,
  window,
  workspace,
} from "vscode";

import { plainLAN, studioHome } from "../../connection/home.ts";
import {
  homeName,
  homeNameAndAddress,
  onHomeNames,
} from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { openShell, terminals } from "./ingress.ts";

export function registerTerminal(
  context: ExtensionContext,
  current: () => Remote | undefined,
  startup?: () => Promise<unknown>,
) {
  const sessions = new Set<() => void>();
  let bound: Remote | undefined;
  function refresh(remote?: Remote) {
    if (remote === bound) return;
    bound = remote;
    for (const close of sessions) close();
  }
  context.subscriptions.push({ dispose: () => refresh() });
  // Use the PTY directly for explicit requests. VS Code may still be
  // discovering contributed profiles when a virtual workspace first opens.
  async function open() {
    const source = new CancellationTokenSource();
    try {
      const profile = await provide(source.token);
      if (profile && "pty" in profile.options)
        window.createTerminal(profile.options).show();
    } finally {
      source.dispose();
    }
  }

  return { refresh, provide, open };

  async function provide(token: CancellationToken) {
    if (!current() && workspace.isTrusted && !token.isCancellationRequested)
      await startup?.();
    if (token.isCancellationRequested) return;
    const remote = current();
    if (!remote || !workspace.isTrusted || remote.home === studioHome) {
      void window.showInformationMessage(
        t(
          "Connect to a Home Assistant OS instance in a trusted desktop window to open its terminal.",
        ),
      );
      return;
    }
    const valid = () =>
      workspace.isTrusted && current() === remote && bound === remote;
    function notice(...lines: string[]) {
      const output = new EventEmitter<string>();
      const exit = new EventEmitter<void>();
      function close() {
        sessions.delete(dismiss);
        output.dispose();
        exit.dispose();
      }
      function dismiss() {
        exit.fire();
        close();
      }
      return new TerminalProfile({
        name: "Home Assistant · Terminal unavailable",
        isTransient: true,
        pty: {
          onDidWrite: output.event,
          onDidClose: exit.event,
          open() {
            if (!valid()) return dismiss();
            sessions.add(dismiss);
            output.fire(
              [
                "Home Assistant",
                "",
                ...lines,
                "",
                t("Press Enter to close."),
                "",
              ].join("\r\n"),
            );
          },
          handleInput(data) {
            if (data === "\r" || data === "\n") dismiss();
          },
          close,
        },
      });
    }
    if (!remote.supervisor)
      return notice(
        t("This installation does not provide a Home Assistant terminal."),
        t(
          "The terminal requires Supervisor, which is unavailable on Home Assistant Container.",
        ),
        t(
          "You can still edit your configuration and managed items in VS Code.",
        ),
      );
    const stopped: string[] = [];
    const apps = await terminals(remote, stopped);
    if (!valid() || token.isCancellationRequested) return;
    if (!apps.length) {
      if (stopped.length)
        return notice(
          t("{0} is stopped.", stopped[0]),
          t(
            "Start it in Home Assistant under Settings > Apps, then reopen this terminal.",
          ),
        );
      return notice(
        t("No running terminal app is accessible to this account."),
        t(
          "In Home Assistant, open Settings > Apps. Install and start Advanced SSH & Web Terminal",
        ),
        t(
          "or Terminal & SSH. If one is already running, check your access to it.",
        ),
        "",
        t("Open Advanced SSH & Web Terminal in My Home Assistant:"),
        "https://my.home-assistant.io/redirect/supervisor_addon/?addon=a0d7b954_ssh&repository_url=https%3A%2F%2Fgithub.com%2Fhassio-addons%2Frepository",
      );
    }
    const options = apps.map(({ label }) => ({ label }));
    const selected =
      options.length === 1
        ? options[0]
        : await window.showQuickPick(
            options,
            { title: t("Choose a Home Assistant terminal") },
            token,
          );
    const app = selected && apps[options.indexOf(selected)];
    if (!app || !valid() || token.isCancellationRequested) return;
    const choice = t("Open Terminal");
    const warning = plainLAN(new URL(remote.address))
      ? t("This connection is unencrypted.") + " "
      : "";
    if (
      !(await window.showWarningMessage(
        t("Open {0} on {1}?", app.label, homeNameAndAddress(remote)),
        {
          modal: true,
          detail:
            warning +
            t(
              "This shell has the app’s permissions. Other users of the app’s web terminal can see and control the same session.",
            ),
        },
        choice,
      )) ||
      !valid() ||
      token.isCancellationRequested
    )
      return;

    const controller = new AbortController();
    const output = new EventEmitter<string>();
    const exit = new EventEmitter<void>();
    const renamed = new EventEmitter<string>();
    const title = () => "Home Assistant · " + homeName(remote);
    const names = onHomeNames(() => renamed.fire(title()));
    let shell: Awaited<ReturnType<typeof openShell>> | undefined;
    let dimensions: TerminalDimensions = { columns: 80, rows: 24 };
    function close(failed = false) {
      if (controller.signal.aborted) return;
      controller.abort();
      sessions.delete(close);
      if (failed)
        void window.showWarningMessage(
          t(
            "The Home Assistant terminal disconnected. Check the app and Ingress access before opening it again.",
          ),
        );
      exit.fire();
      names.dispose();
      renamed.dispose();
      output.dispose();
      exit.dispose();
    }
    return new TerminalProfile({
      name: title(),
      isTransient: true,
      pty: {
        onDidWrite: output.event,
        onDidClose: exit.event,
        onDidChangeName: renamed.event,
        open(initial) {
          if (!valid() || controller.signal.aborted) return close();
          sessions.add(close);
          if (initial) dimensions = initial;
          void openShell(
            remote,
            app,
            controller.signal,
            () => dimensions,
            (text) => {
              if (valid()) output.fire(text);
              else close();
            },
            close,
          ).then(
            (link) => {
              shell = link;
            },
            () => close(true),
          );
        },
        close: () => close(),
        handleInput(data) {
          if (valid()) shell?.input(data);
          else close();
        },
        setDimensions(next) {
          dimensions = next;
          if (valid()) shell?.resize();
          else close();
        },
      },
    });
  }
}
