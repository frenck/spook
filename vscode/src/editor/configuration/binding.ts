import { isMap, isSeq } from "yaml";
import { blueprintDomain } from "./paths.ts";
import { configurationYaml, documentSections } from "./sections.ts";
import { flowContext } from "./package-scope.ts";
import {
  commands,
  languages,
  window,
  workspace,
  type ExtensionContext,
  type WorkspaceFolder,
} from "vscode";
import { confirmationAddress, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { openCommand } from "../workspace/document-commands.ts";
import { isConfigurationFolder, linkOffer } from "./link-offer.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "./workspace.ts";

const list = new Intl.ListFormat("en");

function localChecks(source: ConfigurationSource, flows: string[]) {
  const { data, path } = source;
  const checks = ["YAML syntax", "includes"];
  const area = data.area(path)?.split(":")[0];
  if (blueprintDomain(path)) checks.push("blueprint inputs");
  else if (area === "dashboard") {
    if (
      data
        .dashboardRoutes()
        .some(
          (route) =>
            route.file === path && route.start === 0 && route.end === 0,
        )
    )
      checks.push("dashboard navigation and gestures");
  } else if (area === "root" || area === "package" || area === "packages")
    checks.push("supported configuration sections");
  else if (area === "homeassistant") checks.push("customization and packages");
  else if (area === "frontend") checks.push("themes");
  else if (area === "sentences") checks.push("custom sentences");
  else if (area?.startsWith("customize")) checks.push("customization");
  else if (area === "themes") checks.push("theme structure");
  else if (area && area !== "automation" && area !== "script")
    checks.push(area.replaceAll("_", " ") + " structure");
  for (const kind of new Set(flows)) checks.push(kind + " steps");
  return "Local checks cover " + list.format(checks) + ".";
}

function bindingKey(folder: WorkspaceFolder) {
  return `spook.configurationHome:${folder.uri.toString()}`;
}

export function registerBindings(
  context: ExtensionContext,
  projects: ReturnType<typeof configurationProjects>,
  current: () => Remote | undefined,
  select: () => Promise<Remote | undefined>,
  changed: () => void,
  connectLinked: (home: string) => Promise<Remote | undefined>,
) {
  // Keep the choice outside versioned workspace settings. A checkout must
  // never decide which home's data is available in its editors.
  const state = context.workspaceState;

  const linkedHome = (folder: WorkspaceFolder) =>
    state.get<string>(bindingKey(folder));
  const offer = linkOffer(
    context,
    (folder) => !!linkedHome(folder),
    (folder) => configure("link", folder),
  );

  const status = languages.createLanguageStatusItem("spook.configuration", []);
  status.name = "Spook configuration";
  let revision = 0;
  let configurationFile = false;
  function setFile(value: boolean) {
    if (configurationFile === value) return;
    configurationFile = value;
    void commands.executeCommand(
      "setContext",
      "spook.configurationFile",
      value,
    );
  }
  let fileDashboard = false;
  function setDashboard(value: boolean) {
    if (fileDashboard === value) return;
    fileDashboard = value;
    void commands.executeCommand("setContext", "spook.fileDashboard", value);
  }
  let linkedEditor = false;
  function setLinked(value: boolean, flows = false) {
    void commands.executeCommand(
      "setContext",
      "spook.linkedFlows",
      value && flows,
    );
    if (linkedEditor === value) return;
    linkedEditor = value;
    void commands.executeCommand("setContext", "spook.linkedEditor", value);
  }

  async function refresh() {
    void commands.executeCommand(
      "setContext",
      "spook.hasLinkedFolder",
      !!workspace.workspaceFolders?.some(linked),
    );
    offer.refresh();
    const request = ++revision;
    const doc = window.activeTextEditor?.document;
    const source = doc && (await projects.get(doc));
    if (request !== revision || doc !== window.activeTextEditor?.document)
      return;
    if (!doc || !source || !source.current() || !workspace.isTrusted) {
      setLinked(false);
      setDashboard(false);
      setFile(false);
      status.selector = [];
      return;
    }
    setFile(true);
    const dashboard = source.data.area(source.path) === "dashboard";
    setDashboard(dashboard);
    const home = linkedHome(source.folder);
    const remote = current();
    const active = home && remote?.home === home;
    const sections = documentSections(doc, flowContext(source));
    setLinked(!!active, sections.length > 0);
    const yaml = configurationYaml(doc);
    const broken = yaml.errors.length > 0;
    const views =
      dashboard &&
      !yaml.warnings.length &&
      isMap(yaml.contents) &&
      !yaml.contents.has("strategy") &&
      yaml.contents.get("views", true);
    const targets =
      active &&
      !broken &&
      (dashboard
        ? isSeq(views) &&
          views.items.some((view) => isMap(view) && !view.has("strategy"))
        : sections.length > 0) &&
      remote.client.result.capabilities.includes("target.registry") &&
      workspace.getConfiguration("spook.targets").get("checkOnEdit", true);
    const scope = broken
      ? "Fix YAML syntax errors to enable structural checks."
      : localChecks(
          source,
          sections.map((section) => section.kind),
        );
    status.text = active
      ? "$(link) Spook · Linked"
      : home
        ? "$(debug-pause) Spook · Link paused"
        : "$(file-code) Spook · Local YAML";
    const connection = home
      ? active
        ? (targets
            ? "Suggestions and target checks from "
            : "Suggestions from ") + homeHost(home)
        : "Connect to " + homeHost(home) + " to resume suggestions."
      : "Link this folder to use suggestions from Home Assistant.";
    status.detail = [
      scope,
      source.data.limited && "The include scan was incomplete.",
      connection,
    ]
      .filter(Boolean)
      .join(" ");
    status.command =
      home && !active
        ? {
            command: "spook.resumeConfiguration",
            title: "Connect to Linked Home…",
          }
        : home
          ? { command: "spook.unlinkConfiguration", title: "Unlink Folder…" }
          : { command: "spook.linkConfiguration", title: "Link Folder…" };
    status.selector = {
      scheme: source.folder.uri.scheme,
      pattern: "**/*.{yaml,yml}",
    };
  }

  type Operation = "link" | "unlink" | "resume";

  // Commands also work with an empty editor group or a multi-root workspace.
  async function chooseFolder(operation: Operation) {
    const doc = window.activeTextEditor?.document;
    const source = doc && (await projects.get(doc));
    if (
      source?.current() &&
      (operation === "link" || linkedHome(source.folder)) &&
      (operation !== "resume" || linkedHome(source.folder) !== current()?.home)
    )
      return source.folder;
    const folders = workspace.workspaceFolders ?? [];
    const valid = await Promise.all(folders.map(isConfigurationFolder));
    const choices = folders.flatMap((folder, i) => {
      const home = linkedHome(folder);
      if (!valid[i] || (!home && operation !== "link")) return [];
      return [
        {
          label: folder.name,
          description: home ? homeHost(home) : "Local YAML",
          detail: folder.uri.toString(true),
          folder,
        },
      ];
    });
    if (!choices.length)
      throw new Error(
        operation === "link"
          ? "Open a workspace folder with configuration.yaml at its root."
          : "No configuration folder is linked to Home Assistant.",
      );
    if (operation === "resume") {
      const paused = choices.filter(
        (item) => linkedHome(item.folder) !== current()?.home,
      );
      if (paused.length === 1) return paused[0].folder;
    }
    if (choices.length === 1) return choices[0].folder;
    return (
      await window.showQuickPick(choices, {
        title: "Select a Home Assistant configuration folder",
        matchOnDescription: true,
        matchOnDetail: true,
      })
    )?.folder;
  }

  async function configure(operation: Operation, requested?: WorkspaceFolder) {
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
    const folder = requested ?? (await chooseFolder(operation));
    if (!folder || !(await isConfigurationFolder(folder))) return;
    offer.suppress(folder);
    const key = bindingKey(folder);
    const previous = linkedHome(folder);
    const previousLabel = previous && confirmationAddress(previous);
    const name = folder.name;
    const unchanged = async () => {
      if (
        !(await isConfigurationFolder(folder)) ||
        linkedHome(folder) !== previous
      )
        throw new Error("The configuration or its link changed. Try again.");
    };
    if (operation === "resume") {
      if (!previous || current()?.home === previous) {
        void window.showInformationMessage(
          previous
            ? "Already connected to " + previousLabel
            : "Link this folder first.",
        );
        return;
      }
      const answer = await window.showInformationMessage(
        `Connect to ${previousLabel} for ${name}?`,
        {
          modal: true,
          detail: current()
            ? "This switches the active home for this window. Other folder links stay in place."
            : "Resume live suggestions and checks for this folder.",
        },
        "Connect",
      );
      if (answer !== "Connect") return;
      await unchanged();
      await connectLinked(previous);
      return;
    }

    const link = operation === "link";
    if (!link && !previous) {
      void window.showInformationMessage(
        `${name} is not linked to Home Assistant.`,
      );
      return;
    }
    const another = "Choose Another Home…";
    let remote = link ? current() : undefined;
    if (remote && previous === remote.home) {
      const answer = await window.showInformationMessage(
        `${name} is already linked to ${remote.name} (${confirmationAddress(remote.home)}).`,
        another,
      );
      if (answer !== another) return;
      remote = undefined;
    }

    const action = link ? "Link Folder" : "Unlink Folder";
    while (true) {
      if (link && !remote) {
        await unchanged();
        remote = await select();
        if (!remote || remote.home === previous) return;
        await unchanged();
      }
      const answer = await window.showInformationMessage(
        remote
          ? `Link ${name} to ${remote.name} (${confirmationAddress(remote.home)})?`
          : `Unlink ${name} from ${previousLabel}?`,
        {
          modal: true,
          detail: [
            folder.uri.toString(true),
            remote && previous ? `Replaces the link to ${previousLabel}.` : "",
            remote
              ? "Use live suggestions and hovers while connected to this home. Saving still writes to your files."
              : "Stop showing live suggestions and hovers in this folder. Your connection and files stay unchanged.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
        action,
        ...(remote ? [another] : []),
      );
      if (answer === another && remote) {
        remote = undefined;
        continue;
      }
      if (answer !== action) return;
      break;
    }
    await unchanged();
    if (remote && current() !== remote)
      throw new Error("The connection changed. Try again.");

    await state.update(key, remote?.home);
    changed();
    void refresh();
  }

  context.subscriptions.push(
    status,
    offer,
    {
      dispose: () => {
        setLinked(false);
        revision++;
      },
    },
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.targets.checkOnEdit"))
        void refresh();
    }),
    window.onDidChangeActiveTextEditor(() => {
      setLinked(false);
      setDashboard(false);
      setFile(false);
      status.selector = [];
      void refresh();
    }),
    openCommand("linkConfiguration", () => configure("link")),
    openCommand("resumeConfiguration", () => configure("resume")),
    openCommand("unlinkConfiguration", () => configure("unlink")),
  );

  function linked(folder: WorkspaceFolder) {
    const remote = current();
    return (
      !!remote && workspace.isTrusted && linkedHome(folder) === remote.home
    );
  }
  function matches(source: ConfigurationSource) {
    return source.current() && linked(source.folder);
  }
  return { linked, matches, refresh, configurationCreated: offer.refresh };
}
