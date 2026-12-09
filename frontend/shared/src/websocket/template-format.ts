/**
 * `spook/template/format`: one template in house style, the way the
 * spook__format_template tool for AI agents writes it. Never changes what
 * the template renders. Reads and writes nothing, for every user.
 */
import type { HomeAssistant } from "../hass";

export interface FormattedTemplate {
  /** The template formatted, or as it was when the formatter left it alone. */
  formatted: string;
  changed: boolean;
  /** Why Home Assistant cannot parse it, like `line 1: unexpected end`. */
  error?: string;
}

// Not through `callSpookCommand`: the code editor chunk asks this, and
// sharing that module with the bundle would put a second file on every page.
export const formatTemplate = (
  hass: Pick<HomeAssistant, "callWS">,
  template: string,
): Promise<FormattedTemplate> =>
  hass.callWS<FormattedTemplate>({ type: "spook/template/format", template });
