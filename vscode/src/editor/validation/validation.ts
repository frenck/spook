import type { Remote } from "../../connection/session.ts";
import { syntaxFixes } from "./modern-syntax.ts";
import { mapping } from "../home/action-catalog.ts";
import { parseDraft, type Draft } from "../drafts/draft.ts";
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
  throw new Error("Spook returned an invalid draft validation result.");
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
  return { code, path, severity, message };
}

export async function validateDraft(
  remote: Remote,
  draft: Pick<Draft, "home" | "kind" | "key">,
  text: string,
) {
  if (remote.home !== draft.home)
    throw new Error("Connect to the home that owns this draft first.");
  if (!remote.client.result.capabilities.includes("editor.validate"))
    throw new Error(
      "Update Spook in Home Assistant and reconnect to validate drafts.",
    );
  const { kind, key } = draft;
  const config = parseDraft(text, kind);
  const result = await remote.client.request<unknown>("spook/editor/validate", {
    kind,
    key,
    config,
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
