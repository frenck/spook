/**
 * The camera wall: every camera of the home on one dashboard, grouped by
 * floor or area, with what each one detects made visible. Picked from the
 * new dashboard dialog, and set in Home Assistant's dashboard editor.
 *
 * Home Assistant writes it in a dashboard as `custom:spook-camera-wall`.
 * That type is forever once shipped, like a tag.
 *
 * Only this file is in the bundle. The wall itself and its editor load when
 * Home Assistant asks for them, and get Spook's strings handed in: imported
 * there too, those would go in a file of their own that every page loads.
 *
 * Made again when an entity, a device, an area or a floor changes, which is
 * when a camera, its sensors or its place can. What a sensor detects the
 * cards follow live.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, translationKey } from "@spook/shared/localize";
import { defineDashboardStrategy } from "../registration";
import type { CameraWallConfig } from "./camera-wall/config";

const strings = { loadTranslations, translationKey };
const load = () => import("./camera-wall/wall");

/**
 * What the wall is made from that only states say, as one string: the
 * cameras and their names, since one without a unique ID is in no registry
 * and a name can come from YAML, and what each binary sensor detects. At a
 * start, a camera can be there before the sensors of its device are.
 */
const fingerprints = new WeakMap<HomeAssistant["states"], string>();

const statesFingerprint = (hass: HomeAssistant): string => {
  const known = fingerprints.get(hass.states);
  if (known !== undefined) {
    return known;
  }

  const parts: string[] = [];
  for (const [entityId, state] of Object.entries(hass.states)) {
    if (entityId.startsWith("camera.")) {
      parts.push(`${entityId}=${state.attributes.friendly_name ?? ""}`);
    } else if (entityId.startsWith("binary_sensor.")) {
      parts.push(`${entityId}=${state.attributes.device_class ?? ""}`);
    }
  }

  const fingerprint = parts.join();
  fingerprints.set(hass.states, fingerprint);
  return fingerprint;
};

class SpookCameraWallStrategy extends HTMLElement {
  static async generate(config: CameraWallConfig, hass: HomeAssistant) {
    return (await load()).cameraWallConfig(config, hass, strings);
  }

  /**
   * Home Assistant's own check, which it skips once a strategy has this,
   * and what only states say. One camera can replace another in a single
   * update, so that is compared, not counted. A state that changes leaves
   * it as it is.
   */
  static shouldRegenerate(
    _config: CameraWallConfig,
    oldHass: HomeAssistant,
    newHass: HomeAssistant,
  ): boolean {
    if (
      oldHass.entities !== newHass.entities ||
      oldHass.devices !== newHass.devices ||
      oldHass.areas !== newHass.areas ||
      oldHass.floors !== newHass.floors
    ) {
      return true;
    }

    if (oldHass.states === newHass.states) {
      return false;
    }

    return statesFingerprint(oldHass) !== statesFingerprint(newHass);
  }

  static async getConfigElement() {
    return (await load()).cameraWallEditor(strings);
  }

  /** Filled in for the dashboard's name and icon in the create dialog. */
  static async getCreateSuggestions(hass: HomeAssistant) {
    return (await load()).createSuggestions(hass, strings);
  }
}

export default defineDashboardStrategy({
  type: "spook-camera-wall",
  element: SpookCameraWallStrategy,
  name: "Camera wall",
  description:
    "Every camera on one dashboard, by floor or area. Motion and people light up, and a camera with activity shows big and live at the top.",
  documentationURL: "https://spook.boo/camera-wall",
});
