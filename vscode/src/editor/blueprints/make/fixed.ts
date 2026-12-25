import { possibleCredential } from "../../configuration/credentials.ts";
import { managedComments } from "../../roundtrip/losses.ts";
import { type Candidate, isThing } from "./candidates.ts";
import type { Input } from "./inputs.ts";
import type { Mention } from "./mentions.ts";
import { spotsIn } from "./scope.ts";
import type { Source } from "./source.ts";

// Something in the blueprint that another home does not have, or that nobody
// else should get.
export type Fixed = {
  kind:
    | "entity"
    | "device"
    | "area"
    | "floor"
    | "label"
    | "action"
    | "webhook"
    | "address"
    | "secret";
  value: string;
  // Where it is in the text it was made from.
  places: number[];
};

// These are in every home.
const everywhere = new Set([
  ...["script.turn_on", "script.turn_off", "script.toggle", "script.reload"],
  ...["notify.notify", "notify.persistent_notification"],
  ...["notify.send_message"],
]);

const address = new RegExp(
  [
    // By number.
    /(?<![\w.])(?:127\.\d+|10\.\d+|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+(?![\w.]*\d)/,
    // By a name that only the network at home knows.
    /\b(?:https?|wss?|rtsps?|mqtts?|ftp|tcp|udp|smb):\/\/(?:[^\s/@'"]*@)?(?:localhost|[\w-]+(?:\.[\w-]+)*\.(?:local|lan|home|internal|home\.arpa)|[\w-]+)(?=[:/\s'"]|$)/,
    /\b(?:https?|wss?):\/\/\[(?:::1|f[cde][\da-f]{2}:[\da-f:]*)\]/,
  ]
    .map(({ source }) => source)
    .join("|"),
  "gi",
);

const shows = (mention: Mention) =>
  mention.how !== "left" || !["text", "comment"].includes(mention.why);

// What stays the way it is, in the order of the text.
export function fixedIn(
  { root, text }: Source,
  candidates: Candidate[],
  inputs: Input[],
): Fixed[] {
  const found = new Map<string, Fixed>();
  function add(kind: Fixed["kind"], value: string, place: number) {
    const key = JSON.stringify([kind, value]);
    const known = found.get(key) ?? { kind, value, places: [] };
    if (!known.places.includes(place)) known.places.push(place);
    found.set(key, known);
  }

  const chosen = new Set(inputs.map(({ candidate }) => candidate));
  // Where an input is now, whatever was there is gone.
  const replaced = [...chosen].flatMap(({ mentions }) =>
    mentions.filter(({ how }) => how !== "left"),
  );
  const isGone = (place: number) =>
    replaced.some(({ start, end }) => start <= place && place < end);

  for (const candidate of candidates) {
    const { kind, value, mentions } = candidate;
    const secret = kind === "secret";
    if (!secret && (!isThing(kind) || chosen.has(candidate))) continue;
    for (const mention of mentions) {
      if (isGone(mention.start)) continue;
      // Everybody who gets the blueprint can read a comment.
      if (secret) add("secret", "", mention.start);
      else if (shows(mention)) add(kind, String(value), mention.start);
    }
  }

  for (const { node, keys, isKey, start } of spotsIn(root)) {
    const { value } = node;
    if (isKey || isGone(start) || typeof value !== "string") continue;
    const field = keys.at(-1) ?? "";
    if (field === "webhook_id") add("webhook", value, start);
    if (
      (field === "action" || field === "service") &&
      /^(?:script|notify)\./.test(value) &&
      !everywhere.has(value)
    )
      add("action", value, start);
    if (possibleCredential(value)) add("secret", "", start);
  }

  for (const { start, text: comment } of managedComments(text))
    if (possibleCredential(comment.replace(/^#+/, "")))
      add("secret", "", start);
  for (const { 0: value, index } of text.matchAll(address))
    if (!isGone(index)) add("address", value, index);

  for (const { places } of found.values()) places.sort((a, b) => a - b);
  return withoutDoubles([...found.values()]).sort(
    (a, b) => a.places[0] - b.places[0],
  );
}

// A script is an entity and an action. Once is enough.
function withoutDoubles(all: Fixed[]) {
  const entities = new Map(
    all.flatMap((one) => (one.kind === "entity" ? [[one.value, one]] : [])),
  );
  return all.filter(({ kind, value, places }) => {
    const same = kind === "action" && entities.get(value);
    if (!same) return true;
    same.places = [...new Set([...same.places, ...places])].sort(
      (a, b) => a - b,
    );
    return false;
  });
}
