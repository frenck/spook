/**
 * Spook's strings in its frontends.
 *
 * They live in the integration's `translations/en.json`, under
 * `config_panel`, so Weblate has one file for everything Spook says. Home
 * Assistant hands out that section like any other, and it is the section
 * made for an integration's own panel.
 */
import type { HomeAssistant, LocalizeFunc, LocalizeValues } from "./hass";

const DOMAIN = "spook";
const CATEGORY = "config_panel";

// The loads under way, per connection and language. Home Assistant marks
// strings as loaded the moment it starts fetching them, and answers a
// second request in the meantime straight away, with the `localize` from
// before. So whoever asks while a load is under way waits for that one.
const loading = new WeakMap<
  HomeAssistant["connection"],
  Map<string, Promise<LocalizeFunc>>
>();

/**
 * Loads Spook's strings for the language of the frontend. Call it before
 * the first `localize`, and again when the language changes.
 *
 * Resolves with the `localize` that has them. The `hass` it was given keeps
 * its old one until Home Assistant hands out a new `hass`, so code that
 * needs the strings straight away, like an editor form, uses this one.
 */
export const loadTranslations = (
  hass: HomeAssistant,
): Promise<LocalizeFunc> => {
  let underWay = loading.get(hass.connection);
  if (!underWay) {
    underWay = new Map();
    loading.set(hass.connection, underWay);
  }

  const pending = underWay.get(hass.language);
  if (pending) {
    return pending;
  }

  // Once it is done, Home Assistant itself answers with the strings in.
  const load = (async () => hass.loadBackendTranslation(CATEGORY, DOMAIN))();
  const done = () => underWay.delete(hass.language);
  underWay.set(hass.language, load);
  load.then(done, done);

  return load;
};

/**
 * The full key Home Assistant knows one of Spook's strings by. For where the
 * frontend hands over a bare `localize` and no `hass`, like `computeLabel`
 * of an editor form.
 */
export const translationKey = (key: string): string =>
  `component.${DOMAIN}.${CATEGORY}.${key}`;

/**
 * One of Spook's strings, by its key under `config_panel`, like
 * `localize(hass, "repairs.title")`.
 *
 * Takes `hass` on every call rather than holding on to a function: the
 * frontend makes a new `localize` when the language changes.
 */
export const localize = (
  hass: HomeAssistant,
  key: string,
  values?: LocalizeValues,
): string => hass.localize(translationKey(key), values);
