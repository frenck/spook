import { isMap, isNode, parseDocument, visit, type YAMLMap } from "yaml";

import { countText, listText, t } from "../../../i18n.ts";
import { automationSlots } from "../../automations/automation-rows.ts";
import {
  type Section,
  sections,
  sectionYaml,
} from "../../configuration/sections.ts";
import { placeholders } from "../../configuration/tags.ts";
import { cardSlots } from "../../dashboards/card-position.ts";
import { safeMaps } from "../../dashboards/reference-source.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import type { TargetReference } from "../target-references.ts";
import type { TargetDocument } from "../target-repairs.ts";

type PlaceKind = "trigger" | "condition" | "action" | "card" | "template";
export type Place = {
  kind: PlaceKind;
  start: number;
  end: number;
  row?: YAMLMap;
  // Where the section of its row starts in the document.
  offset: number;
};

function* rowPlaces(
  root: YAMLMap,
  kind: DocumentKind,
): Generator<[PlaceKind, YAMLMap]> {
  if (kind === "dashboard") {
    for (const card of cardSlots(root, safeMaps(root))) yield ["card", card];
    return;
  }
  for (const [section, row] of automationSlots(root, kind)) {
    if (section === "step") yield ["action", row];
    if (section === "trigger" || section === "condition") yield [section, row];
  }
}

function placesIn(
  text: string,
  kind: DocumentKind,
  offset: number,
  doc = parseDocument(text, {
    stringKeys: true,
    customTags: placeholders,
    logLevel: "error",
    prettyErrors: false,
  }),
) {
  const places: Place[] = [];
  if (!isMap(doc.contents)) return places;

  for (const [place, row] of rowPlaces(doc.contents, kind)) {
    if (!row.range) continue;
    const [start, end] = row.range;
    places.push({
      kind: place,
      start: offset + start,
      end: offset + end,
      row,
      offset,
    });
  }
  visit(doc, {
    Scalar(_, node) {
      if (typeof node.value !== "string" || !/\{[{%]/.test(node.value)) return;
      if (!node.range) return;
      const [start, end] = node.range;
      places.push({
        kind: "template",
        start: offset + start,
        end: offset + end,
        offset,
      });
    },
  });
  return places;
}

// The parts of a linked file are its automations and scripts. A draft is one
// automation, script, scene or dashboard.
export function placesOf(
  text: string,
  kind: TargetDocument,
  parts?: Section[],
): Place[] {
  if (typeof kind === "string") return placesIn(text, kind, 0);
  return (parts ?? sections(text, kind.domain)).flatMap((part) =>
    placesIn(part.text, part.kind, part.start, sectionYaml(part)),
  );
}

// The smallest one around it. The last one wins when two are the same size:
// a condition between the actions is also a step.
export function placeOf(
  places: Place[],
  ref: Pick<TargetReference, "start" | "end">,
) {
  let found: Place | undefined;
  for (const place of places) {
    if (place.start > ref.start || place.end < ref.end) continue;
    if (!found || place.end - place.start <= found.end - found.start)
      found = place;
  }
  return found;
}

export function inField(
  { row, offset }: Place,
  field: string,
  ref: TargetReference,
) {
  const value = row?.get(field, true);
  if (!isNode(value) || !value.range) return false;
  const [start, end] = value.range;
  return offset + start <= ref.start && ref.end <= offset + end;
}

// Say where something is used, like "in 2 triggers and in 1 action".
export function usesText(
  places: Place[],
  item: Record<"refs" | "templates", Pick<TargetReference, "start" | "end">[]>,
) {
  const counts = new Map<PlaceKind, Set<Place>>();
  let others = 0;
  for (const ref of [...item.refs, ...item.templates]) {
    const place = placeOf(places, ref);
    if (!place) {
      others++;
      continue;
    }
    const found = counts.get(place.kind) ?? new Set();
    found.add(place);
    counts.set(place.kind, found);
  }

  const parts: string[] = [];
  const count = (kind: PlaceKind) => counts.get(kind)?.size ?? 0;
  if (count("trigger"))
    parts.push(
      countText(count("trigger"), "in {0} trigger", "in {0} triggers"),
    );
  if (count("condition"))
    parts.push(
      countText(count("condition"), "in {0} condition", "in {0} conditions"),
    );
  if (count("action"))
    parts.push(countText(count("action"), "in {0} action", "in {0} actions"));
  if (count("card"))
    parts.push(countText(count("card"), "in {0} card", "in {0} cards"));
  if (count("template"))
    parts.push(
      countText(count("template"), "in {0} template", "in {0} templates"),
    );
  if (others)
    parts.push(countText(others, "in {0} other place", "in {0} other places"));
  return t("Used {0}.", listText(parts));
}
