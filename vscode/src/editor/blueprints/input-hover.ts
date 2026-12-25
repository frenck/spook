import { Hover, type Range } from "vscode";

import type { HomeData } from "../home/home-data.ts";
import { targetCard } from "../hover/hover-card.ts";
import { hoverContents, hoverImage } from "../hover/hover-markdown.ts";
import type { TargetKind } from "../targets/target-registry.ts";

export async function renderInputTarget(
  data: HomeData,
  kind: TargetKind,
  id: string,
  range: Range,
  current: () => boolean,
) {
  const [states, registry] = await Promise.all([
    kind === "entity" ? data.entities() : [],
    data.targets(),
  ]);
  if (!current()) return;
  const state = states.find((entity) => entity.id === id);
  const entry = registry?.lookup(kind, id);
  if (!state && !entry) return;
  const card = targetCard(kind, entry ?? { id }, state);
  const image = await hoverImage(data, card, id);
  if (current()) return new Hover(hoverContents(card, image, data), range);
}
