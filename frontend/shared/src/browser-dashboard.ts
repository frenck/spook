/**
 * The dashboard a browser opens on, picked for that browser alone.
 *
 * Home Assistant has a default dashboard for everybody, and one per person.
 * This one is per browser: the wall tablet in the hallway opens on the
 * hallway dashboard, whoever is signed in on it.
 *
 * It lives in a cookie of the browser, never in Home Assistant. The panel
 * writes it, the dashboard bundle reads it. Both run on the address of Home
 * Assistant (the panel in an iframe of it), so they share it.
 *
 * A cookie, not local storage: signing out of Home Assistant clears all of
 * local storage. The panel is for administrators, and a wall tablet is often
 * signed in as somebody else, so an administrator picks the dashboard and
 * signs out again. The choice has to outlast that.
 */

/** The name of the cookie. Forever once shipped. */
export const BROWSER_DASHBOARD_COOKIE = "spook_browser_dashboard";

/**
 * How long the cookie lasts: 400 days, the most a browser keeps one. The
 * bundle renews it on every load, so it only runs out in a browser that did
 * not open Home Assistant for that long.
 */
const KEEP_SECONDS = 400 * 24 * 60 * 60;

/** Where the cookie is: the document, or what a test hands in its place. */
export interface CookieJar {
  cookie: string;
}

/**
 * Whether this can be the address of a dashboard, like `home` or
 * `dashboard-hallway`: letters, digits, `-` and `_`, nothing else. That is
 * what Home Assistant's own dialog and YAML make of them. Its API takes
 * more for a dashboard made in the UI, but anything with a `/` or a `:` in
 * it could lead out of Home Assistant, and a `;` or a space breaks the
 * cookie, so those never count. The panel does not offer them either.
 */
export const isDashboardPath = (value: unknown): value is string =>
  typeof value === "string" && /^[\w-]+$/.test(value);

/**
 * The dashboard this browser opens on, or undefined to leave it to Home
 * Assistant.
 */
export const readBrowserDashboard = (jar: CookieJar): string | undefined => {
  const prefix = `${BROWSER_DASHBOARD_COOKIE}=`;
  const value = jar.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);

  return isDashboardPath(value) ? value : undefined;
};

/**
 * Picks the dashboard this browser opens on, or forgets it with undefined.
 * False when the browser did not keep it, like with cookies switched off.
 *
 * Only for the pages of Home Assistant itself, never sent to another site,
 * and only over HTTPS when Home Assistant runs on it.
 */
export const writeBrowserDashboard = (
  jar: CookieJar,
  path: string | undefined,
  secure: boolean,
): boolean => {
  if (path !== undefined && !isDashboardPath(path)) {
    throw new Error(`Not the address of a dashboard: ${path}`);
  }

  const attributes = [
    "Path=/",
    `Max-Age=${path === undefined ? 0 : KEEP_SECONDS}`,
    "SameSite=Strict",
    ...(secure ? ["Secure"] : []),
  ];
  jar.cookie = [
    `${BROWSER_DASHBOARD_COOKIE}=${path ?? ""}`,
    ...attributes,
  ].join("; ");

  return readBrowserDashboard(jar) === path;
};
