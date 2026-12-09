/**
 * `spook/template/check`: what Spook's template repairs would say about a
 * text, and where in it. The text is one template, or YAML with templates
 * in it. Reads the registries and states, writes nothing, for every user.
 */
import type { HomeAssistant } from "../hass";

export interface TemplateCheckFinding {
  /** Where it goes, in UTF-16 code units of the text, like CodeMirror counts. */
  from: number;
  to: number;
  severity: "error" | "warning" | "info";
  kind: string;
  /** The string that says it, under `config_panel.code_editor.check`. */
  key: string;
  placeholders: Record<string, string>;
}

/** What the page knows about where the text sits. */
export interface TemplateCheckContext {
  /** `automation`, `script`, `template`, `dashboard` or `tools`. */
  kind?: string;
  /** Like `condition`: a template that has to pass. */
  role?: string;
  /** The variables the page provides, by name. */
  variables?: string[];
}

export interface TemplateCheck {
  findings: TemplateCheckFinding[];
}

// Not through `callSpookCommand`: the code editor chunk asks this, and
// sharing that module with the bundle would put a second file on every page.
export const checkTemplate = (
  hass: Pick<HomeAssistant, "callWS">,
  text: string,
  mode: "jinja2" | "yaml",
  context: TemplateCheckContext = {},
): Promise<TemplateCheck> =>
  hass.callWS<TemplateCheck>({
    type: "spook/template/check",
    text,
    mode,
    context,
  });
