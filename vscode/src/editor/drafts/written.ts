import { mapping } from "../../protocol/values.ts";

// Who Spook in Home Assistant knows for certain to have written a version.
// `since` has the versions they went on from: everything between one of those
// and this version was the same writer. An older Spook does not tell any of it.
export type Writer = "agent" | "vscode";
export type Authorship = { by: Writer; since: string[] };

// Only says who it was when all of the change since that version was theirs.
export function writerSince(
  { written }: { written?: Authorship },
  ...revisions: (string | undefined)[]
): Writer | undefined {
  if (!mapping(written) || !Array.isArray(written.since)) return;
  if (written.by !== "agent" && written.by !== "vscode") return;

  return revisions.some(
    (revision) => revision && written.since.includes(revision),
  )
    ? written.by
    : undefined;
}
