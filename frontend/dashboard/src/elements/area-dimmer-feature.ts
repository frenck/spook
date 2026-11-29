/**
 * Area dimmer: one slider that dims the lights that are on, and leaves the
 * ones that are off alone.
 *
 * Home Assistant's own brightness slider on a group of lights turns on every
 * light in it, also the ones somebody switched off on purpose. This one goes
 * through Spook's `light.set_brightness`, which only touches lights that are
 * on. On an area card it dims the lights of that area, on a tile the light
 * group, or the one light, of the tile.
 *
 * The slider is Home Assistant's own, `ha-control-slider`, the one its
 * brightness feature uses. Every card feature of Home Assistant is loaded
 * by the time a card draws one of ours, that slider with them. So it looks,
 * moves and reads out the same, and it sends the way Home Assistant's does:
 * once, when it is let go. Nothing while it is dragged, which a Zigbee
 * network full of lights would not thank anybody for.
 */
import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import { defineCardFeature, type CardFeatureContext } from "../registration";
import {
  areaLights,
  brightnessOf,
  canDim,
  dimmableLightsThatAreOn,
  isLight,
  lightsBehind,
  percentOf,
} from "./area-dimmer/lights";

const TAG = "spook-area-dimmer-feature";

export interface AreaDimmerFeatureConfig {
  type: string;
}

/**
 * The entities the feature starts from: the tile's light, or the lights of
 * the area. A group among them still has to be opened up.
 */
const startingPoints = (
  hass: HomeAssistant,
  context: CardFeatureContext,
): string[] => {
  if (context.entity_id) {
    return isLight(context.entity_id) ? [context.entity_id] : [];
  }
  if (context.area_id) {
    return areaLights(hass, context.area_id, context.exclude_entities);
  }
  return [];
};

/** What an area card leaves out. A tile has nothing to leave out. */
const excludedBy = (context: CardFeatureContext): readonly string[] =>
  (!context.entity_id && context.exclude_entities) || [];

/** Every light it is about, whether on or off, dimmable or not. */
const lightsOf = (
  hass: HomeAssistant,
  context: CardFeatureContext,
): HassEntity[] =>
  lightsBehind(hass, startingPoints(hass, context), excludedBy(context));

class SpookAreaDimmerFeature extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;

  @property({ attribute: false }) public context?: CardFeatureContext;

  @state() private _config?: AreaDimmerFeatureConfig;

  // The lights of the area, worked out again only when the registries or
  // the card change, not on every state change of the whole house.
  private _areaLights?: {
    entities: HomeAssistant["entities"];
    devices: HomeAssistant["devices"];
    context: CardFeatureContext;
    lights: string[];
  };

  /** What the features editor adds when somebody picks this feature. */
  public static getStubConfig(): AreaDimmerFeatureConfig {
    return { type: `custom:${TAG}` };
  }

  public setConfig(config: AreaDimmerFeatureConfig): void {
    if (!config) {
      throw new Error("Invalid configuration");
    }
    this._config = config;
  }

  private _lights(): HassEntity[] {
    const hass = this.hass!;
    const context = this.context!;

    if (!context.area_id || context.entity_id) {
      return lightsOf(hass, context);
    }

    const cached = this._areaLights;
    if (
      !cached ||
      cached.entities !== hass.entities ||
      cached.devices !== hass.devices ||
      cached.context !== context
    ) {
      this._areaLights = {
        entities: hass.entities,
        devices: hass.devices,
        context,
        lights: startingPoints(hass, context),
      };
    }

    return lightsBehind(hass, this._areaLights!.lights, excludedBy(context));
  }

  protected render() {
    if (!this.hass || !this.context || !this._config) {
      return nothing;
    }

    // Nothing here can dim, so there is nothing to show. The same as Home
    // Assistant's own brightness feature on a light that cannot.
    const dimmable = this._lights().filter(canDim);
    if (!dimmable.length) {
      return nothing;
    }

    const on = dimmableLightsThatAreOn(dimmable);

    // A tile shows what its own light says, so it matches Home Assistant's
    // brightness slider on the same light or group to the percent. An area
    // has no light of its own to ask.
    const level = !on.length
      ? undefined
      : this.context.entity_id
        ? percentOf(
            this.hass.states[this.context.entity_id]?.attributes.brightness,
          )
        : brightnessOf(on);

    // With every light off, the slider stays, empty and greyed out: there
    // is nothing to dim, and this slider never switches a light on. Home
    // Assistant's own keeps its place for an off light too, and a feature
    // that came and went with the lights would make the card jump.
    return html`
      <ha-control-slider
        class=${this.context.entity_id ? "" : "area"}
        .value=${level}
        min="1"
        max="100"
        .showHandle=${on.length > 0}
        .disabled=${on.length === 0}
        .label=${this.hass.localize("ui.card.light.brightness")}
        unit="%"
        .locale=${this.hass.locale}
        @value-changed=${this._valueChanged}
      ></ha-control-slider>
    `;
  }

  private _valueChanged(event: CustomEvent<{ value?: number }>): void {
    event.stopPropagation();

    const value = event.detail.value;
    if (value === undefined || !this.hass || !this.context) {
      return;
    }

    // Only the lights that were on as it was let go. Spook looks again
    // itself, so one that went off in the meantime stays off anyway.
    const lights = dimmableLightsThatAreOn(this._lights());
    if (!lights.length) {
      return;
    }

    // A failure shows in a toast by itself, translated.
    this.hass
      .callService(
        "light",
        "set_brightness",
        { brightness_pct: value },
        { entity_id: lights.map((light) => light.entity_id) },
      )
      .catch(() => {
        // Shown already, see above.
      });
  }

  // What Home Assistant's own features give the slider, from the variables
  // a card hands its features (`card-feature-styles.ts` in the frontend).
  static styles = css`
    :host {
      display: block;
    }
    ha-control-slider {
      --control-slider-color: var(--feature-color);
      --control-slider-background: var(--feature-color);
      --control-slider-background-opacity: 0.2;
      --control-slider-thickness: var(--feature-height);
      --control-slider-border-radius: var(--feature-border-radius);
    }
    /* A tile hands its features the colour of its light. An area card hands
       them its own, grey unless somebody picked one, so here the slider
       takes the colour of a light that is on, like the area's own light
       button does. */
    ha-control-slider.area {
      --control-slider-color: var(--state-light-active-color);
      --control-slider-background: var(--state-light-active-color);
    }
    /* Nothing to dim. A tile of a group with only a light on that cannot
       dim still hands over the colour of "on", and Home Assistant's slider
       has no look of its own for disabled. Grey, like its own brightness
       feature on a tile of a light that is off. */
    ha-control-slider[disabled] {
      --control-slider-color: var(--disabled-color);
      --control-slider-background: var(--disabled-color);
    }
  `;
}

export default defineCardFeature({
  tag: TAG,
  element: SpookAreaDimmerFeature,
  name: "Area dimmer (Spook)",
  // Nothing to set: no editor.
  configurable: false,
  // A tile of a light or a light group that can dim, or an area card of an
  // area that has such a light.
  isSupported: (hass, context) => {
    if (context.entity_id) {
      const stateObj = hass.states[context.entity_id];
      return Boolean(
        stateObj && isLight(stateObj.entity_id) && canDim(stateObj),
      );
    }
    if (context.area_id && hass.areas[context.area_id]) {
      return lightsOf(hass, context).some(canDim);
    }
    return false;
  },
});
