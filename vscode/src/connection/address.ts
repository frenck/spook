import { type InputBoxValidationSeverity, window } from "vscode";

import { t } from "../i18n.ts";
import {
  type Address,
  homeURL,
  IngressAddressError,
  loopback,
  plainLAN,
} from "./home.ts";

// Where the extension runs decides which addresses it can reach. Only the
// desktop may use plain HTTP, and only on the network the person is on.
export type Place = "desktop" | "web" | "studio";

const info = 1 satisfies InputBoxValidationSeverity.Info;

// Pages Home Assistant has itself. What comes before one is the home.
const pages = new Set([
  "calendar",
  "config",
  "developer-tools",
  "energy",
  "hassio",
  "history",
  "logbook",
  "lovelace",
  "map",
  "media-browser",
  "profile",
  "todo",
]);

// `homeassistant.local:8123` parses as a URL with an odd scheme, so only
// what really looks like a scheme counts as one.
function withScheme(input: string) {
  if (/^(?:https?:|[a-z][a-z\d+.-]*:\/\/)/i.test(input)) return input;
  const plain = "http://" + input;
  try {
    const url = new URL(plain);
    // Tailscale Serve gives a name HTTPS, on a port that nobody has to type.
    const served = url.hostname.endsWith(".ts.net") && !url.port;
    if (loopback(url) || (plainLAN(url) && !served)) return plain;
  } catch {
    // Not an address in any form. The guards below say so.
  }
  return "https://" + input;
}

// What the person typed or pasted, as addresses that can be a home. A page of
// Home Assistant gives the home it is on first, and then the whole path, as a
// home can live below one. Every form goes through the guards of `homeURL`.
export function homeAddresses(input: string): Address[] {
  const text = withScheme(input.trim());

  // The search and the fragment belong to a page, never to a home. They can
  // hold something private, so they go before anything else looks at them.
  const whole = homeURL(text.replace(/[?#].*$/s, ""));
  const { origin, pathname } = new URL(whole);
  const parts = pathname.split("/").filter(Boolean);
  if (!parts.length) return [whole];

  const page = parts.findIndex((part) => pages.has(part));
  const prefix = page > 0 ? parts.slice(0, page).join("/") + "/" : "";
  return [homeURL(origin + "/" + prefix), whole];
}

export function addressProblem(value: string, place: Place) {
  try {
    const url = new URL(homeAddresses(value)[0]);
    if (place === "web" && plainLAN(url))
      return t(
        "The web editor needs an HTTPS address, like the one of Home Assistant Link. Without HTTPS, use VS Code on your computer.",
      );
    if (place === "studio" && url.protocol !== "https:")
      return t("Studio Code Server needs an HTTPS address for another home.");
    return undefined;
  } catch (error) {
    if (error instanceof IngressAddressError) return error.message;
    return place === "desktop"
      ? t(
          "Enter the address of your home, like homeassistant.local:8123. An address on the internet needs HTTPS. Leave out user names and passwords.",
        )
      : t(
          "Enter the HTTPS address of your home. Leave out user names and passwords.",
        );
  }
}

// One address needs no question. Two do: only the person knows whether the
// path is a page of the home, or the place where the home lives.
export async function chooseAddress(value: string) {
  const [home, whole] = homeAddresses(value);
  if (!whole) return home;
  const choice = await window.showQuickPick(
    [
      { label: home, detail: t("The page is part of this home") },
      { label: whole, detail: t("The home itself is at this path") },
    ],
    {
      title: t("Connect to Home Assistant"),
      placeHolder: t("Which address does your home have?"),
    },
  );
  return choice?.label;
}

export async function manualAddress(
  value = "",
  place: Place = "desktop",
  prompt = t("Home Assistant address"),
) {
  const input = await window.showInputBox({
    title: t("Connect to Home Assistant"),
    prompt,
    value,
    placeHolder:
      place === "desktop"
        ? "homeassistant.local:8123"
        : "https://home.example.com",
    validateInput(input) {
      const problem = addressProblem(input, place);
      if (problem) return problem;
      return {
        message: t("Connects to {0}", homeAddresses(input)[0]),
        severity: info,
      };
    },
  });
  return input ? chooseAddress(input) : undefined;
}
