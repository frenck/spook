import type { TabAddress } from "../drafts/restore.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { filePath } from "../workspace/workspace-model.ts";
import type { SearchFile } from "./home-search.ts";

function searchable({ ref, key }: TabAddress) {
  if (
    !ref ||
    typeof ref.id !== "string" ||
    typeof key !== "string" ||
    !key.trim()
  )
    return false;
  // Until creation, the ID is only a display label. Reopen by local identity.
  if (key.startsWith("new:"))
    return ["automation", "script", "dashboard"].includes(ref.kind);
  try {
    filePath(ref);
    return ref.kind !== "dashboard" || key === ref.id;
  } catch {
    // An address that no file can have.
    return false;
  }
}

export async function recoveredFiles(
  home: string,
  files: Pick<DraftFiles, "copies">,
  current: () => boolean,
): Promise<{ files: SearchFile[]; truncated: boolean }> {
  const recovered: SearchFile[] = [];
  let truncated = false;
  const copies = await files.copies(home, current, searchable);
  if (!current()) return { files: [], truncated: false };
  for (const { local, text } of copies) {
    const { ref, key } = local;
    // Even an empty or unreadable copy must hide obsolete saved matches.
    if (text === undefined) {
      truncated = true;
      recovered.push({ ref, key, text: "" });
    } else recovered.push({ ref, key, text, local });
  }
  return { files: recovered, truncated };
}
