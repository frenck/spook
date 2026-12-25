import type { DocumentKind } from "../editor/drafts/draft.ts";
import { documentCatalog } from "../editor/workspace/document-picker.ts";
import { countText, locale } from "../i18n.ts";
import type { Remote } from "./session.ts";

function kindText(kind: DocumentKind, count: number) {
  switch (kind) {
    case "automation":
      return countText(count, "{0} automation", "{0} automations");
    case "script":
      return countText(count, "{0} script", "{0} scripts");
    case "scene":
      return countText(count, "{0} scene", "{0} scenes");
    case "dashboard":
      return countText(count, "{0} dashboard", "{0} dashboards");
  }
}

// What the person can open in this home, as the pickers list it. Only what was
// found is told: a kind that could not be read looks the same as an empty one.
export async function homeContents(remote: Remote) {
  const { documents } = await documentCatalog(remote);
  const counts = new Map<DocumentKind, number>([
    ["automation", 0],
    ["script", 0],
    ["scene", 0],
    ["dashboard", 0],
  ]);
  for (const { kind } of documents)
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  // A list of units has nothing between them in Chinese.
  return new Intl.ListFormat(locale, { style: "narrow" }).format(
    Array.from(counts)
      .filter(([, count]) => count)
      .map(([kind, count]) => kindText(kind, count)),
  );
}
