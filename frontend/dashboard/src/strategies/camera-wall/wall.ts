/**
 * The camera wall and its editor, in one chunk that loads when a camera
 * wall opens or is edited. It imports nothing the bundle has: what it needs
 * of Spook comes in as `SpookStrings`.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { CameraWallConfig } from "./config";
import { defineCameraWallEditor } from "./editor";
import { cameraWallLayout } from "./layout";
import { cameraWallStrings, type SpookStrings } from "./strings";

export const cameraWallConfig = async (
  config: CameraWallConfig,
  hass: HomeAssistant,
  strings: SpookStrings,
) => cameraWallLayout(config, hass, await cameraWallStrings(hass, strings));

export const cameraWallEditor = (strings: SpookStrings) =>
  document.createElement(defineCameraWallEditor(strings));

export const createSuggestions = async (
  hass: HomeAssistant,
  strings: SpookStrings,
) => ({
  title: (await cameraWallStrings(hass, strings))("title"),
  icon: "spook:camera-wall",
});
