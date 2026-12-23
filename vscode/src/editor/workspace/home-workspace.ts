import { t } from "../../i18n.ts";
import { tellTooOld } from "../open-update.ts";
import { listGrants } from "../shared-files/protocol.ts";
import * as vscode from "vscode";
import {
  commands,
  FileSystemError,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { studioHome } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";

export type HomeWorkspace = { home: string; root: Uri };
type Binding = { home: string; uri: string; label?: string };

// VS Code uses the URI authority as its native virtual workspace badge.
// Keep URI delimiters, bidi controls and status icon markup out of that label.
export function workspaceLabel(name: string) {
  const clean = name.normalize().replace(/[^\p{L}\p{M}\p{N} ._’&'-]+/gu, " ");
  const label = Array.from(clean.trim().replace(/ +/g, " "))
    .slice(0, 64)
    .join("")
    .trim();
  return /[\p{L}\p{N}]/u.test(label) ? label : "Home Assistant";
}
const key = "spook.workspaceRoots";

export function workspaceHome(
  context: ExtensionContext,
  scheme = "spook",
): HomeWorkspace | undefined {
  const folders = workspace.workspaceFolders;
  if (folders?.length !== 1 || workspace.workspaceFile) return;
  const root = folders[0].uri;
  if (root.scheme !== scheme) return;
  const binding = context.globalState
    .get<Binding[]>(key, [])
    .find((entry) => entry.uri === root.toString());
  if (binding) return { root, home: binding.home };
}

export function relativePath(folder: HomeWorkspace | undefined, uri: Uri) {
  if (
    !folder ||
    uri.scheme !== "spook" ||
    uri.query ||
    uri.fragment ||
    uri.authority !== folder.root.authority
  )
    return;
  const root = folder.root.path;
  if (uri.path === root) return "/";
  if (uri.path.startsWith(root + "/")) return uri.path.slice(root.length);
}

// Only an explicit desktop Connect may replace a folderless window. Startup,
// reconnect and document pickers have their own destinations.
export async function enterHomeWorkspace(
  context: ExtensionContext,
  remote: Remote,
  current: () => Remote | undefined,
  canRestore: (home: string) => Promise<boolean>,
  hasDrafts: () => Promise<boolean>,
) {
  // Earlier versions opened a managed-only workspace. Keep its draft storage
  // intact and open real configuration in another window on explicit Connect.
  const legacy =
    workspace.workspaceFolders?.[0]?.uri?.scheme === "spook"
      ? workspaceHome(context)
      : undefined;
  const eligible = () =>
    remote === current() &&
    workspace.isTrusted &&
    !workspace.workspaceFile &&
    (legacy
      ? legacy.home === remote.home &&
        workspaceHome(context)?.root.toString() === legacy.root.toString()
      : !workspace.workspaceFolders?.length);
  if (
    !eligible() ||
    remote.home === studioHome ||
    vscode.env.uiKind !== vscode.UIKind.Desktop ||
    !remote.client.result.capabilities.includes("editor.configuration_files") ||
    !(await canRestore(remote.home)) ||
    !eligible()
  )
    return;
  // Nobody asked for files yet, so a home without any gets no message.
  const shares = await sharing(remote).catch(() => undefined);
  if (shares !== "files" || !eligible()) return;
  if (legacy) {
    return openHomeWorkspace(context, remote, current, true, eligible);
  }
  const occupied = () =>
    window.tabGroups.all.some((group) =>
      group.tabs.some(
        (tab) =>
          tab.isDirty ||
          tab.input instanceof vscode.TabInputText ||
          tab.input instanceof vscode.TabInputTextDiff ||
          tab.input instanceof vscode.TabInputNotebook,
      ),
    );
  // Draft recovery belongs to the original workspace, including closed tabs.
  const protect = occupied() || (await hasDrafts());
  if (!eligible()) return;
  if (protect || occupied()) {
    const action = t("Open in New Window");
    const choice = await window.showInformationMessage(
      t(
        "Keep your open editors and local drafts here and open {0} in a new window?",
        remote.name,
      ),
      action,
    );
    if (!choice || !eligible()) return;
    return openHomeWorkspace(context, remote, current, true, eligible);
  }
  return openHomeWorkspace(
    context,
    remote,
    current,
    false,
    () => eligible() && !occupied(),
  );
}

// Three homes without files, and three different things to do about it.
type Sharing = "files" | "nothing" | "missing" | "unreadable";

async function sharing(remote: Remote): Promise<Sharing> {
  const { files, directories, missing } = await listGrants(remote);
  if (files?.length || directories.length) return "files";
  if (files) return "nothing";
  return missing ? "missing" : "unreadable";
}

async function sharedConfiguration(
  remote: Remote,
  current: () => Remote | undefined,
) {
  if (!workspace.isTrusted || remote !== current()) return false;
  if (
    !remote.client.result.capabilities.includes("editor.configuration_files")
  ) {
    void tellTooOld(remote, "files");
    return false;
  }
  const shares = await sharing(remote);
  if (remote !== current() || !workspace.isTrusted) return false;
  if (shares === "files") return true;
  // A notification can remain in the notification center indefinitely.
  void offerSetup(remote, current, shares).catch(() => {
    if (remote === current())
      void window.showErrorMessage(
        t("Could not complete setup. Try Spook: Open Remote Configuration…"),
      );
  });
  return false;
}

function withoutFiles(name: string, shares: Exclude<Sharing, "files">) {
  switch (shares) {
    case "missing":
      return t(
        "{0} has no spook-workspace.json yet, so it shares no configuration files. Automations, scripts, scenes and dashboards need no files.",
        name,
      );
    case "unreadable":
      return t(
        "{0} could not read spook-workspace.json. Check that it exists beside configuration.yaml and contains valid sharing settings.",
        name,
      );
    case "nothing":
      return t(
        "{0} shares no files or folders with Explorer. Add files to spook-workspace.json beside configuration.yaml.",
        name,
      );
  }
}

async function offerSetup(
  remote: Remote,
  current: () => Remote | undefined,
  shares: Exclude<Sharing, "files">,
) {
  const valid = () => remote === current() && workspace.isTrusted;
  const setup = { title: t("Show Setup Example") };
  const retry = { title: t("Retry") };
  const browse = { title: t("Show Home") };
  const copy = { title: t("Copy Example") };
  let choice = await window.showInformationMessage(
    withoutFiles(remote.name, shares),
    setup,
    retry,
    browse,
  );
  if (choice === setup && valid()) {
    const example = JSON.stringify(
      { files: ["configuration.yaml"], writable: ["configuration.yaml"] },
      null,
      2,
    );
    choice = await window.showInformationMessage(
      t("Share configuration files from {0}", remote.name),
      {
        modal: true,
        detail: [
          t(
            "On your Home Assistant system, create or update spook-workspace.json beside configuration.yaml. Keep existing entries.",
          ),
          example,
          t(
            "Only list files you want to share. Save and Auto Save write files listed in writable directly to your home. Omit writable for read-only access.",
          ),
          t("After saving spook-workspace.json, choose Retry."),
        ].join("\n\n"),
      },
      copy,
      retry,
    );
    if (choice === copy && valid()) {
      await vscode.env.clipboard.writeText(example);
      if (!valid()) return;
      choice = await window.showInformationMessage(
        t(
          "Example copied. Save spook-workspace.json on {0}, then retry.",
          remote.name,
        ),
        retry,
        browse,
      );
    }
  }
  if (!valid()) return;
  // A project may have opened since Connect. Let the manual command offer
  // the normal window choices instead of replacing that project.
  if (choice === retry) await commands.executeCommand("spook.openWorkspace");
  if (choice === browse) await commands.executeCommand("spook.home.focus");
}

export async function chooseHomeWorkspace(
  context: ExtensionContext,
  remote: Remote,
  current: () => Remote | undefined,
) {
  try {
    if (!(await sharedConfiguration(remote, current))) return;
  } catch {
    if (remote === current())
      void window.showErrorMessage(
        t(
          "Could not list remote configuration files. Check your connection and administrator access.",
        ),
      );
    return;
  }
  const mounted = workspaceHome(context, "spook-config");
  if (
    mounted?.home === remote.home &&
    mounted.root.authority !== workspaceLabel(remote.name)
  ) {
    const action = t("Open in New Window");
    const answer = await window.showInformationMessage(
      t("Open {0} with its name in the status bar?", remote.name),
      {
        modal: true,
        detail: t(
          "Your existing workspace and its local drafts will stay in this window. The new window has separate workspace storage.",
        ),
      },
      action,
    );
    if (answer && remote === current() && workspace.isTrusted)
      await openHomeWorkspace(context, remote, current, true, undefined, true);
    return;
  }
  const studio = remote.home === studioHome;
  const desktop = !studio && vscode.env.uiKind === vscode.UIKind.Desktop;
  const here = {
    title: desktop ? t("Open in This Window") : t("Open Workspace"),
  };
  const separate = { title: t("Open in New Window") };
  const choice = await window.showInformationMessage(
    t("Open configuration files from {0}?", remote.name),
    {
      modal: true,
      detail: desktop
        ? t(
            "Open the shared configuration files on {0}. Save and Auto Save write editable files directly to your home. A new window keeps this project open.",
            remote.home,
          )
        : t(
            "This window will switch to shared configuration files on {0}. Save and Auto Save write editable files directly to your home.",
            studio ? "Studio Code Server" : remote.home,
          ),
    },
    ...(desktop ? [separate, here] : [here]),
  );
  if (
    remote !== current() ||
    (choice !== here && !(desktop && choice === separate))
  )
    return;
  await openHomeWorkspace(context, remote, current, choice === separate);
}

async function openHomeWorkspace(
  context: ExtensionContext,
  remote: Remote,
  current: () => Remote | undefined,
  newWindow: boolean,
  stillEligible: () => boolean = () => true,
  useCurrentName = false,
) {
  const { home } = remote;
  const roots = context.globalState.get<Binding[]>(key, []);
  const label = workspaceLabel(remote.name);
  // Keep old roots addressable for workspace-scoped draft recovery. A rename
  // never silently changes the selected workspace on reconnect.
  const bindings = roots.filter(
    (entry) =>
      entry.home === home &&
      entry.label &&
      entry.uri.startsWith("spook-config://"),
  );
  const binding = useCurrentName
    ? bindings.find((entry) => entry.label === label)
    : bindings[0];
  // Uri.toString() lowercases the authority. Restore its original casing on open.
  const root = binding
    ? Uri.parse(binding.uri).with({ authority: binding.label })
    : Uri.from({
        scheme: "spook-config",
        authority: label,
        path: "/home-" + crypto.randomUUID() + "/config",
      });
  if (!binding || (useCurrentName && bindings[0] !== binding))
    await context.globalState.update(key, [
      { home, uri: root.toString(), label },
      ...roots.filter((entry) => entry !== binding),
    ]);
  if (remote !== current() || !workspace.isTrusted || !stillEligible()) return;
  await commands.executeCommand(
    "vscode.openFolder",
    root,
    newWindow ? { forceNewWindow: true } : { forceReuseWindow: true },
  );
  return true;
}

export function unavailable() {
  return FileSystemError.Unavailable(
    t("Reconnect to the home that owns this workspace."),
  );
}
