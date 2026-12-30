import {
  type ExtensionContext,
  FileType,
  Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";
import { isMap, isScalar, isSeq, type Pair, parseDocument } from "yaml";

import { t } from "../../i18n.ts";
import { messageOf } from "../../protocol/values.ts";
import { writeDown } from "../../written.ts";
import { configurationScheme } from "../workspace/home-workspace.ts";
import { sectionDomain } from "./package-scope.ts";
import { configuration } from "./project.ts";

function current(folder: WorkspaceFolder) {
  const { uri } = folder;
  return (
    workspace.isTrusted &&
    uri.scheme !== "spook" &&
    uri.scheme !== configurationScheme &&
    !uri.query &&
    !uri.fragment &&
    workspace.workspaceFolders?.some(
      (item) => item.uri.toString() === uri.toString(),
    ) === true
  );
}

async function rootFile(folder: WorkspaceFolder) {
  if (!current(folder)) return;
  const uri = Uri.joinPath(folder.uri, configuration);
  try {
    const stat = await workspace.fs.stat(uri);
    // Symlinks may have both the File and SymbolicLink bits set.
    if (stat.type === FileType.File && current(folder))
      return { uri, size: stat.size };
  } catch {
    // No configuration.yaml here, so no folder to link.
    return;
  }
}

export async function isConfigurationFolder(folder: WorkspaceFolder) {
  return !!(await rootFile(folder));
}

// A filename alone is sufficient for explicit linking, but other tools use
// configuration.yaml too. Require Home Assistant evidence before prompting
// or starting a Studio session. Never follow includes during discovery.
const markers = new Set([
  "default_config",
  "lovelace",
  "input_boolean",
  "input_number",
  "input_text",
  "input_select",
  "input_datetime",
  "input_button",
]);
const includes = new Set([
  "homeassistant",
  "automation",
  "script",
  "scene",
  "template",
]);

const includeTag = /^!include(?:_dir_(?:merge_)?(?:named|list))?$/;

function isIncluded(value: unknown) {
  return isScalar(value) && includeTag.test(value.tag ?? "");
}

function isAutomation(row: unknown) {
  if (!isMap(row)) return false;
  if (row.has("use_blueprint")) return true;

  return (
    (row.has("trigger") || row.has("triggers")) &&
    (row.has("action") || row.has("actions"))
  );
}

// Zigbee2MQTT uses the same filename and a homeassistant switch or discovery
// settings. Other root keys may still identify a real home.
function isCoreSection(value: unknown) {
  if (isMap(value))
    return (
      !value.has("enabled") &&
      !value.has("discovery_topic") &&
      !value.has("status_topic")
    );
  if (isScalar(value) && !value.tag)
    return value.type === "PLAIN" && /^(?:null|~)?$/i.test(value.source ?? "");
  return isIncluded(value);
}

function isHomeAssistantSection({ key, value }: Pair) {
  if (!isScalar(key) || key.tag || typeof key.value !== "string") return false;

  const domain = sectionDomain(key.value);
  if (markers.has(domain)) return true;
  if (!includes.has(domain)) return false;
  if (domain === "homeassistant") return isCoreSection(value);
  if (isIncluded(value)) return true;

  if (domain === "automation")
    return (isSeq(value) ? value.items : [value]).some(isAutomation);
  return (
    domain === "script" &&
    isMap(value) &&
    value.items.some((item) => isMap(item.value) && item.value.has("sequence"))
  );
}

function hasHomeAssistantKeys(bytes: Uint8Array) {
  const { contents, errors } = parseDocument(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    {
      schema: "failsafe",
      logLevel: "silent",
      prettyErrors: false,
    },
  );
  return (
    errors.length === 0 &&
    isMap(contents) &&
    !contents.tag &&
    contents.items.some(isHomeAssistantSection)
  );
}

const discovering = new WeakMap<WorkspaceFolder, Promise<boolean>>();
export function recognizeConfiguration(folder: WorkspaceFolder) {
  const pending = discovering.get(folder);
  if (pending) return pending;
  const task = inspectRoot(folder).finally(() => discovering.delete(folder));
  discovering.set(folder, task);
  return task;
}

async function inspectRoot(folder: WorkspaceFolder) {
  const file = await rootFile(folder);
  if (!file || !current(folder)) return false;
  try {
    if (file.size <= 1_000_000) {
      const bytes = await workspace.fs.readFile(file.uri);
      if (!current(folder)) return false;
      if (bytes.length <= 1_000_000 && hasHomeAssistantKeys(bytes)) return true;
    }
    const marker = await workspace.fs.stat(
      Uri.joinPath(folder.uri, ".HA_VERSION"),
    );
    return marker.type === FileType.File && current(folder);
  } catch {
    // Without proof that this is a configuration, there is no offer.
    return false;
  }
}

// The person wants this folder without a home. That stays when the folder leaves
// the workspace and comes back, and counts in every workspace. One from before is
// only kept with its workspace.
export function offlineKey(uri: string) {
  return "spook.configurationOffline:" + uri;
}

export function linkOffer(
  context: ExtensionContext,
  // It has a home, or somebody said that it has none.
  settled: (folder: WorkspaceFolder) => boolean,
  configure: (folder: WorkspaceFolder) => Promise<void>,
) {
  const { globalState, workspaceState } = context;
  // A re-added folder can have the same URI as a removed root. Keep scan
  // decisions on the folder instance, and only explicit offline choices by URI.
  const scanned = new Map<WorkspaceFolder, "retryable" | "seen">();
  let pending: WorkspaceFolder | undefined;
  let disposed = false;
  let running = false;

  async function offer(folder: WorkspaceFolder) {
    // Only local projects need an automatic offer. Remote providers may
    // have a configuration.yaml of their own, including the connected home.
    if (folder.uri.scheme !== "file") return;
    const key = offlineKey(folder.uri.toString());
    const eligible = () =>
      !disposed &&
      pending === folder &&
      workspace.workspaceFolders?.includes(folder) &&
      current(folder) &&
      !settled(folder) &&
      !globalState.get(key) &&
      !workspaceState.get(key);
    if (!eligible()) return;
    // A create event may arrive while the first stat is still in flight.
    scanned.set(folder, "retryable");
    if (!(await recognizeConfiguration(folder))) return;
    if (!eligible()) return;
    scanned.set(folder, "seen");

    const link = { title: t("Link Folder…") };
    const offline = { title: t("Keep Offline") };
    const choice = await window.showInformationMessage(
      t(
        "Link “{0}” to Home Assistant for live suggestions and entity states? Saving still writes to your files.",
        folder.name,
      ),
      link,
      offline,
    );
    if (
      !choice ||
      !eligible() ||
      !(await recognizeConfiguration(folder)) ||
      !eligible()
    )
      return;
    if (choice === offline) await writeDown(globalState, key, () => true);
    if (choice === link) await configure(folder);
  }

  // Re-read the folder list after each notification. Another root may have
  // been added or removed while the user was deciding.
  async function scan() {
    try {
      while (!disposed && workspace.isTrusted) {
        const folder = workspace.workspaceFolders?.find(
          (item) => !scanned.has(item),
        );
        if (!folder) return;
        scanned.set(folder, "seen");
        pending = folder;
        try {
          await offer(folder);
        } catch (error) {
          if (!disposed)
            void window.showErrorMessage(
              messageOf(error, t("Could not link the folder.")),
            );
        }
      }
    } finally {
      pending = undefined;
      running = false;
    }
  }

  return {
    refresh(created?: WorkspaceFolder) {
      if (disposed || !workspace.isTrusted) return;
      const roots = new Set(workspace.workspaceFolders);
      for (const root of scanned.keys())
        if (!roots.has(root)) scanned.delete(root);
      if (pending && !roots.has(pending)) pending = undefined;
      if (created && scanned.get(created) === "retryable")
        scanned.delete(created);
      if (running) return;
      running = true;
      void scan();
    },
    suppress(folder: WorkspaceFolder) {
      scanned.set(folder, "seen");
      if (pending === folder) pending = undefined;
    },
    dispose() {
      disposed = true;
    },
  };
}
