import { activityGroups } from "./protocol/activity.ts";
import { requestNames } from "./protocol/requests.ts";

// What Spook writes down about itself, for somebody who has a problem and for
// somebody who helps them. It is in English for everybody, as it ends up in a
// report that others read.
//
// Nothing private can get in, whatever a caller passes: a message is one of
// the lines below, and each of its fields takes only a number, a version or a
// word from a list in this file. Everything else becomes "other" or "unknown".

type Field = (value: unknown) => string;

const oneOf =
  (words: readonly string[], otherwise = "other"): Field =>
  (value) =>
    typeof value === "string" && words.includes(value) ? value : otherwise;

// Three numbers, so never an address, with what a beta or nightly adds to it.
const versionPattern =
  /^\d{1,7}\.\d{1,7}\.\d{1,7}(?:(?:\.dev|\.beta|b)\d{1,8}|-insider)?$/;
const version: Field = (value) =>
  typeof value === "string" && versionPattern.test(value) ? value : "unknown";

const whole: Field = (value) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? String(Math.round(value))
    : "unknown";

const listOf =
  (words: readonly string[]): Field =>
  (value) =>
    (Array.isArray(value) &&
      words.filter((word) => value.includes(word)).join(", ")) ||
    "none";

const reasons = [
  // What Home Assistant and Spook answer.
  "not_found",
  "unauthorized",
  "home_assistant_too_old",
  "client_too_old",
  "server_too_old",
  "unknown_command",
  "invalid_response",
  "disconnected",
  "timeout",
  "conflict",
  "invalid_config",
  "not_editable",
  "storage_error",
  "negotiation_required",
  "create_conflict",
  "uncertain_delete",
  "uncertain_create",
  "uncertain_save",
  "error",
  "failed",
  "invalid_format",
  "unknown_error",
  "home_assistant_error",
  "service_validation_error",
  "not_supported",
  "not_allowed",
  "not_loaded",
  "too_large",
  "limit_exceeded",
  "template_error",
  // Why a connection ended or never began.
  "closed",
  "cancelled",
  "auth_invalid",
  "account_changed",
  "account_cancelled",
  "unproven",
  "not_accepted",
  "other_home",
  "unsure_home",
  "by_hand",
  "missing",
  "unconfigured",
  "inactive",
  "disabled",
  "outdated",
  // What the network says.
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "CERT_UNTRUSTED",
  "AbortError",
  "TimeoutError",
  "TypeError",
] as const;
export type Reason = (typeof reasons)[number];

const apps = [
  "Visual Studio Code",
  "Visual Studio Code - Insiders",
  "Visual Studio Code for the Web",
  "Code - OSS",
  "VSCodium",
  "code-server",
  "Cursor",
  "Windsurf",
];
const places = [
  "desktop",
  "browser",
  "Studio Code Server",
  "WSL",
  "SSH",
  "container",
  "Codespaces",
];
const systems = ["Windows", "macOS", "Linux"];
const steps = ["sign in", "renew sign-in", "connect"] as const;

// The names a home uses for what its Spook can do.
export const capabilityNames = [
  "action.schema",
  "automation.categories",
  "automation.create",
  "automation.delete",
  "automation.open",
  "automation.save",
  "automation.why_not",
  "dashboard.create",
  "dashboard.delete",
  "dashboard.icon",
  "dashboard.open",
  "dashboard.rename",
  "dashboard.routes",
  "dashboard.save",
  "dashboard.sources",
  "debug.scope",
  "editor.addresses",
  "editor.audit",
  "editor.categories",
  "editor.change_category",
  "editor.change_icon",
  "editor.change_labels",
  "editor.create_helper",
  "editor.dry_run",
  "editor.edit_category",
  "editor.esphome",
  "editor.files",
  "editor.fill_in_blueprint",
  "editor.find",
  "editor.folder",
  "editor.handoff",
  "editor.helper_hints",
  "editor.ignored",
  "editor.inspect",
  "editor.notes",
  "editor.ownership",
  "editor.preview_dashboard",
  "editor.reveal",
  "editor.run_now",
  "editor.search",
  "editor.search_scenes",
  "editor.validate",
  "editor.web_handoff",
  "entity.runs",
  "entity.why",
  "icons.catalog",
  "linked.run_summary",
  "linked.runs",
  "mdi.paths",
  "platform.schema",
  "recent.runs",
  "run.ending",
  "scene.create",
  "scene.delete",
  "scene.open",
  "scene.save",
  "script.create",
  "script.delete",
  "script.inspect",
  "script.open",
  "script.save",
  "target.registry",
  "template.check",
  "template.format",
  "template.functions",
  "xray.browse",
  "yaml.structure",
];

