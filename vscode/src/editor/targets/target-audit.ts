import { overlayFiles, type SearchFile } from "../search/home-search.ts";
import {
  needsRepair,
  targetIssues,
  type Inventory,
  type TargetIssue,
} from "./target-health.ts";
import { scanTargets } from "./target-references.ts";

type Finding = {
  file: SearchFile;
  issue: TargetIssue;
  line: number;
  column: number;
};

export async function auditTargets(
  saved: { files: SearchFile[]; truncated: boolean },
  open: SearchFile[],
  inventory: Inventory,
  cancelled: () => boolean,
) {
  const files = overlayFiles(saved.files, open);
  const findings: Finding[] = [];
  let skipped = 0;
  let truncated = saved.truncated;
  for (const [index, file] of files.entries()) {
    if (index && index % 10 === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    if (cancelled()) return;
    if (findings.length >= 1000) {
      truncated = true;
      break;
    }
    const refs = scanTargets(file.text, file.ref.kind);
    if (!refs) {
      skipped++;
      continue;
    }
    const issues = targetIssues(refs, inventory);
    // References arrive in source order. Keep offsets linear on large dashboards.
    let line = 0;
    let start = 0;
    let next = file.text.indexOf("\n");
    for (const issue of issues) {
      if (findings.length >= 1000) {
        truncated = true;
        break;
      }
      while (next >= 0 && next < issue.ref.start) {
        line++;
        start = next + 1;
        next = file.text.indexOf("\n", start);
      }
      findings.push({ file, issue, line, column: issue.ref.start - start });
    }
  }
  findings.sort(
    (a, b) => Number(needsRepair(b.issue)) - Number(needsRepair(a.issue)),
  );
  return { findings, skipped, truncated };
}
