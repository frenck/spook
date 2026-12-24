import { t } from "../i18n.ts";
import { cleanName, homeAddress } from "./home-name.ts";
import type { Home } from "./home.ts";

// Another name for a home lives on this device, with its sign-in. Home
// Assistant never hears about it, and every text here says so.

const maxNameLength = 64;

export function nameProblem(value: string) {
  return value.trim().length > maxNameLength
    ? t("Use at most {0} characters.", maxNameLength)
    : undefined;
}

// Its own name is no choice: it has to keep up with the one of the home.
export function chosenName(value: string, home: Home) {
  const name = cleanName(value);
  return name && name !== cleanName(home.name) ? name : undefined;
}

export function renamedNotice(value: string, home: Home) {
  const chosen = chosenName(value, home);
  return chosen
    ? t(
        "Spook calls this home {0} on this device. Its name in Home Assistant is still the same.",
        chosen,
      )
    : t(
        "This home has its name from Home Assistant again: {0}.",
        cleanName(home.name) || homeAddress(home.home),
      );
}
