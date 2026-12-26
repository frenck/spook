import { overlayFiles, type SearchFile } from "../search/home-search.ts";
import {
  type Answer,
  type Item,
  itemId,
  itemKinds,
  uses,
  verdict,
} from "./ignore/ignored.ts";
import {
  type Inventory,
  needsRepair,
  type TargetIssue,
  targetIssues,
} from "./target-health.ts";
import { scanTargets } from "./target-references.ts";

export type Finding = {
  file: SearchFile;
  issue: TargetIssue;
  line: number;
  column: number;
};

// What the panel answers about the items in this list. A scene has no targets
// here, so there is nothing to ask about it.
export function auditedItem({ ref, key }: SearchFile): Item | undefined {
  const kind = itemKinds.find((known) => known === ref.kind);
  return kind && { kind, key };
}

export async function auditTargets(
  saved: { files: SearchFile[]; truncated: boolean },
  open: SearchFile[],
  inventory: Inventory,
  cancelled: () => boolean,
  answers: ReadonlyMap<string, Answer> = new Map(),
) {
  const files = overlayFiles(saved.files, open);
  const inHome = new Map(
    saved.files.map((file) => [file.ref.kind + ":" + file.key, file.text]),
  );
  const findings: Finding[] = [];
  const ignored: Finding[] = [];
  let skipped = 0;
  let limited = false;
  for (const [index, file] of files.entries()) {
    if (index && index % 10 === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    if (cancelled()) return;
    if (limited) break;
    const refs = scanTargets(file.text, file.ref.kind);
    if (!refs) {
      skipped++;
      continue;
    }
    const issues = targetIssues(refs, inventory);
    const item = auditedItem(file);
    const answer = item && answers.get(itemId(item));
    const original = inHome.get(file.ref.kind + ":" + file.key) ?? "";
    // References arrive in source order. Keep offsets linear on large dashboards.
    let line = 0;
    let start = 0;
    let next = file.text.indexOf("\n");
    for (const issue of issues) {
      if (findings.length >= 1000) {
        limited = true;
        break;
      }
      while (next >= 0 && next < issue.ref.start) {
        line++;
        start = next + 1;
        next = file.text.indexOf("\n", start);
      }
      const { kind, id } = issue.ref;
      const quiet =
        issue.status === "missing" &&
        verdict(answer, { finds: kind, id }, () => uses(original, id) > 0)
          .state !== "shown";
      (quiet ? ignored : findings).push({
        file,
        issue,
        line,
        column: issue.ref.start - start,
      });
    }
  }
  findings.sort(
    (a, b) => Number(needsRepair(b.issue)) - Number(needsRepair(a.issue)),
  );
  return { findings, ignored, skipped, limited, truncated: saved.truncated };
}
