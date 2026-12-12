/**
 * A config entry in trouble, in words: what its integration is called, and
 * why it failed, the way Home Assistant's own integrations page says it.
 */
import type { HomeAssistant } from "./hass";

/** What it takes to say why a config entry is in trouble. */
export interface ConfigEntryReason {
  /** The integration, like `hue`. */
  domain: string;
  /** What the integration said, untranslated. None when it said nothing. */
  reason: string | null;
  error_reason_translation_domain: string | null;
  error_reason_translation_key: string | null;
  error_reason_translation_placeholders: Record<string, string> | null;
}

/** The integration's name, like "Philips Hue". Needs the `title` strings. */
export const integrationName = (hass: HomeAssistant, domain: string): string =>
  hass.localize(`component.${domain}.title`) || domain;

/**
 * Loads what the rows need in words: the integrations' names, the reasons
 * they raised with a translation, and the error strings of their config
 * flows. Exactly what Home Assistant's integrations page loads for it.
 */
export const loadEntryTranslations = async (
  hass: HomeAssistant,
  entries: ConfigEntryReason[],
): Promise<void> => {
  const domains = [...new Set(entries.map((entry) => entry.domain))];
  const errorDomains = [
    ...new Set(
      entries
        .filter((entry) => entry.error_reason_translation_key)
        .map((entry) => entry.error_reason_translation_domain || entry.domain),
    ),
  ];

  await Promise.all([
    hass.loadBackendTranslation("title", domains),
    hass.loadBackendTranslation("config", domains),
    errorDomains.length
      ? hass.loadBackendTranslation("exceptions", errorDomains)
      : undefined,
  ]);
};

/**
 * Why it failed, the way Home Assistant's integrations page says it
 * (`ha-config-integration-page.ts`, `renderConfigEntryError`): the
 * translated message of what was raised, else the integration's own words
 * for that error, else what it said. Nothing when it said nothing: the page
 * says "check the logs" then, which a dashboard has no business sending
 * everybody to.
 */
export const entryReason = (
  hass: HomeAssistant,
  entry: ConfigEntryReason,
): string => {
  if (!entry.reason) {
    return "";
  }

  if (entry.error_reason_translation_key) {
    const domain = entry.error_reason_translation_domain || entry.domain;
    return (
      hass.localize(
        `component.${domain}.exceptions.${entry.error_reason_translation_key}.message`,
        entry.error_reason_translation_placeholders ?? undefined,
      ) || entry.reason
    );
  }

  return (
    hass.localize(`component.${entry.domain}.config.error.${entry.reason}`) ||
    entry.reason
  );
};

/** Where the integration is in Settings. */
export const integrationPath = (entry: ConfigEntryReason): string =>
  `/config/integrations/integration/${entry.domain}`;
