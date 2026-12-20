// Fixed campaign names identify the surface, never the home or user.
const campaign =
  "utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode";
const integration = campaign.replace("spook_vscode", "spook_integration");

export function referral(link: string): string {
  const page = link.split("#", 1)[0];
  const anchor = link.slice(page.length);
  if (
    page ===
    "https://marketplace.visualstudio.com/items?itemName=frenck.spook&ssr=false"
  )
    return page + "&" + campaign + anchor;

  // Only public documentation. Leave other queries, including signed links,
  // intact. Spook's own repair links may already carry its default campaign.
  const path = page.split("?", 1)[0];
  if (
    !/^https:\/\/(?:spook\.boo\/|www\.home-assistant\.io\/(?:actions|blog|changelogs|building-blocks|conditions|dashboards|docs|integrations|template-functions|triggers)\/)[a-z0-9._/-]*$/i.test(
      path,
    ) ||
    /\/(?:api|auth|oauth2?|login|downloads?|\.{1,2})(?:\/|$)/i.test(path) ||
    !/^(?:#[a-z0-9_-]+)?$/i.test(anchor) ||
    (page !== path && page !== path + "?" + integration)
  )
    return link;
  return path + "?" + campaign + anchor;
}
