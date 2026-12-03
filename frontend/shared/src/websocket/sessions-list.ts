/**
 * `spook/sessions/list`: every user's sessions and long-lived access
 * tokens, the way each user sees their own on their profile. Administrators
 * only.
 *
 * Never the tokens themselves: only what describes them, and the ID to
 * remove one by. Users Home Assistant made for itself, and system tokens,
 * are left out.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** A session of a browser or an app, or a long-lived access token. */
export type SpookSessionType = "normal" | "long_lived_access_token";

/** One session or long-lived access token. */
export interface SpookSession {
  /** What `spook/sessions/remove` takes. */
  id: string;
  type: SpookSessionType;
  /** The app or site it signed in with, like `https://home-assistant.io/iOS`. */
  client_id: string | null;
  /** The name it was given: a long-lived access token's, mostly. */
  client_name: string | null;
  created_at: string;
  /**
   * When it was last used. Null when Home Assistant has no use on record:
   * for a long-lived access token, it records one since 2026.12.
   */
  last_used_at: string | null;
  /** The address it was last used from. */
  last_used_ip: string | null;
  /** When a session ends unless used before. Null when it never does. */
  expire_at: string | null;
  /** Whether it is the session asking. */
  is_current: boolean;
}

/** A user who can sign in, and where they are signed in. */
export interface SpookSessionUser {
  id: string;
  name: string | null;
  is_owner: boolean;
  is_admin: boolean;
  /** Whether the user may sign in. One who may not keeps their tokens. */
  is_active: boolean;
  local_only: boolean;
  /** The most recently used first. */
  tokens: SpookSession[];
}

export interface SpookSessions {
  /** Sorted by name. A user signed in nowhere is here too. */
  users: SpookSessionUser[];
}

export const fetchSpookSessions = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<SpookSessions> =>
  callSpookCommand<SpookSessions>(hass, "spook/sessions/list");
