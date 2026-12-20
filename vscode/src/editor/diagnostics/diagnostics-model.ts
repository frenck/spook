import { validLinkId } from "../../connection/entity-link.ts";
import { yamlLocation, type YamlLocation } from "./locations.ts";
import { mapping } from "../../protocol/values.ts";
import { clip, headline, redact, safeLink } from "./redaction.ts";

// Home Assistant keeps at most 50 log entries by default and can be told to
// keep more. A tree is not the place to read a thousand of them.
const maximumRepairs = 200;
const maximumLogs = 100;
const maximumMessages = 5;
const messageLimit = 2000;
const exceptionLimit = 12_000;

export type Severity = "critical" | "error" | "warning";

export interface Repair {
  key: string;
  domain: string;
  issueId: string;
  objectLabel?: string;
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
}

export interface LogEntry {
  key: string;
  level: string;
  logger: string;
  integration?: string;
  source?: string;
  messages: string[];
  exception: string;
  count: number;
  first?: number;
  last?: number;
}

export type Section<T> =
  { status: "ready"; items: T[] } | { status: "unavailable"; reason: string };

export interface Snapshot {
  repairs: Section<Repair>;
  logs: Section<LogEntry>;
}

// How far back a log entry may have last happened and still be shown.
// Repairs have no such filter: one from last month is as broken as today's.
export type LogPeriod = "15m" | "1h" | "6h" | "24h";

export const logPeriods: Record<LogPeriod, { label: string; span: number }> = {
  "15m": { label: "Last 15 minutes", span: 15 * 60_000 },
  "1h": { label: "Last hour", span: 60 * 60_000 },
  "6h": { label: "Last 6 hours", span: 6 * 60 * 60_000 },
  "24h": { label: "Last 24 hours", span: 24 * 60 * 60_000 },
};

export interface Filters {
  // Hides warnings in both repairs and logs.
  errorsOnly: boolean;
  ignored: boolean;
  text: string;
  // Absent means any time.
  period?: LogPeriod;
  integration?: string;
}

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

function placeholders(value: unknown) {
  const result: Record<string, string> = {};
  if (!mapping(value)) return result;
  for (const [key, item] of Object.entries(value))
    if (typeof item === "string" || typeof item === "number")
      result[key] = String(item);
  return result;
}

// Translations carry `{name}` placeholders, and sometimes ICU plural syntax
// that is not worth interpreting here. Those fall back to a plain title.
function fill(template: string, values: Record<string, string>) {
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
  return [...options.values()].sort((a, b) => a.domain.localeCompare(b.domain));
}

function severity(value: unknown): Severity {
  return value === "critical" || value === "error" ? value : "warning";
}

// Only use identifiers reported by the repair. Titles can collide, and
// descriptions can mention several other objects or include private data.
function repairObject(values: Record<string, string>, location?: YamlLocation) {
  const id = values.entity_id;
  if (validLinkId("entity", id) && redact(id) === id) return id;
  if (values.dashboard && values.edit) {
    const path = /^\/([a-z0-9_-]{1,128})\/[^/?#]*\?edit=1$/.exec(
      values.edit,
    )?.[1];
    if (path && redact(path) === path) return "Dashboard · " + path;
  }
  if (location) return "YAML · " + location.path;
}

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
    const file = values.config_file;
    const line = values.line;
    const location =
      file && line ? yamlLocation(redact(file), line) : undefined;
    repairs.push({
      ...(location && { location }),
      key: index + "/" + base,
      domain: redact(issueDomain || domain),
      issueId: redact(issueId),
      objectLabel: repairObject(values, location),
      severity: severity(item.severity),
      title: clip(
        redact(
          filledTitle && !filledTitle.includes("{")
            ? filledTitle
            : humanize(translationKey),
        ),
        200,
      ),
      description: description
        ? clip(redact(fill(description, values)), messageLimit)
        : undefined,
      fixable: item.is_fixable === true,
      ignored:
        item.ignored === true || typeof item.dismissed_version === "string",
      created,
      breaksIn: breaksIn ? clip(redact(breaksIn), 40) : undefined,
      link: safeLink(item.learn_more_url),
      integration: integrationDomain(issueDomain || domain),
    });
  }
  return repairs;
}

