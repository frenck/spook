import { t } from "../../i18n.ts";

type Subject = {
  id: string;
  state?: string;
  deviceClass?: string;
};

// What Home Assistant calls "on" here is something that is open.
const opens = new Set(["door", "garage_door", "opening", "window"]);

// What an entity is, as far as there is a plain word for it. Home Assistant
// says "on" for a lot that people do not call on, like motion.
export function condition({ id, state, deviceClass }: Subject) {
  const domain = id.split(".")[0];
  if (state === "unavailable") return "unavailable";
  if (domain === "cover" || domain === "valve")
    return state === "open" || state === "closed" ? state : undefined;
  if (domain === "lock")
    return state === "locked" || state === "unlocked" ? state : undefined;
  if (state !== "on" && state !== "off") return;
  // A script that is on is running, which is not what this word says.
  if (domain === "script") return;
  if (domain !== "binary_sensor" || !deviceClass) return state;

  const on = state === "on";
  if (opens.has(deviceClass)) return on ? "open" : "closed";
  if (deviceClass === "lock") return on ? "unlocked" : "locked";
}

// Worded the way people ask it. "Why is this 21.5 °C" is not.
export function whyQuestion(subject: Subject) {
  switch (condition(subject)) {
    case "on":
      return t("Why Is This On?");
    case "off":
      return t("Why Is This Off?");
    case "open":
      return t("Why Is This Open?");
    case "closed":
      return t("Why Is This Closed?");
    case "locked":
      return t("Why Is This Locked?");
    case "unlocked":
      return t("Why Is This Unlocked?");
    case "unavailable":
      return t("Why Is This Unavailable?");
    default:
      return t("Why Did This Change?");
  }
}

export const whyNotQuestion = () => t("Why Did This Not Run?");
