import { validLinkId } from "../../connection/entity-link.ts";
import {
  compareText,
  countText,
  locale as displayLocale,
  t,
} from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { configuration } from "../configuration/paths.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import type { Integrations } from "./integrations.ts";
import {
  locationLabel,
  repairFile,
  type YamlLocation,
  yamlLocation,
  yamlLocations,
} from "./locations.ts";
import {
  type Clues,
  cluesIn,
  type Origin,
  originOf,
  type WrittenEntry,
} from "./origin.ts";
import { clip, headline, redact, safeLink } from "./redaction.ts";
import { exceptionType, shortTraceback, tracebackStart } from "./traceback.ts";

// Home Assistant keeps at most 50 log entries by default and can be told to
// keep more. A tree is not the place to read a thousand of them.
const maximumRepairs = 200;
const maximumLogs = 100;
const maximumMessages = 5;
const messageLimit = 2000;
const exceptionLimit = 12_000;

// Home Assistant has nothing below a warning. A note is only there to be read.
export type Severity = "critical" | "error" | "warning" | "note";

export type Repair = {
  key: string;
  domain: string;
  issueId: string;
  objectLabel?: string;
  document?: DocumentRef;
  location?: YamlLocation;
  severity: Severity;
  title: string;
  description?: string;
  fixable: boolean;
  ignored: boolean;
  created?: number;
  breaksIn?: string;
  link?: string;
  // The integration the repair is about, only when it is a real domain.
  integration?: string;
};

export type LogEntry = {
  key: string;
  level: string;
  logger: string;
  // Only when it is sure that the entry comes from it.
  integration?: string;
  // Absent when the home did not say enough about its integrations.
  origin?: Origin;
  source?: string;
  messages: string[];
  exception: string;
  // The type of the exception, like `KeyError`.
  raised?: string;
  count: number;
  first?: number;
  last?: number;
};

type ReadEntry = LogEntry & { clues: Clues };

export type Section<T> =
  { status: "ready"; items: T[] } | { status: "unavailable"; reason: string };

export type Snapshot = {
  repairs: Section<Repair>;
  logs: Section<LogEntry>;
};

// How far back a log entry may have last happened and still be shown.
// Repairs have no such filter: one from last month is as broken as today's.
export type LogPeriod = "15m" | "1h" | "6h" | "24h";

export const logPeriods: Record<LogPeriod, { label: string; span: number }> = {
  "15m": { label: "Last 15 minutes", span: 15 * 60_000 },
  "1h": { label: "Last hour", span: 60 * 60_000 },
  "6h": { label: "Last 6 hours", span: 6 * 60 * 60_000 },
  "24h": { label: "Last 24 hours", span: 24 * 60 * 60_000 },
};

export type Filters = {
  // Hides warnings in both repairs and logs.
  errorsOnly: boolean;
  ignored: boolean;
  text: string;
  // Absent means any time.
  period?: LogPeriod;
  integration?: string;
};

export const noFilters: Filters = {
  errorsOnly: false,
  ignored: false,
  text: "",
};

export function filtered(filters: Filters) {
  return (
    filters.errorsOnly ||
    filters.ignored ||
    !!filters.text ||
    !!filters.period ||
    !!filters.integration
  );
}

const severityRank: Record<Severity, number> = {
  critical: 3,
  error: 2,
  warning: 1,
  note: 0,
};

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function milliseconds(value: unknown) {
  if (typeof value === "number" && value > 0 && value <= 8.64e12)
    return Math.round(value * 1000);
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
}

export function placeholders(value: unknown) {
  const result: Record<string, string> = {};
  if (!mapping(value)) return result;
  for (const [key, item] of Object.entries(value))
    if (typeof item === "string" || typeof item === "number")
      result[key] = String(item);
  return result;
}

// Translations carry `{name}` placeholders, and sometimes ICU plural syntax
// that is not worth interpreting here. Those fall back to a plain title.
export function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    Object.hasOwn(values, key) ? values[key] : whole,
  );
}

