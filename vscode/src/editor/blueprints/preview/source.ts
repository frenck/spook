import type { Remote } from "../../../connection/session.ts";
import type { CompletionSource } from "../../completion/source.ts";
import { blueprintDomain } from "../../configuration/paths.ts";
import { readShared } from "../../shared-files/protocol.ts";

// Capture the draft's own connection. The server checks the operator's
// manifest on every read, including after a file has been unshared.
export function sharedBlueprint(remote: Remote) {
  return (path: string) => readShared(remote, path);
}

export async function readDefinition(
  source: CompletionSource,
  path: string,
): Promise<string | undefined> {
  const { kind, readBlueprint } = source;
  if (!readBlueprint || !kind || kind === "dashboard") return;
  const file = `blueprints/${kind}/${path}`;
  if (blueprintDomain(file) !== kind || !source.current()) return;
  const text = await readBlueprint(file).catch(() => undefined);
  if (source.current()) return text;
}
