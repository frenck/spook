const referral =
  "utm_source=spook&utm_medium=referral&utm_campaign=spook_website";

// Only for links a reader follows. Keep source data, embeds, metadata and
// links that launch Home Assistant or carry credentials unchanged.
export function outboundLink(href: string): string {
  if (!/^(?:https?:)?\/\//i.test(href)) return href;

  const url = URL.parse(href, "https://spook.boo");
  if (!url || url.username || url.password) return href;

  const host = url.hostname.replace(/\.$/, "");
  if (
    !host.includes(".") ||
    /^\/api(?:\/|$)/i.test(url.pathname) ||
    /(?:^|\.)(?:spook\.boo|my\.home-assistant\.io|localhost|local|internal|\d+)$/.test(
      host,
    ) ||
    /^(?:auth|accounts|login|raw\.githubusercontent)\./.test(host) ||
    /\/(?:auth|oauth2?|authorize|login|logout|sign-?in|downloads?)(?:\/|$)/i.test(
      url.pathname,
    ) ||
    /\.(?:zip|tar|gz|tgz|vsix|dmg|exe|apk|pdf|png|jpe?g|svg|webp|mp4|mp3)$/i.test(
      url.pathname,
    )
  ) {
    return href;
  }

  for (const key of url.searchParams.keys()) {
    if (
      /^(?:utm_|x-amz-|x-goog-)|(?:token|secret|signature|password)|^(?:auth|sig|key|api_key|code|download|expires|redirect_uri)$/i.test(
        key,
      )
    ) {
      return href;
    }
  }

  // Re-serializing searchParams can change how the original URL is escaped.
  const hash = href.indexOf("#");
  const base = hash === -1 ? href : href.slice(0, hash);
  const separator = url.search ? "&" : "?";
  const prefix = base.endsWith(separator) ? base : base + separator;
  return prefix + referral + href.slice(base.length);
}
