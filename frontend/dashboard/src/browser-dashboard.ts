/**
 * Opens the dashboard picked for this browser, once, when the browser opens
 * Home Assistant at its root address.
 *
 * Home Assistant itself sends the root address to the default dashboard. A
 * browser with a dashboard of its own (picked in Spook's panel, under This
 * browser) goes there instead. Only then: a link to a page, a bookmark of a
 * dashboard, a reload of one, all open what they say. And only on the first
 * load: what happens in the app after that is left to the app.
 *
 * The entry runs this before anything else of the bundle. Mostly, the
 * bundle is there before the frontend picked its default, and nobody sees
 * that one. On a slow load the frontend is first: then it shows its default
 * for a moment, and this takes over from there. Unless somebody did
 * something on the page in that moment: then they are left where they are.
 */
import {
  readBrowserDashboard,
  writeBrowserDashboard,
} from "@spook/shared/browser-dashboard";

/** The address Home Assistant sends to the default dashboard. */
const ROOT_PATH = "/";

/**
 * The path the browser asked for when it opened this page. What the app
 * did with the address bar after that does not change it.
 */
const openedPath = (page: Window): string => {
  const [opening] = page.performance.getEntriesByType("navigation");
  return new URL(opening?.name || page.location.href).pathname;
};

/**
 * Whether nobody went anywhere yet: the app shows what it picked itself.
 *
 * While the address is the root address, the app did not even pick. After
 * that, Home Assistant's default takes the place of the root address, and
 * so does a page somebody opens with a replace. Somebody, though: going
 * anywhere takes a tap, a click or a key, and the browser remembers one
 * from the moment the page opened. A page somebody went to the usual way
 * is a new entry in the history, which the Navigation API counts. Without
 * either, there is no telling, and the app is left be.
 */
const nobodyWentAnywhere = (page: Window): boolean => {
  if (page.location.pathname === ROOT_PATH) {
    return true;
  }

  const { navigation } = page as { navigation?: Navigation };
  const { userActivation } = page.navigator;
  if (!navigation || !userActivation || userActivation.hasBeenActive) {
    return false;
  }

  return (
    navigation.entries().filter((entry) => entry.sameDocument).length === 1
  );
};

/** Whether the app shows this dashboard already, on any of its views. */
const isOn = (page: Window, dashboard: string): boolean => {
  const [, first] = page.location.pathname.split("/");
  return first === dashboard;
};

/**
 * Goes to the dashboard picked for this browser, if there is one and the
 * browser opened Home Assistant at its root address. True when it went.
 */
export const openBrowserDashboard = (page: Window = window): boolean => {
  // Some browsers refuse cookies altogether, even to ask for them.
  let dashboard: string | undefined;
  try {
    dashboard = readBrowserDashboard(page.document);
  } catch {
    return false;
  }

  if (!dashboard) {
    return false;
  }

  // Another 400 days from now: a browser that opens Home Assistant keeps
  // its choice for good. A browser that reads cookies but refuses to write
  // them still opens the dashboard, it only forgets it sooner.
  try {
    writeBrowserDashboard(
      page.document,
      dashboard,
      page.location.protocol === "https:",
    );
  } catch {
    // Nothing to renew then.
  }

  // A late bundle can find the app on the default dashboard already, which
  // it takes over from, or on a page somebody went to, which it leaves be.
  if (
    openedPath(page) !== ROOT_PATH ||
    !nobodyWentAnywhere(page) ||
    isOn(page, dashboard)
  ) {
    return false;
  }

  // In place of the entry, not after it: Back leaves Home Assistant, like
  // it does after Home Assistant's own default. The query stays, the app
  // reads its login and the companion app's handshake from it.
  const { search, hash } = page.location;
  page.history.replaceState(
    page.history.state,
    "",
    `/${dashboard}${search}${hash}`,
  );

  // The event the frontend's own navigation fires, and custom cards with a
  // navigate action. An app that shows its default already moves on.
  page.dispatchEvent(
    new CustomEvent("location-changed", { detail: { replace: true } }),
  );
  return true;
};