function humanize(key: string) {
  const words = key.replace(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

// A domain goes into a Home Assistant address, so only what looks like one
// counts. The core integration has no page worth opening.
const domainPattern = /^[a-z0-9_]{1,64}$/;

function integrationDomain(value: string | undefined) {
  if (!value || !domainPattern.test(value) || value === "homeassistant") return;
  // Redaction would hide it in the tree, so it does not leave through a link.
  return redact(value) === value ? value : undefined;
}

export function integrationPage(domain: string | undefined) {
  const known = integrationDomain(domain);
  return known ? `config/integrations/integration/${known}` : undefined;
}

// Count rows, not repeated occurrences within a log entry.
export function integrationOptions(repairs: Repair[], logs: LogEntry[]) {
  const options = new Map<
    string,
    { domain: string; repairs: number; logs: number }
  >();
  function add(value: string | undefined, kind: "repairs" | "logs") {
    const domain = integrationDomain(value);
    if (!domain) return;
    let entry = options.get(domain);
    if (!entry) {
      entry = { domain, repairs: 0, logs: 0 };
      options.set(domain, entry);
    }
    entry[kind]++;
  }
  for (const repair of repairs) add(repair.integration, "repairs");
  for (const entry of logs) add(entry.integration, "logs");
  return [...options.values()].sort((a, b) => compareText(a.domain, b.domain));
}

function severity(domain: string, issueId: string, value: unknown): Severity {
  // Spook says hello after it is installed. That is not something to repair.
  if (domain === "spook" && issueId === "welcome") return "note";
  return value === "critical" || value === "error" ? value : "warning";
}

// Only use identifiers reported by the repair. Titles can collide, and
// descriptions can mention several other objects or include private data.
function dashboardPath(values: Record<string, string>) {
  if (!values.dashboard || !values.edit) return;
  const path = /^\/([a-z0-9_-]{1,128})\/[^/?#]*\?edit=1$/.exec(
    values.edit,
  )?.[1];
  if (path && redact(path) === path) return path;
}

function repairDocument(
  domain: string,
  issueDomain: string,
  values: Record<string, string>,
): DocumentRef | undefined {
  if (domain !== "spook") return;
  if (values.dashboard) {
    const id = dashboardPath(values);
    if (id && !values.entity_id && (!issueDomain || issueDomain === "lovelace"))
      return { kind: "dashboard", id };
    return;
  }
  const id = values.entity_id;
  if (!validLinkId("entity", id) || redact(id) !== id) return;
  const kind = id.split(".")[0];
  if (
    (kind === "automation" || kind === "script") &&
    (!issueDomain || issueDomain === kind)
  )
    return { kind, id };
}

function repairObject(values: Record<string, string>, location?: YamlLocation) {
  const id = values.entity_id;
  if (validLinkId("entity", id) && redact(id) === id) return id;
  const path = dashboardPath(values);
  if (path) return t("Dashboard") + " · " + path;
  if (location) return "YAML · " + location.path;
}

// Keep raw registry addresses and translations out of diagnostics, chat and webviews.
export const repairTargets = new WeakMap<
  Repair,
  {
    domain: string;
    issueId: string;
    prefix: string;
    translations: Record<string, unknown>;
    values: Record<string, string>;
  }
>();

export function parseRepairs(
  value: unknown,
  translations: Record<string, unknown> = {},
) {
  if (!mapping(value) || !Array.isArray(value.issues)) return;
  const repairs: Repair[] = [];
  const keys = new Map<string, number>();
  for (const item of value.issues) {
    if (repairs.length >= maximumRepairs) break;
    if (!mapping(item)) continue;
    const domain = text(item.domain);
    const issueId = text(item.issue_id);
    if (!domain || !issueId) continue;
    const translationKey = text(item.translation_key) || issueId;
    const prefix = `component.${domain}.issues.${translationKey}.`;
    const values = placeholders(item.translation_placeholders);
    const title = text(translations[prefix + "title"]);
    const description = text(translations[prefix + "description"]);
    const filledTitle = fill(title, values);
    const created = milliseconds(item.created);
    const breaksIn = text(item.breaks_in_ha_version);
    const issueDomain = text(item.issue_domain);
    // Different issue IDs can redact to the same value.
    const base = redact(domain + "/" + issueId);
    const index = keys.get(base) ?? 0;
    keys.set(base, index + 1);
    const document = repairDocument(domain, issueDomain, values);
    const body = description
      ? clip(redact(fill(description, values)), messageLimit)
      : undefined;
    let location: YamlLocation | undefined;
    if (domain === "http" && issueId === "yaml_still_present_after_migration") {
      location = { path: configuration, line: 1, section: "http" };
    } else if (values.config_file !== undefined) {
      if (redact(values.config_file) === values.config_file)
        location = yamlLocation(values.config_file, values.line ?? "1");
    } else if (
      body &&
      !document &&
      description.length <= messageLimit &&
      !/\.ya?ml\b/i.test(filledTitle) &&
      !yamlLocations([body]).length
    ) {
      // Only offer a literal that survives interpolation, redaction and clipping.
      const candidate = repairFile(description);
      if (candidate && repairFile(body)?.path === candidate.path)
        location = candidate;
    }
    const repair: Repair = {
      ...(location && { location }),
      ...(document && { document }),
      key: index + "/" + base,
      domain: redact(issueDomain || domain),
      issueId: redact(issueId),
      objectLabel: repairObject(values, location),
      severity: severity(domain, issueId, item.severity),
      title: clip(
        redact(
          filledTitle && !filledTitle.includes("{")
            ? filledTitle
            : humanize(translationKey),
        ),
        200,
      ),
      description: body,
      fixable: item.is_fixable === true,
      ignored:
        item.ignored === true || typeof item.dismissed_version === "string",
      created,
      breaksIn: breaksIn ? clip(redact(breaksIn), 40) : undefined,
      link: safeLink(item.learn_more_url),
      integration: integrationDomain(issueDomain || domain),
    };
    repairs.push(repair);
    if (repair.fixable && !repair.ignored)
      repairTargets.set(repair, {
        domain,
        issueId,
        prefix: prefix + "fix_flow.",
        translations,
        values,
      });
  }
  return repairs;
}

// All there is to go by when the home did not say which integrations it has.
function loggerIntegration(logger: string) {
  return integrationDomain(
    /^(?:homeassistant\.components|custom_components)\.([a-z0-9_]+)(?:\.|$)/.exec(
      logger,
    )?.[1],
  );
}

function sourceLabel(value: unknown) {
  if (!Array.isArray(value) || typeof value[0] !== "string" || !value[0])
    return;
  const line = typeof value[1] === "number" ? ":" + value[1] : "";
  return clip(redact(value[0]), 200) + line;
}

// Home Assistant logs what went wrong in a callback with the traceback in the
// message, and integrations do that too.
function withoutTraceback(message: string) {
  const start = ("\n" + message).indexOf("\n" + tracebackStart);
  if (start < 0) return { message, exception: "" };

  const exception = message.slice(start).trimEnd();
  return {
    message:
      message.slice(0, start).trim() ||
      exception.slice(exception.lastIndexOf("\n") + 1),
    exception,
  };
}

function writtenEntry(item: Record<string, unknown>): WrittenEntry {
  const logger = text(item.name);
  const exception = text(item.exception);
  const messages = (Array.isArray(item.message) ? item.message : [item.message])
    .filter((message): message is string => typeof message === "string")
    .slice(0, maximumMessages);
  if (exception || !messages.length) return { logger, messages, exception };

  const [first, ...others] = messages;
  const split = withoutTraceback(first);
  return {
    logger,
    messages: [split.message, ...others],
    exception: split.exception,
  };
}

// Says where the entries come from, now that the home said what it has.
export function placeLogs(
  logs: ReadEntry[],
  integrations: Integrations | undefined,
): LogEntry[] {
  return logs.map(({ clues, ...entry }) => {
    const origin = integrations && originOf(clues, integrations);
    if (!origin) return entry;

    const [first] = origin.integrations;
    const sure = origin.certainty === "sure" ? first.domain : undefined;
    return { ...entry, origin, integration: integrationDomain(sure) };
  });
}

// Before anybody knows where they come from. Hiding and cutting can take away
// what says that, so the clues are from before.
export function parseLogs(value: unknown) {
  if (!Array.isArray(value)) return;
  const logs: ReadEntry[] = [];
  const seen = new Map<string, number>();
  for (const item of value) {
    if (logs.length >= maximumLogs) break;
    if (!mapping(item)) continue;
    const written = writtenEntry(item);
    const logger = redact(written.logger);
    const messages = written.messages.map((message) =>
      clip(redact(message), messageLimit),
    );
    if (!logger || !messages.length) continue;
    const level = redact(text(item.level)).toUpperCase() || "ERROR";
    const source = sourceLabel(item.source);
    // Home Assistant has no identifier for an entry. The same logger can
    // report from the same line twice with a different root cause.
    const base = [logger, source ?? "", level].join("|");
    const duplicate = seen.get(base) ?? 0;
    seen.set(base, duplicate + 1);
    logs.push({
      key: duplicate ? base + "#" + duplicate : base,
      level,
      logger,
      integration: loggerIntegration(logger),
      clues: cluesIn(written),
      source,
      messages,
      exception: shortTraceback(written.exception, exceptionLimit),
      raised: exceptionType(written.exception),
      count:
        typeof item.count === "number" && item.count > 0
          ? Math.floor(item.count)
          : 1,
      first: milliseconds(item.first_occurred),
      last: milliseconds(item.timestamp),
    });
  }
  return logs;
}

export function logSeverity(level: string): Severity {
  if (level === "CRITICAL" || level === "FATAL") return "critical";
  return level === "ERROR" ? "error" : "warning";
}

function searchable(parts: (string | undefined)[]) {
  return parts.filter(Boolean).join("\n").toLowerCase();
}

function matches(haystack: string, query: string) {
  const needle = query.trim().toLowerCase();
  return !needle || haystack.includes(needle);
}

export function visibleRepairs(repairs: Repair[], filters: Filters) {
  const visible = repairs.filter(
    (repair) =>
      (!filters.integration || repair.integration === filters.integration) &&
      (filters.ignored || !repair.ignored) &&
      (!filters.errorsOnly ||
        severityRank[repair.severity] >= severityRank.error) &&
      matches(
        searchable([repair.title, repair.domain, repair.issueId]),
        filters.text,
      ),
  );
  return visible.sort(
    (a, b) =>
      severityRank[b.severity] - severityRank[a.severity] ||
      (b.created ?? 0) - (a.created ?? 0) ||
      compareText(a.title, b.title),
  );
}

// An entry without a time cannot be shown to be recent, so a period hides it.
function recent(entry: LogEntry, period: LogPeriod | undefined, now: number) {
  if (!period) return true;
  const when = entry.last ?? entry.first;
  return when !== undefined && when >= now - logPeriods[period].span;
}

// Home Assistant already answers newest first. Keep that order.
export function visibleLogs(
  logs: LogEntry[],
  filters: Filters,
  now = Date.now(),
) {
  return logs.filter(
    (entry) =>
      (!filters.integration || entry.integration === filters.integration) &&
      (!filters.errorsOnly || logSeverity(entry.level) !== "warning") &&
      recent(entry, filters.period, now) &&
      matches(
        searchable([
          entry.integration,
          entry.logger,
          entry.source,
          ...entry.messages,
        ]),
        filters.text,
      ),
  );
}

// Count the same entries the tree would show, using one clock reading and
// applying text, severity and integration filters only once.
export function logPeriodCounts(
  logs: LogEntry[],
  filters: Filters,
  now = Date.now(),
) {
  const entries = visibleLogs(logs, { ...filters, period: undefined }, now);
  return (period?: LogPeriod) =>
    period
      ? entries.filter((entry) => recent(entry, period, now)).length
      : entries.length;
}

export function repairsSummary(
  repairs: Repair[],
  visible: Repair[],
  filters: Filters,
) {
  const ignored = repairs.filter((repair) => repair.ignored).length;
  const shown = visible.filter(({ severity }) => severity !== "note").length;
  const parts = [
    shown || filtered(filters)
      ? shown.toLocaleString(displayLocale)
      : t("All clear"),
  ];
  if (ignored && filters.ignored)
    parts.push(t("{0} ignored", ignored.toLocaleString(displayLocale)));
  else if (ignored)
    parts.push(t("{0} ignored hidden", ignored.toLocaleString(displayLocale)));
  return parts.join(" · ");
}

export function logsSummary(logs: LogEntry[], shown: number) {
  return shown === logs.length
    ? shown.toLocaleString(displayLocale)
    : t(
        "{0} of {1}",
        shown.toLocaleString(displayLocale),
        logs.length.toLocaleString(displayLocale),
      );
}

export function filterSummary(filters: Filters) {
  const parts: string[] = [];
  const domain = integrationDomain(filters.integration);
  if (domain) parts.push(t("integration {0}", domain));
  if (filters.errorsOnly) parts.push(t("warnings hidden"));
  if (filters.ignored) parts.push(t("showing ignored repairs"));
  if (filters.period)
    parts.push(
      t(
        "logs from the {0}",
        t(logPeriods[filters.period].label).toLocaleLowerCase(displayLocale),
      ),
    );
  if (filters.text) parts.push(t("matching “{0}”", clip(filters.text, 30)));
  return parts.join(" · ");
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// A clock time does not go stale while the view stays open, unlike "5 min ago".
export function clock(time: number | undefined, now: number) {
  if (time === undefined) return "";
  const when = new Date(time);
  const day = sameDay(when, new Date(now))
    ? {}
    : ({ day: "numeric", month: "short" } as const);
  return new Intl.DateTimeFormat(displayLocale, {
    ...day,
    hour: "2-digit",
    minute: "2-digit",
  }).format(when);
}

export function stamp(time: number | undefined) {
  return time === undefined
    ? ""
    : new Date(time)
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, " UTC");
}

export function repairDescription(repair: Repair) {
  const parts = [repair.domain];
  if (repair.ignored) parts.push(t("Ignored"));
  else if (repair.fixable) parts.push(t("Fixable"));
  return parts.join(" · ");
}

export function logTitle(entry: LogEntry) {
  return headline(entry.messages[0], 120) || entry.logger;
}

export function logDescription(entry: LogEntry, now: number, spoken = false) {
  const parts = [entry.integration ?? entry.logger];
  const when = clock(entry.last ?? entry.first, now);
  if (when)
    parts.push(entry.last === undefined ? t("First seen {0}", when) : when);
  if (spoken)
    parts.push(countText(entry.count, "{0} occurrence", "{0} occurrences"));
  else if (entry.count > 1)
    parts.push(`×${entry.count.toLocaleString(displayLocale)}`);
  return parts.join(" · ");
}

export function severityLabel(severity: Severity) {
  switch (severity) {
    case "critical":
      return t("Critical");
    case "error":
      return t("Error");
    case "warning":
      return t("Warning");
    case "note":
      return t("Note");
  }
}

// Only translate known log levels. A custom logger can supply arbitrary text.
export function levelLabel(level: string) {
  switch (level) {
    case "CRITICAL":
      return t("Critical").toLocaleUpperCase(displayLocale);
    case "ERROR":
      return t("Error").toLocaleUpperCase(displayLocale);
    case "WARNING":
      return t("Warning").toLocaleUpperCase(displayLocale);
    case "FATAL":
      return t("Fatal").toLocaleUpperCase(displayLocale);
    case "DEBUG":
      return t("Debug").toLocaleUpperCase(displayLocale);
    case "INFO":
      return t("Info").toLocaleUpperCase(displayLocale);
    default:
      return level;
  }
}

export function repairTooltip(repair: Repair) {
  const lines = [repair.title, ""];
  lines.push(`${severityLabel(repair.severity)} · ${repair.domain}`);
  if (repair.ignored) lines.push(t("Ignored in Home Assistant"));
  if (repair.fixable) lines.push(t("Can be fixed in Home Assistant"));
  if (repair.breaksIn) lines.push(t("Breaks in {0}", repair.breaksIn));
  return lines.join("\n");
}

export function logTooltip(entry: LogEntry) {
  const lines = [clip(entry.messages[0], 400), ""];
  lines.push(`${levelLabel(entry.level)} · ${entry.logger}`);
  if (entry.source) lines.push(entry.source);
  if (entry.count > 1)
    lines.push(countText(entry.count, "Seen {0} time", "Seen {0} times"));
  if (entry.exception) lines.push(t("Includes a traceback"));
  return lines.join("\n");
}

function field(label: string, value: string) {
  return t("{0}: {1}", label, value);
}

export function repairDetails(repair: Repair) {
  const lines = [
    `# ${repair.title}`,
    "",
    field(t("Severity"), severityLabel(repair.severity)),
    field(t("Integration"), repair.domain),
    field(t("Issue"), repair.issueId),
    field(t("Fixable in Home Assistant"), repair.fixable ? t("Yes") : t("No")),
    field(t("Ignored"), repair.ignored ? t("Yes") : t("No")),
  ];
  if (repair.created !== undefined)
    lines.push(field(t("Created"), stamp(repair.created)));
  if (repair.breaksIn) lines.push(field(t("Breaks in"), repair.breaksIn));
  if (repair.location)
    lines.push(field(t("Configuration"), locationLabel(repair.location)));
  if (repair.link) lines.push(field(t("Learn more"), repair.link));
  if (repair.description) lines.push("", repair.description);
  return lines.join("\n") + "\n";
}

export function logDetails(entry: LogEntry) {
  const lines = [
    field(t("Level"), levelLabel(entry.level)),
    field(t("Logger"), entry.logger),
  ];
  if (entry.source) lines.push(field(t("Source"), entry.source));
  lines.push(
    field(t("Occurrences"), entry.count.toLocaleString(displayLocale)),
  );
  if (entry.first !== undefined)
    lines.push(field(t("First"), stamp(entry.first)));
  if (entry.last !== undefined) lines.push(field(t("Last"), stamp(entry.last)));
  lines.push("", entry.messages.length > 1 ? t("Messages:") : t("Message:"));
  for (const [index, message] of entry.messages.entries())
    lines.push(
      entry.messages.length > 1
        ? `${(index + 1).toLocaleString(displayLocale)}. ${message}`
        : message,
    );
  if (entry.exception) lines.push("", t("Traceback:"), entry.exception);
  return lines.join("\n") + "\n";
}
