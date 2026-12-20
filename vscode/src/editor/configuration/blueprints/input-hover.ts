import type { TextDocument, Position } from "vscode";
import { renderInputTarget } from "../../blueprints/input-hover.ts";
import type { ConfigurationSource } from "../workspace.ts";
import type { BlueprintHome } from "./editor.ts";
import { localPosition, includedPosition } from "./position.ts";
import { inputWord, inputTargetKind } from "../../blueprints/authoring.ts";
import { resolveBlueprint, selectorField } from "./usage.ts";

// A string that resembles an entity ID in a text input is still just text.
// Check the local selector before asking the linked home for its catalog.
export async function inputHover(
  doc: TextDocument,
  position: Position,
  source: ConfigurationSource,
  live: BlueprintHome,
  current: () => boolean,
) {
  const target = await localInputTarget(doc, position, source, current);
  if (!target) return;
  const { id, kind, range } = target;
  const home = await live(doc);
  if (!home?.current() || !current()) return;
  return renderInputTarget(
    home.data,
    kind,
    id,
    range,
    () => home.current() && current(),
  );
}

export function inBlueprintInput(source: ConfigurationSource, offset: number) {
  return (
    source.data.blueprintInputs.files.has(source.path) ||
    !!source.data
      .instanceIndex(source.path)
      ?.items.some(
        (item) =>
          item.inputStart !== undefined &&
          item.inputEnd !== undefined &&
          offset >= item.inputStart &&
          offset < item.inputEnd,
      )
  );
}

export async function localInputTarget(
  doc: TextDocument,
  position: Position,
  source: ConfigurationSource,
  current: () => boolean,
) {
  if (!inBlueprintInput(source, doc.offsetAt(position))) return;
  const file = source.data.blueprintInputs.files.get(source.path);
  const range = inputWord(doc, position);
  if (!range) return;
  const id = doc.getText(range);
  const hit = file
    ? {
        item: file.owner,
        position: includedPosition(doc.getText(), doc.offsetAt(range.end)),
      }
    : localPosition(
        doc.getText(),
        doc.offsetAt(range.end),
        source.data.area(source.path),
      );
  if (hit?.position?.kind !== "value") return;
  const spot = hit.position;
  const target = await resolveBlueprint(source, hit.item);
  const input = target?.model?.inputs.get(spot.input);
  if (!input || !current()) return;
  const kind = inputTargetKind(
    spot,
    selectorField(spot.input, input),
    id,
    doc.offsetAt(range.start),
  );
  if (!kind) return;
  return { id, kind, range };
}
