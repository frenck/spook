import { Hover, type TextDocument, type Position } from "vscode";
import { targetCard } from "../../hover/hover-card.ts";
import { hoverContents, hoverImage } from "../../hover/hover-markdown.ts";
import type { ConfigurationSource } from "../workspace.ts";
import type { BlueprintHome } from "./editor.ts";
import { localPosition } from "./position.ts";
import { resolveBlueprint } from "./usage.ts";

// A string that resembles an entity ID in a text input is still just text.
// Check the local selector before asking the linked home for its catalog.
export async function entityHover(
  doc: TextDocument,
  position: Position,
  source: ConfigurationSource,
  live: BlueprintHome,
  current: () => boolean,
) {
  const offset = doc.offsetAt(position);
  if (
    !source.data
      .instanceIndex(source.path)
      ?.items.some(
        (item) =>
          item.inputStart !== undefined &&
          item.inputEnd !== undefined &&
          offset >= item.inputStart &&
          offset < item.inputEnd,
      )
  )
    return;
  const range = doc.getWordRangeAtPosition(
    position,
    /[a-z_][a-z0-9_]*\.[a-z0-9_]+/u,
  );
  if (!range) return;
  const id = doc.getText(range);
  const hit = localPosition(
    doc.getText(),
    doc.offsetAt(range.end),
    source.data.area(source.path),
  );
  if (!hit || hit.position.kind !== "value") return;
  const { field, input } = hit.position;
  const target = await resolveBlueprint(source, hit.item);
  const selector = target?.model?.inputs.get(input)?.selector;
  if (
    !current() ||
    !(
      (selector === "entity" && !field) ||
      (selector === "target" && field === "entity_id")
    )
  )
    return;
  const home = await live(doc);
  if (!home?.current() || !current()) return;
  const { data } = home;
  const [states, registry] = await Promise.all([
    data.entities(),
    data.targets(),
  ]);
  if (!home.current() || !current()) return;
  const state = states.find((entity) => entity.id === id);
  const entry = registry?.lookup("entity", id);
  if (!state && !entry) return;
  const card = targetCard("entity", entry ?? { id }, state);
  const image = await hoverImage(data, card, id);
  if (home.current() && current())
    return new Hover(hoverContents(card, image, data), range);
}
