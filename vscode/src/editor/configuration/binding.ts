import { instructionTopics } from "./instruction-topics.ts";
import { locale, t } from "../../i18n.ts";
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
import { configurationHome } from "../workspace/home-workspace.ts";
import { openCommand } from "../workspace/document-commands.ts";
import { isConfigurationFolder, linkOffer } from "./link-offer.ts";
import type {
  configurationProjects,
  ConfigurationSource,
} from "./workspace.ts";

let list: Intl.ListFormat | undefined;

function localChecks(source: ConfigurationSource, flows: string[]) {
  const { data, path } = source;
  const checks = [t("YAML syntax"), t("includes")];
  const area = data.area(path)?.split(":")[0];
  if (blueprintDomain(path)) checks.push(t("blueprint inputs"));
  else if (area === "dashboard") {
    if (
      data
        .dashboardRoutes()
        .some(
          (route) =>
            route.file === path && route.start === 0 && route.end === 0,
        )
    )
      checks.push(t("dashboard navigation and gestures"));
  } else if (area === "root" || area === "package" || area === "packages")
    checks.push(t("supported configuration sections"));
  else if (area === "homeassistant")
    checks.push(t("customization and packages"));
  else if (area === "frontend") checks.push(t("themes"));
  else if (area === "sentences") checks.push(t("custom sentences"));
  else if (area?.startsWith("customize")) checks.push(t("customization"));
  else if (area === "themes") checks.push(t("theme structure"));
  else if (area && area !== "automation" && area !== "script")
    checks.push(t("{0} structure", area.replaceAll("_", " ")));
  for (const kind of new Set(flows)) checks.push(t("{0} steps", t(kind)));
  list ??= new Intl.ListFormat(locale);
  return t("Local checks cover {0}.", list.format(checks));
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
    folder.uri.scheme === "spook-config"
      ? configurationHome(context, folder.uri)?.home
      : state.get<string>(bindingKey(folder));
  const offer = linkOffer(
    context,
    (folder) => !!linkedHome(folder),
    (folder) => configure("link", folder),
  );

  const status = languages.createLanguageStatusItem("spook.configuration", []);
  status.name = t("Spook configuration");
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
  let topics = "";
  let atCursor: (() => string) | undefined;
  function updateTopics() {
    const next = atCursor?.() ?? "";
    if (topics === next) return;
    topics = next;
    void commands.executeCommand("setContext", "spook.fileTopics", topics);
  }
  function clearTopics() {
    atCursor = undefined;
    updateTopics();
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
      clearTopics();
      status.selector = [];
      return;
    }
    setFile(true);
    const classify = instructionTopics(doc, source);
    const version = doc.version;
    atCursor = () => {
      const active = window.activeTextEditor;
      if (
        !workspace.isTrusted ||
        active?.document !== doc ||
        doc.version !== version ||
        doc.isClosed
      )
        return "";
      return classify(
        active.selection ? doc.offsetAt(active.selection.active) : 0,
      );
    };
    updateTopics();
    const dashboard = source.data.area(source.path) === "dashboard";
    setDashboard(dashboard);
    const mounted = source.folder.uri.scheme === "spook-config";
    const home = linkedHome(source.folder);
    const remote = current();
    const active = home && remote?.home === home;
    const sections = documentSections(doc, flowContext(source));
    // A blueprint has no flow of its own to check, only what its inputs make of it.
    const flows = sections.length > 0 && !blueprintDomain(source.path);
    setLinked(!!active, flows);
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
      workspace.getConfiguration("spook.checks").get("namesAndFields", true);
    const scope = broken
      ? t("Fix YAML syntax errors to enable structural checks.")
      : localChecks(
          source,
          sections.map((section) => section.kind),
        );
    status.text = mounted
      ? "$(remote) Spook · " + t("Remote YAML")
      : active
        ? "$(link) Spook · " + t("Linked")
        : home
          ? "$(debug-pause) Spook · " + t("Link paused")
          : "$(file-code) Spook · " + t("Local YAML");
    const connection = home
      ? active
        ? t(
            targets
              ? "Suggestions and target checks from {0}"
              : "Suggestions from {0}",
            homeHost(home),
          )
        : t("Connect to {0} to resume suggestions.", homeHost(home))
      : mounted
        ? t("These files are on the home itself.")
        : t("Link this folder to use suggestions from Home Assistant.");
    status.detail = [
      scope,
      source.data.limited && t("The include scan was incomplete."),
      connection,
    ]
      .filter(Boolean)
      .join(" ");
    status.command = mounted
      ? undefined
      : home && !active
        ? {
            command: "spook.resumeConfiguration",
            title: t("Connect to Linked Home…"),
          }
        : home
          ? { command: "spook.unlinkConfiguration", title: t("Unlink Folder…") }
          : { command: "spook.linkConfiguration", title: t("Link Folder…") };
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
    // The configuration folder of a home belongs to that home already.
    const folders = (workspace.workspaceFolders ?? []).filter(
      (folder) => folder.uri.scheme !== "spook-config",
    );
    const valid = await Promise.all(folders.map(isConfigurationFolder));
    const choices = folders.flatMap((folder, i) => {
      const home = linkedHome(folder);
      if (!valid[i] || (!home && operation !== "link")) return [];
      return [
        {
          label: folder.name,
          description: home ? homeHost(home) : t("Local YAML"),
          detail: folder.uri.toString(true),
          folder,
        },
      ];
    });
    if (!choices.length)
      throw new Error(
        operation === "link"
          ? t("Open a workspace folder with configuration.yaml at its root.")
          : t("No configuration folder is linked to Home Assistant."),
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
        title: t("Select a Home Assistant configuration folder"),
        matchOnDescription: true,
        matchOnDetail: true,
      })
    )?.folder;
  }

  async function configure(operation: Operation, requested?: WorkspaceFolder) {
    if (!workspace.isTrusted) {
      const manage = t("Manage Workspace Trust");
      const choice = await window.showInformationMessage(
        t(
          "Spook needs a trusted folder to follow configuration includes. If you trust this folder, enable workspace trust and run the command again.",
        ),
        manage,
      );
      if (choice) await commands.executeCommand("workbench.trust.manage");
      return;
    }
    const folder = requested ?? (await chooseFolder(operation));
    if (!folder || !(await isConfigurationFolder(folder))) return;
    offer.suppress(folder);
    const key = bindingKey(folder);
    const previous = linkedHome(folder);
    const previousLabel = previous ? confirmationAddress(previous) : "";
    const name = folder.name;
    const unchanged = async () => {
      if (
        !(await isConfigurationFolder(folder)) ||
        linkedHome(folder) !== previous
      )
        throw new Error(t("The configuration or its link changed. Try again."));
    };
    if (operation === "resume") {
      if (!previous || current()?.home === previous) {
        void window.showInformationMessage(
          previous
            ? t("Already connected to {0}", previousLabel)
            : t("Link this folder first."),
        );
        return;
      }
      const answer = await window.showInformationMessage(
        t("Connect to {0} for {1}?", previousLabel, name),
        {
          modal: true,
          detail: current()
            ? t(
                "This switches the active home for this window. Other folder links stay in place.",
              )
            : t("Resume live suggestions and checks for this folder."),
        },
        t("Connect"),
      );
      if (!answer) return;
      await unchanged();
      await connectLinked(previous);
      return;
    }

    const link = operation === "link";
    if (!link && !previous) {
      void window.showInformationMessage(
        t("{0} is not linked to Home Assistant.", name),
      );
      return;
    }
    const another = { title: t("Choose Another Home…") };
    let remote = link ? current() : undefined;
    if (remote && previous === remote.home) {
      const answer = await window.showInformationMessage(
        t(
          "{0} is already linked to {1} ({2}).",
          name,
          remote.name,
          confirmationAddress(remote.home),
        ),
        another,
      );
      if (answer !== another) return;
      remote = undefined;
    }

    const action = { title: link ? t("Link Folder") : t("Unlink Folder") };
    while (true) {
      if (link && !remote) {
        await unchanged();
        remote = await select();
        if (!remote || remote.home === previous) return;
        await unchanged();
      }
      const answer = await window.showInformationMessage(
        remote
          ? t(
              "Link {0} to {1} ({2})?",
              name,
              remote.name,
              confirmationAddress(remote.home),
            )
          : t("Unlink {0} from {1}?", name, previousLabel),
        {
          modal: true,
          detail: [
            folder.uri.toString(true),
            remote && previous
              ? t("Replaces the link to {0}.", previousLabel)
              : "",
            remote
              ? t(
                  "You get suggestions, entity states and checks from this home. For that, Spook sends the automation, script or template you work on to this home when you open or change it, also before you save. Turn off {0} to stop the checks. Set {1} to off to stop the live results. Saving still writes to your files.",
                  "spook.checks.askHome",
                  "spook.live.feedback",
                )
              : t(
                  "Stop live suggestions, hovers and checks in this folder. Your connection and files stay unchanged.",
                ),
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
      throw new Error(t("The connection changed. Try again."));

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
        clearTopics();
        revision++;
      },
    },
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("spook.checks.namesAndFields"))
        void refresh();
    }),
    window.onDidChangeActiveTextEditor(() => {
      setLinked(false);
      setDashboard(false);
      setFile(false);
      clearTopics();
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
  return {
    linked,
    matches,
    refresh,
    configurationCreated: offer.refresh,
    activeConfiguration: () => configurationFile,
    activeDashboard: () => fileDashboard,
    updateTopics,
    activeTopics: () => topics,
  };
}
