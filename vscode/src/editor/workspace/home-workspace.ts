import { t } from "../../i18n.ts";
import { FileSystemError, Uri, workspace, type ExtensionContext } from "vscode";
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

export const configurationScheme = "spook-config";

function configurationBindings(context: ExtensionContext) {
  return context.globalState
    .get<Binding[]>(key, [])
    .filter(({ uri }) => uri.startsWith(configurationScheme + "://"));
}

// The home whose configuration folder this is, or has this file in it. Only
// this computer knows: a link from somewhere else never picks a home.
export function configurationHome(
  context: ExtensionContext,
  uri: Uri,
): HomeWorkspace | undefined {
  if (uri.scheme !== configurationScheme || uri.query || uri.fragment) return;
  const address = uri.toString() + "/";
  const binding = configurationBindings(context).find((entry) =>
    address.startsWith(entry.uri + "/"),
  );
  if (binding) return { root: rootOf(binding), home: binding.home };
}

// Uri.toString() lowercases the authority. VS Code shows it as the name of the
// home, so give it back the way it was.
const rootOf = ({ uri, label }: Binding) =>
  Uri.parse(uri).with({ authority: label });

// The configuration folder of this home in the Explorer.
export function mountedFolder(context: ExtensionContext, home: string) {
  return workspace.workspaceFolders?.find(
    ({ uri }) => configurationHome(context, uri)?.home === home,
  );
}

// The first home with its configuration folder in this window.
export function mountedHome(context: ExtensionContext) {
  for (const { uri } of workspace.workspaceFolders ?? []) {
    const place = configurationHome(context, uri);
    if (place) return place.home;
  }
}

// Where the configuration folder of a home is for VS Code. The name is all
// somebody sees of it, so two homes with one name get a number behind it.
export function configurationRoot(context: ExtensionContext, remote: Remote) {
  const mounted = mountedFolder(context, remote.home);
  if (mounted) return mounted.uri;

  const label = workspaceLabel(remote.name);
  const bindings = configurationBindings(context);
  const known = bindings.find(
    (entry) => entry.home === remote.home && entry.label === label,
  );
  if (known) return rootOf(known);

  let root: Uri;
  let path = label;
  for (let number = 2; ; number++) {
    root = Uri.from({
      scheme: configurationScheme,
      authority: label,
      path: "/" + path,
    });
    // An address that was given out once always means the same home.
    if (!bindings.some((entry) => entry.uri === root.toString())) break;
    path = label + " " + number;
  }
  void context.globalState.update(key, [
    { home: remote.home, uri: root.toString(), label },
    ...context.globalState.get<Binding[]>(key, []),
  ]);
  return root;
}

export function unavailable() {
  return FileSystemError.Unavailable(
    t("Reconnect to the home that owns this workspace."),
  );
}
