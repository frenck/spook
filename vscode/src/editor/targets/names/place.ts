import type { TextDocument } from "vscode";

import { mapping } from "../../../protocol/values.ts";
import { docOfLink } from "../../hover/linked-doc.ts";

// Where a link in a hover points. The cursor can be anywhere else.
export type TargetPlace = { uri: string; version: number; offset: number };

// A menu gives its own arguments, and those say nothing of a place.
export function targetPlace(value: unknown): TargetPlace | undefined {
  if (
    mapping(value) &&
    typeof value.uri === "string" &&
    typeof value.version === "number" &&
    typeof value.offset === "number"
  )
    return { uri: value.uri, version: value.version, offset: value.offset };
}

export function docOfPlace(link: TargetPlace, docs: readonly TextDocument[]) {
  const doc = docOfLink(link.uri, docs);
  return doc?.version === link.version ? doc : undefined;
}
