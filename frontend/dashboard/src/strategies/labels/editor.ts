/**
 * The settings of the labels dashboard, in Home Assistant's dashboard
 * strategy editor ("Edit dashboard").
 *
 * A dashboard strategy takes an editor element, not a form schema: Home
 * Assistant renders no `getConfigForm` for strategies. So this element is
 * small and puts Home Assistant's own form in itself, with Home Assistant's
 * own selectors, the way core's iframe dashboard editor does.
 *
 * In a chunk of its own, loaded when somebody edits the dashboard. Plain
 * DOM on purpose, like the ghost: a chunk that imported Lit would import it
 * from the entry, and load a second copy of the whole bundle. What it needs
 * of the bundle, Spook's strings, `labels.ts` hands it.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  fetchLabels,
  GROUP_BY,
  type Label,
  type LabelsDashboardConfig,
} from "./dashboard";

/** What the bundle hands the editor. */
export interface EditorStrings {
  loadTranslations: (hass: HomeAssistant) => Promise<LocalizeFunc>;
  translationKey: (key: string) => string;
}

/** Home Assistant's form, as much of it as this sets. */
interface HaForm extends HTMLElement {
  hass: HomeAssistant;
  data: Record<string, unknown>;
  schema: Record<string, unknown>[];
  computeLabel: (schema: { name: string }) => string;
  computeHelper: (schema: { name: string }) => string | undefined;
}

// Not a tag anybody writes in a dashboard: Home Assistant asks the strategy
// for its editor and gets the element. Free to change.
const TAG = "spook-labels-dashboard-editor";

// The options that have a line of help under them.
const HELPED = new Set(["labels", "hidden_labels", "hide_empty"]);

/** The form's values, with every default filled in. */
export const formData = (config: LabelsDashboardConfig) => ({
  labels: config.labels ?? [],
  hidden_labels: config.hidden_labels ?? [],
  group_by: config.group_by ?? "area",
  hide_empty: config.hide_empty ?? true,
  include_config_and_diagnostic: config.include_config_and_diagnostic ?? false,
});

type FormData = ReturnType<typeof formData>;

/**
 * The configuration of what the form says. A default is left out, so the
 * YAML of a dashboard says only what somebody changed. What this editor
 * knows nothing about stays.
 */
export const configFromForm = (
  config: LabelsDashboardConfig,
  data: Partial<FormData>,
): LabelsDashboardConfig => {
  const next: LabelsDashboardConfig = { ...config, ...data };

  if (!next.labels?.length) delete next.labels;
  // Hidden labels only count when every label is shown.
  if (!next.hidden_labels?.length || next.labels) delete next.hidden_labels;
  if (next.group_by === "area") delete next.group_by;
  if (next.hide_empty !== false) delete next.hide_empty;
  if (!next.include_config_and_diagnostic) {
    delete next.include_config_and_diagnostic;
  }

  return next;
};

/** The form: Home Assistant's selectors, the labels by name. */
export const formSchema = (
  labels: Label[],
  data: FormData,
  label: (key: string) => string,
  language: string,
): Record<string, unknown>[] => {
  const options = [...labels]
    .sort((first, second) =>
      first.name.localeCompare(second.name, language, { sensitivity: "base" }),
    )
    .map((entry) => ({ value: entry.label_id, label: entry.name }));

  return [
    {
      name: "labels",
      // Chips that can be dragged: the order is the order of the sections.
      selector: { select: { multiple: true, reorder: true, options } },
    },
    // Only while every label shows: with labels chosen, the rest is out.
    ...(data.labels.length
      ? []
      : [
          {
            name: "hidden_labels",
            selector: { select: { multiple: true, options } },
          },
        ]),
    {
      name: "group_by",
      // Always one of them: no button to clear it.
      required: true,
      selector: {
        select: {
          mode: "dropdown",
          options: GROUP_BY.map((value) => ({
            value,
            label: label(`group_by_options.${value}`),
          })),
        },
      },
    },
    { name: "hide_empty", selector: { boolean: {} } },
    { name: "include_config_and_diagnostic", selector: { boolean: {} } },
  ];
};

class SpookLabelsDashboardEditor extends HTMLElement {
  public strings?: EditorStrings;

  private _hass?: HomeAssistant;

  private _config: LabelsDashboardConfig = {};

  private _localize?: LocalizeFunc;

  private _labels?: Label[];

  private _form?: HaForm;

  private _loading = false;

  public set hass(hass: HomeAssistant) {
    this._hass = hass;
    this._load(hass);
    this._render();
  }

  public setConfig(config: LabelsDashboardConfig): void {
    this._config = config;
    this._render();
  }

  private _load(hass: HomeAssistant): void {
    if (this._loading || !this.strings) {
      return;
    }
    this._loading = true;

    Promise.all([this.strings.loadTranslations(hass), fetchLabels(hass)])
      .then(([localize, labels]) => {
        this._localize = localize;
        this._labels = labels;
        this._render();
      })
      .catch((error: unknown) => {
        console.error("Spook could not load the labels editor", error);
      });
  }

  private _label(key: string): string {
    return this._localize && this.strings
      ? this._localize(
          this.strings.translationKey(`labels_dashboard.editor.${key}`),
        )
      : "";
  }

  private _render(): void {
    if (!this._hass || !this._localize || !this._labels) {
      return;
    }

    if (!this._form) {
      this._form = document.createElement("ha-form") as HaForm;
      this._form.computeLabel = ({ name }) => this._label(name);
      this._form.computeHelper = ({ name }) =>
        HELPED.has(name) ? this._label(`${name}_helper`) : undefined;
      this._form.addEventListener("value-changed", (event) => {
        event.stopPropagation();
        this._changed((event as CustomEvent<{ value: FormData }>).detail.value);
      });
      this.append(this._form);
    }

    const data = formData(this._config);
    this._form.hass = this._hass;
    this._form.data = data;
    this._form.schema = formSchema(
      this._labels,
      data,
      (key) => this._label(key),
      this._hass.language,
    );
  }

  private _changed(data: FormData): void {
    this._config = configFromForm(this._config, data);
    this._render();
    this.dispatchEvent(
      new CustomEvent("config-changed", {
        detail: { config: this._config },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

/** The editor, with Spook's strings at hand. */
export const createEditor = (strings: EditorStrings): HTMLElement => {
  if (!customElements.get(TAG)) {
    customElements.define(TAG, SpookLabelsDashboardEditor);
  }

  const editor = document.createElement(TAG) as SpookLabelsDashboardEditor;
  editor.strings = strings;
  return editor;
};
