/**
 * The net under what VS Code holds back.
 *
 * VS Code leaves out what loads from another address, but a template can put
 * an address together that nobody sees in the YAML. So once a draft has
 * something new that can do so, the browser itself only loads from the places
 * that this home used before: the ones in its saved dashboard, in its themes
 * and resources, and wherever this page loaded something from until then.
 *
 * A browser never takes such a rule back. After a yes the page loads again.
 */
import type { HomeAssistant } from "@spook/shared/hass";

// What Home Assistant itself loads from: its logos, the pictures of the cards
// it offers, and the map.
const ofHomeAssistant = [
  "https://brands.home-assistant.io",
  "https://demo.home-assistant.io",
  "https://tiles.versatiles.org",
];

const addresses = /https?:\/\/[^/\s"'()<>\\,;]+/gi;

const originsIn = (value: unknown): string[] =>
  (JSON.stringify(value) ?? "").match(addresses) ?? [];

/** Only what is an origin, so nothing else ends up in the rule. */
const origin = (address: string): string | undefined => {
  try {
    const { origin: found } = new URL(address);
    return /^(?:https?|wss?):\/\/[\w.:[\]-]+$/.test(found) ? found : undefined;
  } catch {
    return undefined;
  }
};

export class Policy {
  private readonly _used = new Set<string>();

  private _isOn = false;

  constructor(blocked: () => void) {
    new PerformanceObserver((list) => {
      for (const { name } of list.getEntries()) {
        this._used.add(name);
      }
    }).observe({ type: "resource", buffered: true });
    document.addEventListener("securitypolicyviolation", () => {
      if (this._isOn) {
        blocked();
      }
    });
  }

  public get isOn(): boolean {
    return this._isOn;
  }

  public start(
    saved: readonly string[],
    hass: HomeAssistant | undefined,
    resources: unknown,
  ): void {
    if (this._isOn) {
      return;
    }
    this._isOn = true;

    const pictures = Object.values(hass?.states ?? {}).map(
      ({ attributes }) => attributes.entity_picture,
    );
    const from = new Set(
      [
        ...ofHomeAssistant,
        ...saved,
        ...this._used,
        ...originsIn([pictures, hass?.themes, resources]),
      ]
        .map(origin)
        .filter((found) => found !== undefined),
    );
    // Its styles lead to its letters, on another address.
    if (from.has("https://fonts.googleapis.com")) {
      from.add("https://fonts.gstatic.com");
    }

    const all = `'self' data: blob: ${[...from].join(" ")}`;
    const socket = location.origin.replace(/^http/, "ws");
    const meta = document.createElement("meta");
    meta.httpEquiv = "Content-Security-Policy";
    meta.content = [
      `img-src ${all}`,
      `media-src ${all}`,
      `frame-src ${all}`,
      `object-src ${all}`,
      `font-src ${all}`,
      `style-src 'unsafe-inline' ${all}`,
      `connect-src ${socket} ${all}`,
    ].join("; ");
    document.head.append(meta);
  }
}
