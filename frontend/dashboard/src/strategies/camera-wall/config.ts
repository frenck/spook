/**
 * What somebody can set on a camera wall. The keys end up in people's
 * dashboards, so they are forever once shipped, like a tag.
 */

export type CameraWallGroupBy = "floor" | "area" | "none";

export interface CameraWallConfig {
  type: string;
  /** Only these cameras, in this order. Empty or missing: every camera. */
  cameras?: string[];
  /** Default `area`. */
  group_by?: CameraWallGroupBy;
  /** The columns of the view at most, the way the sections view says it. */
  max_columns?: number;
  /** Core's own option: `auto` is a still image that refreshes. */
  camera_view?: "auto" | "live";
  /** The device classes of the binary sensors that mark activity. */
  detection_classes?: string[];
  /** A camera with activity big and live at the top. Default on. */
  promote_activity?: boolean;
  /** What the detection sensors did the last day. Default on. */
  show_events?: boolean;
  /** Cameras that are unavailable leave the wall. Default off. */
  hide_unavailable?: boolean;
}

export const GROUP_BY: CameraWallGroupBy[] = ["area", "floor", "none"];

/**
 * Motion, and the device classes integrations give to "a person is there":
 * Frigate's object sensors are `occupancy`, so are many of the person
 * detection sensors of cameras.
 */
export const DEFAULT_DETECTION_CLASSES = ["motion", "occupancy", "presence"];

/** What else a camera's device can detect, for the editor to offer. */
export const DETECTION_CLASSES = [
  ...DEFAULT_DETECTION_CLASSES,
  "moving",
  "sound",
  "vibration",
  "opening",
  "door",
  "tamper",
];

/** The most a tablet in landscape fits, at a size you still see a face. */
export const DEFAULT_MAX_COLUMNS = 4;
