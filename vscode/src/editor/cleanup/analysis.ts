import { t } from "../../i18n.ts";
import {
  cachedAnalysis,
  configurationYaml,
  type ConfigurationDocument,
} from "../configuration/sections.ts";
import { configurationSyntaxFixes } from "../validation/modern-syntax.ts";
import { cleanupRoots } from "./roots.ts";
import { deviceCleanup } from "./devices.ts";

export const suggestions = cachedAnalysis(configurationSyntaxFixes);

export function cleanupProblems(
  doc: ConfigurationDocument,
  domain: string | undefined,
  legacy: boolean,
  devices: boolean,
) {
  const issues = legacy
    ? suggestions(doc, domain).map(({ title, findings: [{ code, span }] }) => ({
        ...span,
        code,
        message: t("Legacy Home Assistant syntax. {0}.", title),
      }))
    : [];
  if (
    devices &&
    doc.getText().includes("device") &&
    !configurationYaml(doc).errors.length
  ) {
    for (const { root, kind } of cleanupRoots(doc, domain)) {
      for (const problem of deviceCleanup(root, kind))
        issues.push({ ...problem, code: "cleanup.deviceTrigger" });
    }
  }
  return issues;
}
