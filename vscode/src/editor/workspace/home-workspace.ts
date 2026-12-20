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
type Binding = { home: string; uri: string };
const key = "spook.workspaceRoots";

export function workspaceHome(
  context: ExtensionContext,
): HomeWorkspace | undefined {
  const folders = workspace.workspaceFolders;
  if (folders?.length !== 1 || workspace.workspaceFile) return;
  const root = folders[0].uri;
  if (root.scheme !== "spook") return;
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

export async function chooseHomeWorkspace(
  context: ExtensionContext,
  remote: Remote,
  current: () => Remote | undefined,
) {
  if (remote !== current()) return;
  const studio = remote.home === studioHome;
  const desktop = !studio && vscode.env.uiKind === vscode.UIKind.Desktop;
  const here = desktop ? "Open in This Window" : "Open Workspace";
  const separate = "Open in New Window";
  const choice = await window.showInformationMessage(
    `Open ${remote.name} as a workspace?`,
    {
      modal: true,
      detail: desktop
        ? `Open the managed YAML files on ${remote.home}. Choose a new window to keep this project open alongside them.`
        : `This window will switch to the managed YAML files on ${studio ? "Studio Code Server" : remote.home}. Your project stays on disk.`,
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
) {
  const { home, client } = remote;
  if (!client.result.capabilities.includes("editor.files")) {
    void window.showErrorMessage(
      "Update Spook in Home Assistant and reconnect to open a home workspace.",
    );
    return;
  }
  const roots = context.globalState.get<Binding[]>(key, []);
  const binding = roots.find((entry) => entry.home === home);
  // Only an explicit user action creates a root. Never derive a connection
  // address or credentials from the contents of an arbitrary workspace URI.
  const root = binding
    ? Uri.parse(binding.uri)
    : Uri.from({
        scheme: "spook",
        authority: "home-" + crypto.randomUUID(),
        path: "/" + new URL(home).host,
      });
  if (!binding)
    await context.globalState.update(key, [
      ...roots,
      { home, uri: root.toString() },
    ]);
  if (remote !== current()) return;
  await commands.executeCommand(
    "vscode.openFolder",
    root,
    newWindow ? { forceNewWindow: true } : { forceReuseWindow: true },
  );
}

export function unavailable() {
  return FileSystemError.Unavailable(
    "Reconnect to the home that owns this workspace.",
  );
}