const entry = <Fields extends Record<string, Field>>(
  level: "info" | "warn",
  text: string,
  fields: Fields,
) => ({ level, text, fields });

const entries = {
  started: entry(
    "info",
    "Spook extension {extension} in {app} {editor}, {place} on {system}",
    {
      extension: version,
      app: oneOf(apps),
      editor: version,
      place: oneOf(places),
      system: oneOf(systems, "unknown"),
    },
  ),
  connected: entry(
    "info",
    "Connected to Home Assistant {homeassistant} with Spook {spook}, protocol {protocol}",
    { homeassistant: version, spook: version, protocol: whole },
  ),
  capabilities: entry("info", "This Spook can do: {capabilities}", {
    capabilities: listOf(capabilityNames),
  }),
  incapable: entry("info", "This Spook cannot do: {capabilities}", {
    capabilities: listOf(capabilityNames),
  }),
  notConnected: entry("info", "Not connected to a home", {}),
  lost: entry("warn", "Lost the connection: {reason}", {
    reason: oneOf(reasons),
  }),
  disconnected: entry("info", "Disconnected", {}),
  ready: entry("info", "The connection was ready after {milliseconds} ms", {
    milliseconds: whole,
  }),
  failed: entry("warn", "Could not {step}: {reason}, after {milliseconds} ms", {
    step: oneOf(steps),
    reason: oneOf(reasons),
    milliseconds: whole,
  }),
  requestFailed: entry(
    "warn",
    "{group}: {request} failed: {reason}, after {milliseconds} ms",
    {
      group: oneOf(activityGroups),
      request: oneOf(requestNames),
      reason: oneOf(reasons),
      milliseconds: whole,
    },
  ),
  requestSlow: entry("info", "{group}: {request} took {milliseconds} ms", {
    group: oneOf(activityGroups),
    request: oneOf(requestNames),
    milliseconds: whole,
  }),
};

type Entries = typeof entries;
export type EntryName = keyof Entries;
export type EntryFields<Name extends EntryName> = Record<
  keyof Entries[Name]["fields"],
  unknown
>;

export function line<Name extends EntryName>(
  name: Name,
  values: EntryFields<Name>,
) {
  const { text, fields } = entries[name];
  return text.replace(/\{(\w+)\}/g, (_, field: string) =>
    (fields as Record<string, Field>)[field](
      (values as Record<string, unknown>)[field],
    ),
  );
}

// The output channel, or whatever stands in for it.
export type LogSink = Record<"info" | "warn", (text: string) => void>;

type Kept = { time: string; text: string; same: string; repeats: number };
const keptLines = 40;
const kept: Kept[] = [];
let sink: LogSink | undefined;

export function note<Name extends EntryName>(
  name: Name,
  values: EntryFields<Name>,
) {
  const text = line(name, values);
  sink?.[entries[name].level](text);

  // A home that is away all night fails the same way every minute. That is one
  // thing to know, and it must not push out how it began.
  const same = text.replace(/\d+ ms/g, "ms");
  const last = kept.at(-1);
  const time = new Date().toISOString().slice(0, 19) + "Z";
  if (last?.same === same) {
    last.repeats++;
    last.text = text;
    return;
  }
  kept.push({ time, text, same, repeats: 1 });
  if (kept.length > keptLines) kept.shift();
}

export function openLog(output: LogSink) {
  sink = output;
  return {
    dispose() {
      if (sink === output) sink = undefined;
      kept.length = 0;
    },
  };
}

export function lastLines() {
  return kept.map(
    ({ time, text, repeats }) =>
      `${time} ${text}${repeats > 1 ? ` (${repeats} times)` : ""}`,
  );
}

function known(value: unknown): value is Reason {
  return (reasons as readonly unknown[]).includes(value);
}

// The text of an error can quote an address, so only its code or kind counts.
export function reasonOf(error: unknown): string {
  for (const cause of [error, error instanceof Error && error.cause]) {
    if (!(cause instanceof Error)) continue;
    for (const key of ["code", "issue", "name"] as const) {
      const value: unknown = key in cause && cause[key as keyof Error];
      if (known(value)) return value;
    }
  }
  return "other";
}

// Signing in without a word can also mean that somebody closed the prompt, so
// only a connection is worth a line when it works.
export async function timed<T>(
  step: (typeof steps)[number],
  work: () => PromiseLike<T>,
  signal?: AbortSignal,
): Promise<T> {
  const started = performance.now();
  const milliseconds = () => performance.now() - started;
  try {
    const result = await work();
    if (step === "connect") note("ready", { milliseconds: milliseconds() });
    return result;
  } catch (error) {
    note("failed", {
      step,
      reason: signal?.aborted ? "cancelled" : reasonOf(error),
      milliseconds: milliseconds(),
    });
    throw error;
  }
}
