import { problemFixes } from "../yaml/problem-fixes.ts";
import type { ConfigurationFile } from "./file-providers.ts";
import type { ConfigurationSource } from "./workspace.ts";

// Fixes that need to know what the file is in the configuration.
export function fileFixes(
  local: ConfigurationFile,
  code: string,
  find: Parameters<typeof problemFixes<ConfigurationSource>>[2],
) {
  return problemFixes(
    code,
    async (doc) => {
      if (doc !== local.doc) return;
      const source = await local.source(doc);
      if (source?.current()) return source;
    },
    find,
  );
}
