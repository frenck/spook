import { serverText, t } from "../../i18n.ts";
import { requireSpook } from "../too-old.ts";
import type { Remote } from "../../connection/session.ts";
import { syntaxFixes } from "./modern-syntax.ts";
import { mapping } from "../../protocol/values.ts";
import { parseDraft, parseMapping, type Draft } from "../drafts/draft.ts";
import { validationLocations } from "../navigation/yaml-path.ts";

type Issue = {
  code: string;
  path: (string | number)[];
  severity: "error" | "warning" | "info";
  message: string;
};
export type Finding = Issue &
  ReturnType<ReturnType<typeof validationLocations>>;

function invalid(): never {
  throw new Error(t("Spook returned an invalid draft validation result."));
}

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
    !path.every(
      (part) =>
        typeof part === "string" || (Number.isSafeInteger(part) && part >= 0),
    ) ||
    (severity !== "error" && severity !== "warning" && severity !== "info")
  )
    invalid();
  return { code, path, severity, message: serverText(message) };
}

export async function validateDraft(
  remote: Remote,
  draft: Pick<Draft, "home" | "kind" | "key" | "isNew">,
  text: string,
  asked = false,
) {
  if (remote.home !== draft.home)
    throw new Error(t("Connect to the home that owns this draft first."));
  // A new draft has no ID yet, only a key of our own that Home Assistant would
  // refuse. Without one, Spook checks it under the ID it would be saved with.
  const { kind } = draft;
  const key = draft.isNew ? undefined : draft.key;
  const config = parseDraft(text, kind);
  return validateConfig(remote, kind, key, text, config, asked);
}

export function validateSection(
  remote: Remote,
  section: { kind: "automation" | "script"; text: string },
  asked = false,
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
  return validateConfig(remote, kind, key, text, config, asked);
}

// To check a device, Home Assistant can install what its integration needs.
// Spook only lets it when somebody asked for the check.
async function validateConfig(
  remote: Remote,
  kind: Draft["kind"],
  key: string | undefined,
  text: string,
  config: Record<string, unknown>,
  asked: boolean,
) {
  requireSpook(remote, "editor.validate", "validate");
  const result = await remote.client.request<unknown>("spook/editor/validate", {
    kind,
    ...(key !== undefined && { key }),
    config,
    ...(asked && { check_devices: true }),
  });
  if (
    !mapping(result) ||
    !Array.isArray(result.issues) ||
    result.issues.length > 100 ||
    typeof result.truncated !== "boolean"
  )
    invalid();
  const locate = validationLocations(text);
  const findings: Finding[] = result.issues.map((raw) => {
    const item = issue(raw);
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
