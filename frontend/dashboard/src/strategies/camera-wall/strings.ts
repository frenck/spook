/**
 * Spook's strings for the camera wall. The functions come from the bundle,
 * which has them already: see `strategies/camera-wall.ts`.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { loadTranslations, translationKey } from "@spook/shared/localize";

export interface SpookStrings {
  loadTranslations: typeof loadTranslations;
  translationKey: typeof translationKey;
}

/** One string, by its key under `config_panel.camera_wall`. */
export type CameraWallLocalize = (key: string) => string;

/**
 * The strings in the language of whoever opens the wall. Without them, the
 * key itself: a wall that shows beats one that waits for its titles.
 */
export const cameraWallStrings = async (
  hass: HomeAssistant,
  { loadTranslations, translationKey }: SpookStrings,
): Promise<CameraWallLocalize> => {
  try {
    const localize = await loadTranslations(hass);
    return (key) => localize(translationKey(`camera_wall.${key}`)) || key;
  } catch (error) {
    console.error("Spook could not load its strings", error);
    return (key) => key;
  }
};
