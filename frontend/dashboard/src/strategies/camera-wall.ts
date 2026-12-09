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
 * No `shouldRegenerate`: Home Assistant then makes the wall again when an
 * entity, a device, an area or a floor changes, which is when a camera, its
 * sensors or its place can. What a sensor detects the cards follow live.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { loadTranslations, translationKey } from "@spook/shared/localize";
import { defineDashboardStrategy } from "../registration";
import type { CameraWallConfig } from "./camera-wall/config";

const strings = { loadTranslations, translationKey };
const load = () => import("./camera-wall/wall");

class SpookCameraWallStrategy extends HTMLElement {
  static async generate(config: CameraWallConfig, hass: HomeAssistant) {
    return (await load()).cameraWallConfig(config, hass, strings);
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
