/**
 * Home Assistant's own image upload: the one the picture of a person goes
 * through, in its `image_upload` integration. It keeps an uploaded image
 * under a random ID, and serves it without a login, as it is and in
 * smaller square copies.
 */
import type { HomeAssistant } from "./hass";

/** An uploaded image, as Home Assistant answers an upload. */
export interface UploadedImage {
  id: string;
  /** The name of the file it was uploaded as. */
  name: string;
  content_type: string;
  /** In bytes. */
  filesize: number;
  uploaded_at: string;
}

/** The types of image Home Assistant takes. */
export const IMAGE_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
];

/** The biggest file Home Assistant takes, in bytes. */
export const IMAGE_LARGEST = 10 * 1024 * 1024;

/**
 * Where Home Assistant serves an uploaded image, as a square copy of this
 * many pixels: 256 or 512. A smaller image is not made any bigger.
 */
export const imageUrl = (imageId: string, size: 256 | 512): string =>
  `/api/image/serve/${imageId}/${size}x${size}`;

/**
 * Uploads an image under a name, and resolves with what Home Assistant kept.
 * The signal stops it on the way.
 */
export const uploadImage = async (
  hass: Pick<HomeAssistant, "fetchWithAuth">,
  image: Blob,
  name: string,
  signal?: AbortSignal,
): Promise<UploadedImage> => {
  const form = new FormData();
  form.append("file", image, name);

  const response = await hass.fetchWithAuth("/api/image/upload", {
    method: "POST",
    body: form,
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `Home Assistant did not take the image (${response.status})`,
    );
  }

  return (await response.json()) as UploadedImage;
};

/** Deletes an uploaded image. */
export const deleteImage = (
  hass: Pick<HomeAssistant, "callWS">,
  imageId: string,
): Promise<unknown> => hass.callWS({ type: "image/delete", image_id: imageId });
