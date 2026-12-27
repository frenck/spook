import type { Remote } from "../../connection/session.ts";
import { locale, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { HomeData } from "../home/home-data.ts";
import { homeMoment } from "../home-time.ts";
import type { NamedEntity } from "./facts.ts";

export type Labels = Awaited<ReturnType<HomeData["stateLabels"]>>;

// A sentence in pieces: text, and the entities in it that can be asked about.
export type Piece = string | { id: string; name: string };

export const plain = (pieces: Piece[]) =>
  pieces
    .map((piece) => (typeof piece === "string" ? piece : piece.name))
    .join("");

// Two characters that no keyboard types, so no name or sentence holds one.
const slot = /\uE000(\d+)\uE001/;

// Words what the home answered, in its own names, states and times.
export function speaker(
  remote: Pick<Remote, "timeZone">,
  entities: Map<string, NamedEntity>,
  labels: Labels | undefined,
  now: number,
) {
  const slots: { id: string; name: string }[] = [];

  const name = (id: string) => display(entities.get(id)?.name ?? id, 80);

  // Stands in a translated sentence for an entity. The place of a name in it
  // differs per language, so the sentence is only cut up afterwards.
  function entity(id: string) {
    slots.push({ id, name: name(id) });
    return `\uE000${slots.length - 1}\uE001`;
  }

  function say(sentence: string): Piece[] {
    return sentence.split(slot).flatMap((part, index): Piece[] => {
      if (index % 2) return slots[Number(part)] ? [slots[Number(part)]] : [];
      return part ? [part] : [];
    });
  }

  function measured(id: string, value: unknown) {
    const number = Number(value);
    if (value === "" || !Number.isFinite(number)) return String(value);
    const unit = entities.get(id)?.unit;
    const amount = number.toLocaleString(locale, {
      maximumSignificantDigits: 17,
      useGrouping: false,
    });
    return unit ? amount + " " + unit : amount;
  }

  function state(id: string, value: unknown) {
    if (value === "unavailable") return t("Unavailable");
    if (value === "unknown") return t("Unknown");
    if (typeof value !== "string") return String(value);
    if (!value) return t("(empty)");
    const known = entities.get(id);
    const label = labels?.(
      { id, state: value, deviceClass: known?.deviceClass },
      value,
    );
    if (label) return label;
    // Only what is measured has a unit. A code of digits stays as it is.
    return display(known?.unit ? measured(id, value) : value, 80);
  }

  return {
    name,
    entity,
    say,
    measured,
    state,
    moment: (at: number) => homeMoment(remote, at, now),
  };
}

export type Speaker = ReturnType<typeof speaker>;