function integration(logger: string) {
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

export function parseLogs(value: unknown) {
  if (!Array.isArray(value)) return;
  const logs: LogEntry[] = [];
  const seen = new Map<string, number>();
  for (const item of value) {
    if (logs.length >= maximumLogs) break;
    if (!mapping(item)) continue;
    const logger = redact(text(item.name));
    const messages = (
      Array.isArray(item.message) ? item.message : [item.message]
    )
      .filter((message): message is string => typeof message === "string")
      .slice(0, maximumMessages)
      .map((message) => clip(redact(message), messageLimit));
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
      integration: integration(logger),
      source,
      messages,
      exception: clip(redact(text(item.exception)), exceptionLimit),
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
      (!filters.errorsOnly || repair.severity !== "warning") &&
      matches(
        searchable([repair.title, repair.domain, repair.issueId]),
        filters.text,
      ),
  );
  return visible.sort(
    (a, b) =>
      severityRank[b.severity] - severityRank[a.severity] ||
      (b.created ?? 0) - (a.created ?? 0) ||
      a.title.localeCompare(b.title),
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
        searchable([entry.logger, entry.source, ...entry.messages]),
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
  shown: number,
  filters: Filters,
) {
  const ignored = repairs.filter((repair) => repair.ignored).length;
  const parts = [String(shown)];
  if (ignored && filters.ignored) parts.push(`${ignored} ignored`);
  else if (ignored) parts.push(`${ignored} ignored hidden`);
  return parts.join(" · ");
}

export function logsSummary(logs: LogEntry[], shown: number) {
  return shown === logs.length ? String(shown) : `${shown} of ${logs.length}`;
}

export function filterSummary(filters: Filters) {
  const parts: string[] = [];
  const domain = integrationDomain(filters.integration);
  if (domain) parts.push("integration " + domain);
  if (filters.errorsOnly) parts.push("warnings hidden");
  if (filters.ignored) parts.push("showing ignored repairs");
  if (filters.period)
    parts.push(
      `logs from the ${logPeriods[filters.period].label.toLowerCase()}`,
    );
  if (filters.text) parts.push(`matching “${clip(filters.text, 30)}”`);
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
export function clock(
  time: number | undefined,
  now: number,
  locale?: string,
  timeZone?: string,
) {
  if (time === undefined) return "";
  const when = new Date(time);
  const today = timeZone
    ? new Intl.DateTimeFormat("en-CA", { timeZone }).format(when) ===
      new Intl.DateTimeFormat("en-CA", { timeZone }).format(now)
    : sameDay(when, new Date(now));
  return new Intl.DateTimeFormat(
    locale,
    today
      ? { hour: "2-digit", minute: "2-digit", timeZone }
      : {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          timeZone,
        },
  ).format(when);
}

function stamp(time: number | undefined) {
  return time === undefined
    ? ""
    : new Date(time)
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, " UTC");
}

export function repairDescription(repair: Repair) {
  const parts = [repair.domain];
  if (repair.ignored) parts.push("Ignored");
  else if (repair.fixable) parts.push("Fixable");
  return parts.join(" · ");
}

export function logTitle(entry: LogEntry) {
  return headline(entry.messages[0], 120) || entry.logger;
}

export function logDescription(entry: LogEntry, now: number, spoken = false) {
  const parts = [entry.integration ?? entry.logger];
  const when = clock(entry.last ?? entry.first, now);
  if (when) parts.push(entry.last === undefined ? "First seen " + when : when);
  if (spoken)
    parts.push(
      entry.count === 1 ? "1 occurrence" : `${entry.count} occurrences`,
    );
  else if (entry.count > 1) parts.push(`×${entry.count}`);
  return parts.join(" · ");
}

function capitalize(value: string) {
  return value[0].toUpperCase() + value.slice(1);
}

export function repairTooltip(repair: Repair) {
  const lines = [repair.title, ""];
  lines.push(`${capitalize(repair.severity)} · ${repair.domain}`);
  if (repair.ignored) lines.push("Ignored in Home Assistant");
  if (repair.fixable) lines.push("Can be fixed in Home Assistant");
  if (repair.breaksIn) lines.push(`Breaks in ${repair.breaksIn}`);
  return lines.join("\n");
}

export function logTooltip(entry: LogEntry) {
  const lines = [clip(entry.messages[0], 400), ""];
  lines.push(`${entry.level} · ${entry.logger}`);
  if (entry.source) lines.push(entry.source);
  if (entry.count > 1) lines.push(`Seen ${entry.count} times`);
  if (entry.exception) lines.push("Includes a traceback");
  return lines.join("\n");
}

export function repairDetails(repair: Repair) {
  const lines = [
    `# ${repair.title}`,
    "",
    `Severity: ${capitalize(repair.severity)}`,
    `Integration: ${repair.domain}`,
    `Issue: ${repair.issueId}`,
    `Fixable in Home Assistant: ${repair.fixable ? "yes" : "no"}`,
    `Ignored: ${repair.ignored ? "yes" : "no"}`,
  ];
  if (repair.created !== undefined)
    lines.push(`Created: ${stamp(repair.created)}`);
  if (repair.breaksIn) lines.push(`Breaks in: ${repair.breaksIn}`);
  if (repair.location)
    lines.push(
      `Configuration: ${repair.location.path}, line ${repair.location.line}`,
    );
  if (repair.link) lines.push(`Learn more: ${repair.link}`);
  if (repair.description) lines.push("", repair.description);
  return lines.join("\n") + "\n";
}

export function logDetails(entry: LogEntry) {
  const lines = [`Level: ${entry.level}`, `Logger: ${entry.logger}`];
  if (entry.source) lines.push(`Source: ${entry.source}`);
  lines.push(`Occurrences: ${entry.count}`);
  if (entry.first !== undefined) lines.push(`First: ${stamp(entry.first)}`);
  if (entry.last !== undefined) lines.push(`Last: ${stamp(entry.last)}`);
  lines.push("", entry.messages.length > 1 ? "Messages:" : "Message:");
  for (const [index, message] of entry.messages.entries())
    lines.push(
      entry.messages.length > 1 ? `${index + 1}. ${message}` : message,
    );
  if (entry.exception) lines.push("", "Traceback:", entry.exception);
  return lines.join("\n") + "\n";
}
