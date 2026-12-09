/**
 * The settings of a camera wall, in Home Assistant's dashboard strategy
 * editor.
 *
 * A strategy's editor is an element of its own: Home Assistant asks a
 * strategy for `getConfigElement`, never for a `getConfigForm` it draws
 * itself. So this puts Home Assistant's own form, `ha-form`, in an element,
 * with core's selectors in it: the same pickers every card editor has.
 *
 * A plain element, not Lit: it only hands the form what to show, and Lit
 * in this chunk would pull Lit out of the bundle into a file of its own.
 */
import type { HomeAssistant, LocalizeFunc } from "@spook/shared/hass";
import {
  DEFAULT_DETECTION_CLASSES,
  DEFAULT_MAX_COLUMNS,
  DETECTION_CLASSES,
  GROUP_BY,
  type CameraWallConfig,
} from "./config";
import type { SpookStrings } from "./strings";

/** Forever once shipped, like every tag of Spook. */
export const CAMERA_WALL_EDITOR_TAG = "spook-camera-wall-editor";

interface FormField {
  name: string;
}

/** What `ha-form` takes. Home Assistant's, so only what is set here. */
interface HaForm extends HTMLElement {
  hass?: HomeAssistant;
  data?: Record<string, unknown>;
  schema?: unknown[];
  computeLabel?: (schema: FormField) => string;
  computeHelper?: (schema: FormField) => string | undefined;
}

/** What the form shows where the config has nothing: the defaults. */
export const EDITOR_DEFAULTS: Record<string, unknown> = {
  group_by: "area",
  max_columns: DEFAULT_MAX_COLUMNS,
  camera_view: "auto",
  detection_classes: DEFAULT_DETECTION_CLASSES,
  promote_activity: true,
  show_events: true,
  hide_unavailable: false,
};

const sameValue = (value: unknown, fallback: unknown): boolean =>
  Array.isArray(value) && Array.isArray(fallback)
    ? value.length === fallback.length &&
      value.every((item, index) => item === fallback[index])
    : value === fallback;

/**
 * Only what differs from the defaults goes into the dashboard, so a better
 * default later reaches every wall that never changed it.
 */
export const editedConfig = (
  type: string,
  value: Record<string, unknown>,
): CameraWallConfig => {
  const config: Record<string, unknown> = { type };

  for (const [key, setting] of Object.entries(value)) {
    const noCameras =
      key === "cameras" && Array.isArray(setting) && !setting.length;
    if (
      key === "type" ||
      noCameras ||
      sameValue(setting, EDITOR_DEFAULTS[key])
    ) {
      continue;
    }
    config[key] = setting;
  }

  return config as unknown as CameraWallConfig;
};

const formSchema = (
  localize: LocalizeFunc,
  translationKey: SpookStrings["translationKey"],
) => {
  const option = (key: string) =>
    localize(translationKey(`camera_wall.editor.${key}`));

  // Home Assistant's own names for what a binary sensor detects.
  const detectionClass = (deviceClass: string) =>
    localize(`component.binary_sensor.entity_component.${deviceClass}.name`) ||
    deviceClass;

  const options = (values: string[], label: (value: string) => string) =>
    values.map((value) => ({ value, label: label(value) }));

  return [
    {
      name: "cameras",
      selector: {
        entity: { multiple: true, reorder: true, filter: { domain: "camera" } },
      },
    },
    {
      name: "group_by",
      selector: {
        select: {
          mode: "dropdown",
          options: options(GROUP_BY, (value) =>
            option(`group_by_options.${value}`),
          ),
        },
      },
    },
    {
      name: "max_columns",
      selector: { number: { min: 1, max: 6, mode: "slider" } },
    },
    {
      name: "camera_view",
      selector: {
        select: {
          mode: "dropdown",
          options: options(["auto", "live"], (value) =>
            option(`camera_view_options.${value}`),
          ),
        },
      },
    },
    {
      name: "detection_classes",
      selector: {
        select: {
          multiple: true,
          mode: "list",
          options: options(DETECTION_CLASSES, detectionClass),
        },
      },
    },
    { name: "promote_activity", selector: { boolean: {} } },
    { name: "show_events", selector: { boolean: {} } },
    { name: "hide_unavailable", selector: { boolean: {} } },
  ];
};

/** Defines the editor once, and says its tag. */
export const defineCameraWallEditor = ({
  loadTranslations,
  translationKey,
}: SpookStrings): string => {
  if (customElements.get(CAMERA_WALL_EDITOR_TAG)) {
    return CAMERA_WALL_EDITOR_TAG;
  }

  class CameraWallEditor extends HTMLElement {
    private _hass?: HomeAssistant;

    private _config?: CameraWallConfig;

    // The `localize` with Spook's strings in, once they loaded.
    private _localize?: LocalizeFunc;

    // The language Spook's strings were last asked for.
    private _language?: string;

    private _form?: HaForm;

    set hass(hass: HomeAssistant) {
      this._hass = hass;

      if (hass.language !== this._language) {
        const language = hass.language;
        this._language = language;

        // A load for a language somebody already switched away from can
        // finish last. It changes nothing then.
        loadTranslations(hass).then(
          (localize) => {
            if (language === this._language) {
              this._localize = localize;
              this._render();
            }
          },
          (error) => {
            console.error("Spook could not load its strings", error);

            // Asked again with the next `hass`, so a moment offline does
            // not leave the editor empty until it opens again.
            if (language === this._language) {
              this._language = undefined;
            }
          },
        );
      }

      this._render();
    }

    public setConfig(config: CameraWallConfig): void {
      this._config = config;
      this._render();
    }

    private _render(): void {
      const localize = this._localize;
      if (!this._hass || !this._config || !localize) {
        return;
      }

      if (!this._form) {
        this._form = document.createElement("ha-form") as HaForm;
        this._form.addEventListener("value-changed", (event) =>
          this._valueChanged(
            event as CustomEvent<{ value: Record<string, unknown> }>,
          ),
        );
        this.append(this._form);
      }

      const field = (form: FormField, part: "name" | "description") =>
        localize(translationKey(`camera_wall.editor.${form.name}.${part}`));

      this._form.hass = this._hass;
      this._form.data = { ...EDITOR_DEFAULTS, ...this._config };
      this._form.schema = formSchema(localize, translationKey);
      this._form.computeLabel = (form) => field(form, "name");
      this._form.computeHelper = (form) =>
        field(form, "description") || undefined;
    }

    private _valueChanged(
      event: CustomEvent<{ value: Record<string, unknown> }>,
    ): void {
      event.stopPropagation();

      const config = editedConfig(this._config!.type, event.detail.value);
      this._config = config;
      this._render();

      this.dispatchEvent(
        new CustomEvent("config-changed", {
          detail: { config },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  customElements.define(CAMERA_WALL_EDITOR_TAG, CameraWallEditor);
  return CAMERA_WALL_EDITOR_TAG;
};
