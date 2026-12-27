import { isAlias, isCollection, isMap, isPair, isScalar, isSeq } from "yaml";

import { parseYaml } from "../../yaml/parse.ts";
import { applyEdits } from "../../yaml/spans.ts";
import { type ConfigurationDocument, configurationYaml } from "../sections.ts";
import type { IdPlace } from "./places.ts";

type Places = Map<unknown, IdPlace>;

function areSame(
  before: readonly unknown[],
  after: readonly unknown[],
  places: Places,
) {
  return (
    before.length === after.length &&
    before.every((node, index) => isSame(node, after[index], places))
  );
}

// Whether two trees differ in nothing but the new IDs, and have all of those.
function isSame(before: unknown, after: unknown, places: Places): boolean {
  const place = places.get(before);
  if (place?.key) {
    if (!isMap(after)) return false;
    const others = after.items.filter(
      ({ key, value }) =>
        !isScalar(key) ||
        key.value !== place.key ||
        !isScalar(value) ||
        value.value !== place.id,
    );
    if (others.length !== after.items.length - 1) return false;
    const kept = isMap(before)
      ? before.items.filter((pair) => pair !== place.replaced)
      : [];
    return areSame(kept, others, places);
  }
  if (place)
    return (
      isScalar(after) && !after.tag && String(after.value).includes(place.id)
    );

  if (isPair(before))
    return (
      isPair(after) &&
      isSame(before.key, after.key, places) &&
      isSame(before.value, after.value, places)
    );
  if (isAlias(before)) return isAlias(after) && before.source === after.source;
  if (isScalar(before))
    return (
      isScalar(after) &&
      before.source === after.source &&
      before.type === after.type &&
      before.tag === after.tag &&
      before.anchor === after.anchor
    );
  if (isCollection(before))
    return (
      isCollection(after) &&
      isSeq(before) === isSeq(after) &&
      before.flow === after.flow &&
      before.tag === after.tag &&
      before.anchor === after.anchor &&
      areSame(before.items, after.items, places)
    );
  return before === after;
}

// Reads the file with these IDs in it. Each has to be where it belongs, and
// everything else the way it was.
function isProven(doc: ConfigurationDocument, places: IdPlace[]) {
  const before = configurationYaml(doc);
  const text = applyEdits(
    doc.getText(),
    places.map(({ edit }) => edit),
  );
  const after = parseYaml(text);
  return (
    after.errors.length <= before.errors.length &&
    isSame(
      before.contents,
      after.contents,
      new Map(places.map((place) => [place.node, place])),
    )
  );
}

// The places where an ID does what it should. Reading a large file takes a
// while, so look for one that does not by halves.
export function provenPlaces(
  doc: ConfigurationDocument,
  places: IdPlace[],
): IdPlace[] {
  if (!places.length || isProven(doc, places)) return places;
  if (places.length === 1) return [];

  const half = Math.ceil(places.length / 2);
  return [
    ...provenPlaces(doc, places.slice(0, half)),
    ...provenPlaces(doc, places.slice(half)),
  ];
}
