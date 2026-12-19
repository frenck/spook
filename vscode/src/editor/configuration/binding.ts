import {
  commands,
  languages,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { openCommand } from "../workspace/document-commands.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "./workspace.ts";

function bindingKey({ folder }: ConfigurationSource) {
  return `spook.configurationHome:${folder.uri.toString()}`;
}

export function registerBindings(
  context: ExtensionContext,
  projects: ReturnType<typeof configurationProjects>,
  current: () => Remote | undefined,
  select: () => Promise<Remote | undefined>,
  changed: () => void,
) {
  // Keep the choice outside versioned workspace settings. A checkout must
  // never decide which home's data is available in its editors.
  const state = context.workspaceState;

  const status = languages.createLanguageStatusItem("spook.configuration", []);
  status.name = "Spook configuration";
  let revision = 0;

  async function refresh() {
    const request = ++revision;
    const doc = window.activeTextEditor?.document;
    const source = doc && (await projects.get(doc));
    if (request !== revision || doc !== window.activeTextEditor?.document)
      return;
    if (!source || !source.current() || !workspace.isTrusted) {
      status.selector = [];
      return;
    }
    const home = state.get<string>(bindingKey(source));
    const active = home && current()?.home === home;
    status.text = active
      ? "$(link) Spook · Linked"
      : home
        ? "$(debug-pause) Spook · Link paused"
        : "$(file-code) Spook · Local YAML";
    status.detail = home
      ? active
        ? "Suggestions and target checks from " + home
        : "Connect to " + home + " to resume suggestions."
      : "Link this folder to use suggestions from Home Assistant.";
    status.command = home
      ? { command: "spook.unlinkConfiguration", title: "Unlink Folder…" }
      : { command: "spook.linkConfiguration", title: "Link Folder…" };
    status.selector = {
      scheme: source.folder.uri.scheme,
      pattern: "**/*.{yaml,yml}",
    };
  }

  async function configure(link: boolean) {
    if (!workspace.isTrusted) {
      const manage = "Manage Workspace Trust";
      const choice = await window.showInformationMessage(
        "Spook needs a trusted folder to follow configuration includes. If you trust this folder, enable workspace trust and run the command again.",
        manage,
      );
      if (choice === manage)
        await commands.executeCommand("workbench.trust.manage");
      return;
    }
    const doc = window.activeTextEditor?.document;
    const source = doc && (await projects.get(doc));
    if (!source || !workspace.isTrusted)
      throw new Error(
        "Open configuration.yaml or one of its included files in a trusted workspace folder.",
      );

    const key = bindingKey(source);
    const previous = state.get<string>(key);
    const remote = link ? (current() ?? (await select())) : undefined;
    if (link && !remote) return;
    const name = source.folder.name;
    if (previous === remote?.home) {
      void window.showInformationMessage(
        remote
          ? `${name} is already linked to ${remote.name} (${remote.home}).`
          : `${name} is not linked to Home Assistant.`,
      );
      return;
    }

    const action = link ? "Link Folder" : "Unlink Folder";
    const answer = await window.showInformationMessage(
      remote
        ? `Link ${name} to ${remote.name} (${remote.home})?`
        : `Unlink ${name} from ${previous}?`,
      {
        modal: true,
        detail: [
          source.folder.uri.toString(true),
          remote && previous ? `Replaces the link to ${previous}.` : "",
          remote
            ? "Use live suggestions and hovers while connected to this home. Saving still writes to your files."
            : "Stop showing live suggestions and hovers in this folder. Your connection and files stay unchanged.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      action,
    );
    if (answer !== action) return;
    if (
      !workspace.isTrusted ||
      !source.current() ||
      (remote && current() !== remote) ||
      state.get(key) !== previous
    )
      throw new Error("The configuration or connection changed. Try again.");

    await state.update(key, remote?.home);
    changed();
    void refresh();
  }

  context.subscriptions.push(
    status,
    {
      dispose: () => {
        revision++;
      },
    },
    window.onDidChangeActiveTextEditor(() => {
      status.selector = [];
      void refresh();
    }),
    openCommand("linkConfiguration", () => configure(true)),
    openCommand("unlinkConfiguration", () => configure(false)),
  );

  function matches(source: ConfigurationSource) {
    const remote = current();
    return (
      !!remote &&
      workspace.isTrusted &&
      source.current() &&
      state.get(bindingKey(source)) === remote.home
    );
  }
  return { matches, refresh };
}
