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

interface CardHelpers {
  createCardElement: (config: { type: string }) => HTMLElement;
}

type CardClass = { getConfigElement?: () => Promise<unknown> };

/**
 * Home Assistant defines `ha-form` only with one of its own editors, and
 * opens a dashboard's editor without one. The button card's editor is
 * small and has it, so that one is asked for.
 */
const loadHaForm = async (): Promise<void> => {
  if (customElements.get("ha-form")) {
    return;
  }

  const helpers = (await (
    window as Window & { loadCardHelpers?: () => Promise<CardHelpers> }
  ).loadCardHelpers?.()) as CardHelpers | undefined;
  const card = helpers?.createCardElement({ type: "button" });

  await (card?.constructor as CardClass | undefined)?.getConfigElement?.();
};

export const cameraWallEditor = async (strings: SpookStrings) => {
  await loadHaForm();

  return document.createElement(defineCameraWallEditor(strings));
};

export const createSuggestions = async (
  hass: HomeAssistant,
  strings: SpookStrings,
) => ({
  title: (await cameraWallStrings(hass, strings))("title"),
  icon: "spook:camera-wall",
});
