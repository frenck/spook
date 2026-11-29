/**
 * Integration icons, from where Home Assistant's own frontend gets them.
 *
 * Home Assistant serves them itself, at `/api/brands/integration/`, from a
 * custom integration's own `brand` folder or from its cache of the brands
 * CDN. An image cannot send a login, so the address carries a token, which
 * `brands/access_token` hands every logged in user. It changes every half
 * hour, and Home Assistant takes the last two. The frontend does the same
 * (`src/util/brands-url.ts`), it just does not share its copy.
 */
import type { HomeAssistant } from "@spook/shared/hass";

type Connection = HomeAssistant["connection"];

/** Asked again this often, so the one held is always one of the last two. */
export const TOKEN_REFRESH = 30 * 60 * 1000;

/**
 * Asked again this soon after Home Assistant had none. Right after a start
 * the command can be missing for a moment.
 */
export const TOKEN_RETRY = 60 * 1000;

interface Held {
  token?: string;
  asking?: Promise<string | undefined>;
  /** When Home Assistant last answered. None before it did. */
  answeredAt?: number;
  /** Counts the restarts, so an answer from before one is not kept. */
  restarts: number;
}

const held = new WeakMap<Connection, Held>();

/**
 * Resolves with a token for brand images, asked once per half hour per
 * connection. Undefined when Home Assistant has none to give, like one that
 * does not know the command: the rows go without an icon then.
 */
export const brandsToken = (
  hass: HomeAssistant,
  now: number = Date.now(),
): Promise<string | undefined> => {
  let entry = held.get(hass.connection);
  if (!entry) {
    const fresh: Held = { restarts: 0 };
    entry = fresh;
    held.set(hass.connection, fresh);

    // The connection outlives a restart of Home Assistant, which makes new
    // tokens when it starts. One held from before is refused from then on.
    hass.connection.addEventListener("ready", () => {
      fresh.token = undefined;
      fresh.answeredAt = undefined;
      fresh.asking = undefined;
      fresh.restarts++;
    });
  }

  if (entry.asking) {
    return entry.asking;
  }

  const keptFor = entry.token ? TOKEN_REFRESH : TOKEN_RETRY;
  if (entry.answeredAt !== undefined && now - entry.answeredAt < keptFor) {
    return Promise.resolve(entry.token);
  }

  const holding = entry;
  const restarts = holding.restarts;
  const asking: Promise<string | undefined> = hass
    .callWS<{ token: string }>({ type: "brands/access_token" })
    .then(
      ({ token }) => token,
      () => undefined,
    )
    .then((token) => {
      if (holding.restarts !== restarts) {
        return undefined;
      }

      holding.token = token;
      holding.answeredAt = now;
      return token;
    })
    .finally(() => {
      if (holding.asking === asking) {
        holding.asking = undefined;
      }
    });
  entry.asking = asking;
  return asking;
};

/** The address of an integration's icon, dark or light. */
export const brandIconUrl = (
  domain: string,
  token: string,
  dark: boolean,
): string =>
  `/api/brands/integration/${encodeURIComponent(domain)}/${
    dark ? "dark_" : ""
  }icon.png?token=${encodeURIComponent(token)}`;
