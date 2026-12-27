const dashboardId = /^[a-z0-9_-]+$/;
const viewPath = /^\/[a-z0-9_-]+\/[\p{L}\p{M}\p{N}_-]+$/u;
const dashboardOrViewPath = /^\/[a-z0-9_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)?$/u;

// Home Assistant has a page of its own there, on every dashboard.
export const unusedEntities = "hass-unused-entities";

export function isDashboardId(id: string) {
  return dashboardId.test(id);
}

export function isViewPath(path: string) {
  return viewPath.test(path) && !path.endsWith("/" + unusedEntities);
}

// The path of a dashboard or of one of its views, without query or fragment,
// and no longer than Home Assistant can search for.
export function isSearchablePath(path: string) {
  return (
    [...path].length <= 200 &&
    dashboardOrViewPath.test(path) &&
    !path.endsWith("/" + unusedEntities)
  );
}
