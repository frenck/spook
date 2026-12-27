import { countText, fewText, listText, t } from "../../i18n.ts";
import { canBeSet, hasState, type Room } from "./room.ts";

function kinds(ids: string[]) {
  const sensors = ids.filter((id) => /^(?:binary_)?sensor\./.test(id)).length;
  const buttons = ids.filter((id) => /^(?:input_)?button\./.test(id)).length;
  const others = ids.length - sensors - buttons;
  return listText([
    ...(sensors ? [countText(sensors, "{0} sensor", "{0} sensors")] : []),
    ...(buttons ? [countText(buttons, "{0} button", "{0} buttons")] : []),
    ...(others ? [countText(others, "{0} other", "{0} others")] : []),
  ]);
}

// What did not go into the scene, and why. Nothing when everything did.
export function leftOut(ids: string[], room: Room) {
  const never = ids.filter((id) => !canBeSet(id));
  const possible = ids.filter((id) => canBeSet(id));
  const away = possible.filter((id) => room.get(id)?.state === "unavailable");
  const other = possible.filter((id) => !away.includes(id));
  const without = other.filter((id) => !hasState(room.get(id)));
  const others = other.filter((id) => hasState(room.get(id)));

  const sentences: string[] = [];
  if (never.length === 1)
    sentences.push(t("Left out: {0}. A scene cannot set it.", kinds(never)));
  if (never.length > 1)
    sentences.push(t("Left out: {0}. A scene cannot set them.", kinds(never)));
  if (away.length)
    sentences.push(t("Left out, unavailable now: {0}.", fewText(away)));
  if (without.length)
    sentences.push(t("Left out, without a state now: {0}.", fewText(without)));
  if (others.length)
    sentences.push(
      t(
        "Left out: {0}. Spook captures only lights and switches.",
        fewText(others),
      ),
    );
  return sentences.join(" ") || undefined;
}
