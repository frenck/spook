import type { Position, Range, TextDocument } from "vscode";

import type { CompletionSource } from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import type { TargetKind } from "../targets/target-registry.ts";
import {
  type BlueprintInput,
  blueprintKind,
  type InstalledBlueprint,
} from "./catalog.ts";
import { managedInputEntities } from "./entity-inputs.ts";
import { installedBlueprints } from "./instance.ts";
import { type BlueprintPosition, blueprintPosition } from "./position.ts";
import { inventoryKind } from "./value-suggestions.ts";

export function inputWord(doc: TextDocument, position: Position) {
  return doc.getWordRangeAtPosition(position, /[\p{L}\p{M}\p{N}_.-]+/u);
}

// A completion probe can also match a prefix. A hover needs the entire ID.
export function inputTargetKind(
  spot: BlueprintPosition,
  input: BlueprintInput,
  id: string,
  start: number,
) {
  if (
    spot.kind !== "value" ||
    spot.start + spot.quote.length !== start ||
    spot.end - spot.quote.length !== start + id.length
  )
    return;
  const kind = inventoryKind(spot, input);
  if (kind === "entity" && !/^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/.test(id)) return;
  return kind;
}

// The entity, device or place that the value under the cursor names.
export function inputTarget(
  doc: TextDocument,
  position: Position,
  source: CompletionSource,
  index: Map<string, InstalledBlueprint>,
) {
  const range = inputWord(doc, position);
  if (!range) return;
  const spot = blueprintPosition(
    source.text,
    doc.offsetAt(range.end) - source.start,
  );
  const id = doc.getText(range);
  const start = doc.offsetAt(range.start) - source.start;
  if (spot?.kind !== "value" && id.includes(".")) {
    const use = instance(source.text);
    const definition = use && index.get(use.path);
    if (
      use &&
      definition &&
      managedInputEntities(source.text, use, definition).some(
        (hit) => hit.start === start && hit.id === id,
      )
    )
      return { id, kind: "entity" as const, range };
  }
  if (spot?.kind !== "value") return;
  const field = index
    .get(spot.path)
    ?.inputs.find((input) => input.id === spot.input);
  if (!field) return;
  const kind = inputTargetKind(spot, field, id, start);
  if (kind) return { id, kind, range };
}

export async function managedInputTarget(
  doc: TextDocument,
  position: Position,
  source: CompletionSource,
  current: () => boolean,
): Promise<{ id: string; kind: TargetKind; range: Range } | undefined> {
  const kind = blueprintKind(source);
  const valid = () => current() && source.current();
  if (
    doc.uri.scheme !== "spook" ||
    !kind ||
    !source.data ||
    !valid() ||
    !source.text.includes("use_blueprint") ||
    !instance(source.text)
  )
    return;
  const index = await installedBlueprints(source.data, kind, source.text);
  if (index && valid()) return inputTarget(doc, position, source, index);
}
