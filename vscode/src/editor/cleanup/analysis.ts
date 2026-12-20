import {
  cachedAnalysis,
  configurationYaml,
  documentSections,
  sectionMapping,
  type ConfigurationDocument,
} from "../configuration/sections.ts";
import { configurationSyntaxFixes } from "../validation/modern-syntax.ts";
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
        message: "Legacy Home Assistant syntax. " + title + ".",
      }))
    : [];
  if (
    devices &&
    doc.getText().includes("device") &&
    !configurationYaml(doc).errors.length
  ) {
    for (const section of documentSections(doc, domain)) {
      const root = sectionMapping(section);
      if (root)
        for (const problem of deviceCleanup(root, section.kind))
          issues.push({ ...problem, code: "cleanup.deviceTrigger" });
    }
  }
  return issues;
}
