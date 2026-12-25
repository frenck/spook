import { type ExtensionContext, FileSystemError, Uri, workspace } from "vscode";

import {
  homeAddress,
  nameBesideAddress,
  sameNamed,
} from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { writeDown } from "../../written.ts";

export type HomeWorkspace = { home: string; root: Uri };
type Binding = {
  home: string;
  uri: string;
  label?: string;
  // The names Spook gave to its folder in a workspace with more folders.
  names?: string[];
};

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

// Whether VS Code shows this name for a window of this folder.
export function sameLabel(root: Uri, name: string) {
  return root.authority.toLowerCase() === workspaceLabel(name).toLowerCase();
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

// The Explorer looks at a folder once. It has to be known here before that, and
// for good. Every window can give it another name, so the last few count.
export function keepFolder(
  context: ExtensionContext,
  { home, root }: HomeWorkspace,
  name?: string,
) {
  const uri = root.toString();
  return writeDown<Binding[]>(context.globalState, key, (bindings = []) => {
    const known = bindings.some((entry) => entry.uri === uri);
    const all = known
      ? bindings
      : [{ home, uri, label: root.authority }, ...bindings];
    if (name === undefined) return all;

    return all.map((entry) => {
      if (entry.uri !== uri) return entry;
      const others = (entry.names ?? []).filter((given) => given !== name);
      return { ...entry, names: [name, ...others].slice(0, 8) };
    });
  });
}

// A folder keeps its address when its home goes on under another key.
export async function joinFolders(
  context: Pick<ExtensionContext, "globalState">,
  from: string,
  into: string,
) {
  const { globalState } = context;
  if (globalState.get<Binding[]>(key, []).some(({ home }) => home === from))
    await writeDown<Binding[]>(globalState, key, (bindings = []) =>
      bindings.map((entry) =>
        entry.home === from ? { ...entry, home: into } : entry,
      ),
    );
}

// Without a name of its own, VS Code calls a folder by its address.
export function gaveFolderName(
  context: ExtensionContext,
  uri: Uri,
  name: string,
) {
  const binding = context.globalState
    .get<Binding[]>(key, [])
    .find((entry) => entry.uri === uri.toString());
  return !!binding?.names?.includes(name) || uri.path === "/" + name;
}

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

// Where the configuration folder of a home is for VS Code. The name is all the
// person sees of it, so it says the address when two homes share a name. It
// stays the same as long as the folder is open, whatever the home is called.
export function configurationRoot(context: ExtensionContext, remote: Remote) {
  const mounted = mountedFolder(context, remote.home);
  if (mounted) return mounted.uri;

  const label = workspaceLabel(nameBesideAddress(remote));
  const bindings = configurationBindings(context);
  const known = bindings.find(
    (entry) => entry.home === remote.home && entry.label === label,
  );
  if (known) return rootOf(known);

  let root: Uri;
  const name = sameNamed(remote.home).length
    ? `${label} (${homeAddress(remote.home).replace(/[/\\]+/g, "∕")})`
    : label;
  let path = name;
  for (let number = 2; ; number++) {
    root = Uri.from({
      scheme: configurationScheme,
      authority: label,
      path: "/" + path,
    });
    // An address that was given out once always means the same home.
    if (!bindings.some((entry) => entry.uri === root.toString())) break;
    path = name + " " + number;
  }
  // It is known right away, also while VS Code is still writing it down.
  void keepFolder(context, { home: remote.home, root }).catch(() => undefined);
  return root;
}

export function unavailable() {
  return FileSystemError.Unavailable(
    t("Reconnect to the home that owns this workspace."),
  );
}
