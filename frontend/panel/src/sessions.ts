/**
 * What the Signed in page shows of a session or a long-lived access token:
 * which app, and the words for a user's role. The same calls the profile
 * page in Home Assistant makes (`ha-refresh-tokens-card.ts`), so a session
 * looks the same in both places.
 *
 * The icons are picked in the components: the panel bundles the icons it
 * finds in its `.vue` files, and only those.
 */
import type {
  SpookSession,
  SpookSessionUser,
} from "@spook/shared/websocket/sessions-list";
import type { Translate } from "./composables/strings";

// The client IDs the Home Assistant apps sign in with.
export const IOS_CLIENT_ID = "https://home-assistant.io/iOS";
export const ANDROID_CLIENT_ID = "https://home-assistant.io/android";

/** What signed in: the app, a token's name, or the site of a browser. */
export const clientOf = (session: SpookSession, t: Translate): string => {
  if (session.client_id === IOS_CLIENT_ID) {
    return t("sessions_page.ios_app");
  }
  if (session.client_id === ANDROID_CLIENT_ID) {
    return t("sessions_page.android_app");
  }
  return (
    session.client_name ||
    session.client_id ||
    t("sessions_page.unknown_client")
  );
};

/** The keys of what a user is, under `sessions_page.roles`. Owner first. */
export const rolesOf = (user: SpookSessionUser): string[] => [
  ...(user.is_owner ? ["owner"] : user.is_admin ? ["admin"] : []),
  ...(user.is_active ? [] : ["inactive"]),
  ...(user.local_only ? ["local_only"] : []),
];
