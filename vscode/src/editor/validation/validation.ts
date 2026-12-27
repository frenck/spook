import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { listText, serverText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { type Draft, parseDraft, parseMapping } from "../drafts/draft.ts";
import { validationLocations } from "../navigation/yaml-path.ts";
import { requireSpook } from "../too-old.ts";
import { syntaxFixes } from "./modern-syntax.ts";

type Issue = {
  code: string;
  path: (string | number)[];
  severity: "error" | "warning" | "info";
  message: string;
};
export type Finding = Issue &
  ReturnType<ReturnType<typeof validationLocations>>;

// An integration of a device in the draft, that Home Assistant does not use yet.
export type NeededIntegration = { domain: string; name: string };

// Home Assistant checked nothing: it would have to set these up for it.
export class NotLoaded extends Error {
  readonly needed: NeededIntegration[];

  constructor(needed: NeededIntegration[]) {
    super(
      t(
        "Checking this can make Home Assistant set up or install something for {0}.",
        listText(needed.map(({ name }) => name)),
      ),
    );
    this.needed = needed;
  }
}

function invalid(): never {
  throw new Error(t("Spook returned an invalid draft validation result."));
}

const isPathPart = (part: unknown): part is string | number =>
  typeof part === "string" ||
  (typeof part === "number" && Number.isSafeInteger(part) && part >= 0);

function issue(raw: unknown): Issue {
  if (!mapping(raw)) invalid();
  const { code, path, message, severity } = raw;
  if (
    typeof code !== "string" ||
    !/^[a-z0-9_]{1,100}$/.test(code) ||
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 1024 ||
    !Array.isArray(path) ||
    path.length > 64 ||
    !path.every(isPathPart) ||
    (severity !== "error" && severity !== "warning" && severity !== "info")
  )
    invalid();
  return { code, path, severity, message: serverText(message) };
}

export async function validateDraft(
  remote: Remote,
  draft: Pick<Draft, "home" | "kind" | "key" | "isNew">,
  text: string,
  approved: string[] = [],
) {
  if (remote.home !== draft.home)
    throw new Error(t("Connect to the home that owns this draft first."));
  // A new draft has no ID yet, only a key of our own that Home Assistant would
  // refuse. Without one, Spook checks it under the ID it would be saved with.
  const { kind } = draft;
  const key = draft.isNew ? undefined : draft.key;
  const config = parseDraft(text, kind);
  return validateConfig(remote, { kind, key, text, config }, approved);
}

export function validateSection(
  remote: Remote,
  section: { kind: "automation" | "script"; text: string },
  approved: string[] = [],
) {
  const { kind, text } = section;
  const config = parseMapping(text);
  // File automations can omit their ID. The editor validator requires a
  // separate key even though this request never looks up or saves an item.
  let key = "spook_file_check";
  if (kind === "automation" && Object.hasOwn(config, "id")) {
    if (typeof config.id !== "string" && typeof config.id !== "number")
      throw new Error(t("Use a string or number for the automation ID."));
    key = String(config.id);
    delete config.id;
  }
  return validateConfig(remote, { kind, key, text, config }, approved);
}

function neededIn(raw: unknown): NeededIntegration[] {
  if (!Array.isArray(raw) || !raw.length) invalid();
  return raw.map((integration) => {
    if (!mapping(integration)) invalid();
    const { domain, name } = integration;
    if (typeof domain !== "string" || typeof name !== "string") invalid();
    return { domain, name: displayName(name, domain) };
  });
}

// To check a device, Home Assistant can install what its integration needs.
// Spook only lets it for the integrations that got a yes.
async function validateConfig(
  remote: Remote,
  {
    kind,
    key,
    text,
    config,
  }: {
    kind: Draft["kind"];
    key?: string;
    text: string;
    config: Record<string, unknown>;
  },
  approved: string[],
) {
  requireSpook(remote, "editor.validate", "validate");
  const result = await remote.client.request<unknown>("spook/editor/validate", {
    kind,
    ...(key !== undefined && { key }),
    config,
    ...(approved.length && { check_devices: approved }),
  });
  if (!mapping(result)) invalid();
  if (result.not_loaded !== undefined)
    throw new NotLoaded(neededIn(result.not_loaded));
  if (
    !Array.isArray(result.issues) ||
    result.issues.length > 100 ||
    typeof result.truncated !== "boolean"
  )
    invalid();
  // Most drafts are fine, and then there is no place to look for.
  let locate: ReturnType<typeof validationLocations> | undefined;
  const findings: Finding[] = result.issues.map((raw) => {
    const item = issue(raw);
    locate ??= validationLocations(text);
    const location = locate(item.path);
    if (item.severity !== "error" && location.exact && location.key)
      location.span = location.key;
    return { ...item, ...location };
  });
  return {
    findings,
    truncated: result.truncated,
    fixes: syntaxFixes(text, kind, config, findings),
  };
}
