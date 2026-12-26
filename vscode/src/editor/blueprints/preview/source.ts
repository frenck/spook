import type { Remote } from "../../../connection/session.ts";
import type { CompletionSource } from "../../completion/source.ts";
import { blueprintDomain } from "../../configuration/paths.ts";
import { readPart } from "../../configuration-folder/protocol.ts";

// The blueprint of a draft is a file of its home. The home decides each time
// if VS Code may read those. A blueprint that does not fit in one part is none.
export function homeBlueprint(remote: Remote) {
  return async (path: string) => {
    const { bytes, size } = await readPart(remote, { path });
    if (bytes.length < size) return;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  };
}

export async function readDefinition(
  source: CompletionSource,
  path: string,
): Promise<string | undefined> {
  const { kind, readBlueprint } = source;
  if (!readBlueprint || !kind || kind === "dashboard") return;
  const file = `blueprints/${kind}/${path}`;
  if (blueprintDomain(file) !== kind || !source.current()) return;
  // The preview says it when there is no text.
  const text = await readBlueprint(file).catch(() => undefined);
  if (source.current()) return text;
}
