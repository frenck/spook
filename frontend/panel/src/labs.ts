/**
 * Spook's preview features: the switches it has in Home Assistant's Labs.
 *
 * They are Home Assistant's switches, not Spook's. Labs keeps them, and
 * Labs answers for them, so the Settings page asks Labs itself:
 * `labs/list`, `labs/subscribe` and `labs/update`. A switch here is the
 * switch under Settings, System, Labs, and the other way round.
 */

/** A preview feature, the way `labs/list` and `labs/subscribe` describe it. */
export interface PreviewFeature {
  preview_feature: string;
  domain: string;
  enabled: boolean;
  is_built_in: boolean;
  feedback_url: string | null;
  learn_more_url: string | null;
  report_issue_url: string | null;
}

/** What `labs/list` answers: the preview features of everything loaded. */
export interface PreviewFeatureList {
  features: PreviewFeature[];
}

/** The integration whose preview features the page shows. */
export const SPOOK = "spook";

/** The preview feature that makes this panel exist at all. */
export const PANEL_FEATURE = "panel";

/** Where Labs lives in Home Assistant. */
export const LABS_PATH = "/config/labs";

/** Spook's own, out of every preview feature Labs knows. */
export const spookFeatures = (features: PreviewFeature[]): PreviewFeature[] =>
  features.filter((feature) => feature.domain === SPOOK);

/**
 * What a switch asks before it goes through, if anything: the key of the
 * string, or undefined to switch straight away.
 *
 * Labs has a sentence of Spook's for some switches, like "reload your
 * browser" after switching the dashboard elements on. Those come along.
 * Switching the panel off is one more: the page you look at goes away.
 */
export const confirmationOf = (
  feature: string,
  enabled: boolean,
  has: (key: string) => boolean,
): { key: string; panel: boolean } | undefined => {
  if (feature === PANEL_FEATURE && !enabled) {
    return { key: "settings_page.panel_off.text", panel: true };
  }

  const key = `${feature}.${enabled ? "enable" : "disable"}_confirmation`;
  return has(key) ? { key, panel: false } : undefined;
};

/** A piece of a description: plain text, or text Labs shows in bold. */
export interface TextPart {
  text: string;
  bold: boolean;
}

/**
 * Cuts a description at its `**`, the only Markdown Spook's preview feature
 * strings use, like "**Settings** > **Devices & services**". Each piece
 * goes into the page as text, never as HTML.
 */
export const boldParts = (text: string): TextPart[] =>
  text
    .split("**")
    .map((piece, index) => ({ text: piece, bold: index % 2 === 1 }))
    .filter((part) => part.text !== "");
