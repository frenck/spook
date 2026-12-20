const CAMPAIGN =
  "utm_source=spook&utm_medium=referral&utm_campaign=spook_integration";

/** Only public pages linked by the integration. Never pass user links here. */
export const referralLink = (href: string): string => {
  if (
    href !== "https://github.com/frenck/spook" &&
    href !== "https://vscode.dev/" &&
    !/^https:\/\/(?:spook\.boo|(?:www\.)?home-assistant\.io)\//i.test(href)
  ) {
    return href;
  }

  // Repair links can come from the server with attribution already in place.
  const url = new URL(href);
  const privateKey =
    /^(?:utm_|x-amz-|x-goog-)|token|signature|secret|password|ticket|(?:^|[_-])(?:auth|code|key|sig|download|expires|session|nonce)$/i;
  if (
    /\/(?:api|auth|oauth2?|login|downloads?)(?:\/|$)|\.(?!html?$)\w+$/i.test(
      url.pathname,
    ) ||
    url.hash.includes("=") ||
    [...url.searchParams.keys()].some((key) => privateKey.test(key))
  ) {
    return href;
  }

  // Keep the original query encoding and the entire fragment intact.
  const hash = href.indexOf("#");
  const page = hash < 0 ? href : href.slice(0, hash);
  const separator = !page.includes("?") ? "?" : /[?&]$/.test(page) ? "" : "&";
  return page + separator + CAMPAIGN + href.slice(page.length);
};
