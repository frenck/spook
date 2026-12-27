import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping, mappings } from "../../protocol/values.ts";
import { clip, withoutHidden } from "../diagnostics/redaction.ts";
import { requireSpook } from "../too-old.ts";

// The log of Home Assistant itself, not of an app or the system around it.
export const homeAssistantLog = "core";

// The words of Home Assistant itself for its own logs, by what Spook calls
// them. The last three belong to the system, and few people ever need them.
const systemLogs: Record<string, string> = {
  core: "Home Assistant",
  supervisor: "Supervisor",
  host: "Host",
  dns: "DNS",
  audio: "Audio",
  multicast: "Multicast",
};
const rarelyNeeded = new Set(["dns", "audio", "multicast"]);

// Why Spook in Home Assistant has no text.
const reasons: Record<string, string> = {
  disabled:
    "Home Assistant does not write a log file, because HA_DISABLE_LOG_FILE is set.",
  no_file: "Home Assistant has no log file that Spook can read.",
  slow: "This takes too long. Try again later.",
  supervisor: "The Supervisor did not give an answer. Try again later.",
  unknown: "This log is not there anymore.",
};

export type LogGroup = "home" | "apps" | "system" | "rare";
export type HomeLog = {
  // What Spook in Home Assistant knows it by.
  source: string;
  name: string;
  group: LogGroup;
  // This app stopped because something went wrong.
  failed: boolean;
  // Why there is nothing to open.
  missing?: string;
};
export type LogText = { text: string; hasEarlier: boolean };

function reasonText(reason: unknown) {
  const text = typeof reason === "string" ? reasons[reason] : undefined;
  return t(text ?? "Home Assistant cannot open this log.");
}

function groupOf(source: string): LogGroup {
  if (source === homeAssistantLog) return "home";
  if (source === "apps" || source.startsWith("app:")) return "apps";
  return rarelyNeeded.has(source) ? "rare" : "system";
}

function nameOf({ source, name }: Record<string, unknown>) {
  if (source === "apps") return t("Apps");
  if (typeof source !== "string") return;
  if (Object.hasOwn(systemLogs, source)) return t(systemLogs[source]);
  if (typeof name === "string")
    return clip(withoutHidden(name).trim(), 100) || source;
}

export async function listLogs(remote: Remote): Promise<HomeLog[]> {
  requireSpook(remote, "editor.logs", "logs");
  const answer = await remote.client.request("spook/editor/log_list");
  return mappings(mapping(answer) && answer.logs).flatMap((log) => {
    const name = nameOf(log);
    // A newer Spook can have a log that this extension has no name for.
    if (!name) return [];
    const source = String(log.source);
    return {
      source,
      name,
      group: groupOf(source),
      failed: log.failed === true,
      ...(log.missing !== undefined && { missing: reasonText(log.missing) }),
    };
  });
}

// The end of a log, with the secrets still in it.
export async function readLog(
  remote: Remote,
  source: string,
  earlier: boolean,
): Promise<LogText> {
  requireSpook(remote, "editor.logs", "logs");
  const answer = await remote.client.request("spook/editor/log_read", {
    source,
    earlier,
  });
  if (!mapping(answer) || typeof answer.text !== "string")
    throw new Error(reasonText(mapping(answer) && answer.refused));
  return { text: answer.text, hasEarlier: answer.more === true };
}
