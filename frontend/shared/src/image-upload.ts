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
 * Why the place an image went to did not take it, in its own words: the
 * `message` of a JSON answer, like Spook's. Nothing for an answer without
 * one, like a request too big for the web server.
 */
const refusalOf = async (response: Response): Promise<string | undefined> => {
  try {
    const { message } = (await response.json()) as { message?: unknown };
    return typeof message === "string" && message ? message : undefined;
  } catch {
    return undefined;
  }
};

/** An upload the place it went to did not take, with the status it answered. */
export class UploadRefused extends Error {
  public constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Uploads an image under a name, and resolves with what Home Assistant kept.
 * To Home Assistant's own image upload, or to another place that takes the
 * same form and answers the same, like Spook's for the browser tab icon.
 */
export const uploadImage = async (
  hass: Pick<HomeAssistant, "fetchWithAuth">,
  image: Blob,
  name: string,
  path = "/api/image/upload",
): Promise<UploadedImage> => {
  const form = new FormData();
  form.append("file", image, name);

  const response = await hass.fetchWithAuth(path, {
    method: "POST",
    body: form,
  });
  if (!response.ok) {
    throw new UploadRefused(
      (await refusalOf(response)) ??
        `Home Assistant did not take the image (${response.status})`,
      response.status,
    );
  }

  return (await response.json()) as UploadedImage;
};

/** Deletes an uploaded image. */
export const deleteImage = (
  hass: Pick<HomeAssistant, "callWS">,
  imageId: string,
): Promise<unknown> => hass.callWS({ type: "image/delete", image_id: imageId });
