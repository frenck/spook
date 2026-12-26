// Logs and repairs are written by integrations, and integrations like to
// print what they were given: URLs with credentials, tokens in headers, a
// password in a dumped config. Everything shown in the diagnostics view, or
// copied out of it, passes through here first. Redaction errs on the side of
// hiding too much: a masked word costs a click in Home Assistant, a leaked
// token costs a lot more.

export const redacted = "[redacted]";

const keyWords =
  "password|passwd|passphrase|secret|token|api[_-]?key|apikey|private[_-]?key|credentials?|cookie|signature|webhook[_-]?id";
const queryWords =
  "pass|pwd|secret|token|key|auth|sign|code|session|cookie|credential|jwt|bearer|otp|nonce|hash";

const urlPattern = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>`]+/gi;
const trailingPunctuation = /[.,;:!?)\]}]+$/;
const sensitiveQuery = new RegExp(queryWords, "i");
const cookieHeader = /^(\s*(?:set-)?cookie:[ \t]*)[^\r\n]+/gim;
const authorizationPattern =
  /\b(proxy-authorization|authorization)(["']?\s*[:=]\s*["']?)(?:(?:basic|bearer|digest|token)\s+)?[^\s"',;]+/gi;
const bearerPattern = /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const webTokenPattern = /\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g;
const secretPattern = new RegExp(
  "(?<![\\w.-])([\"']?)((?:[\\w.-]{0,128}?(?:" +
    keyWords +
    ")[\\w.-]{0,128})|auth(?:orization)?|pwd|pass)\\1(\\s*[:=]\\s*)" +
    "(\\[redacted\\]|\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'|[^\\s,;&)}\\]\"']+)",
  "gi",
);
const emailPattern = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const hexToken = /(?<![\w-])[0-9a-f]{32,}(?![\w-])/gi;
const mixedToken =
  /(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d)[A-Za-z0-9_-]{32,}(?![\w-])/g;
const homeDirectory = /(\/(?:home|Users)\/)[^/\s]+/g;
const windowsHome = /([A-Za-z]:\\Users\\)[^\\\s]+/g;
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const escapes = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

// A URL is useful and its secrets are not: keep the scheme, host and path,
// mask what authenticates.
function secretQueryKey(key: string) {
  try {
    return sensitiveQuery.test(decodeURIComponent(key));
  } catch {
    // A name that cannot be read can be the name of a secret.
    return true;
  }
}

function maskUrl(url: string) {
  const [location, ...rest] = url.split(/(?=[?#])/);
  const query = rest.join("");
  const origin = location.replace(
    // Up to the last @, because a password may have one too.
    /^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/i,
    "$1" + redacted + "@",
  );
  const path = origin
    .replace(
      /\/(api\/webhook|webhooks?|hooks?)\/[^/?#\s]+/gi,
      "/$1/" + redacted,
    )
    .replace(/\/bot\d+:[\w-]+/gi, "/bot" + redacted);
  const params = query.replace(
    /([?&#;])([^=&#;\s]+)=([^&#;\s]*)/g,
    (whole, separator: string, key: string, value: string) =>
      // The closing bracket may have been trimmed off as punctuation.
      secretQueryKey(key) && !value.startsWith("[redacted")
        ? separator + key + "=" + redacted
        : whole,
  );
  return path + params;
}

export function redact(text: string) {
  return text
    .slice(0, 100_000)
    .replace(escapes, "")
    .replace(control, "")
    .replace(cookieHeader, "$1" + redacted)
    .replace(urlPattern, (match) => {
      const tail = trailingPunctuation.exec(match)?.[0] ?? "";
      return maskUrl(match.slice(0, match.length - tail.length)) + tail;
    })
    .replace(
      authorizationPattern,
      (_, name: string, separator: string) => name + separator + redacted,
    )
    .replace(bearerPattern, "Bearer " + redacted)
    .replace(webTokenPattern, redacted)
    .replace(
      secretPattern,
      (whole, quote: string, key: string, separator: string, value: string) => {
        if (value === redacted) return whole;
        const wrapper = /^["']/.test(value) ? value[0] : "";
        return quote + key + quote + separator + wrapper + redacted + wrapper;
      },
    )
    .replace(/(\/api\/webhook\/)[^/?#\s"'<>]+/gi, "$1" + redacted)
    .replace(emailPattern, "[email]")
    .replace(hexToken, redacted)
    .replace(mixedToken, redacted)
    .replace(homeDirectory, "$1~")
    .replace(windowsHome, "$1~");
}

export function clip(text: string, limit: number) {
  return text.length > limit ? text.slice(0, limit).trimEnd() + "…" : text;
}

// A traceback starts with where it came from, and ends with what went wrong.
// Most of that is near the end. Lines stay whole, so it still reads as one.
export function clipMiddle(text: string, limit: number) {
  if (text.length <= limit) return text;
  const start = text.slice(0, limit / 4).replace(/\n[^\n]*$/, "");
  const end = text.slice((-limit * 3) / 4).replace(/^[^\n]*\n(?=.)/, "");
  return [start, "…", end].join("\n");
}

// A device can have a name with characters that nobody sees, and a model reads.
export function withoutHidden(text: string) {
  return text.replace(/[\p{Cf}\p{Variation_Selector}]/gu, "");
}

// One line for a tree row: the first line with something on it.
export function headline(text: string, limit: number) {
  const line = redact(text)
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  return clip(line ?? "", limit);
}

const repairPagePath = /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const repairAnchor = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// A repair may link to a page that explains it. Only web links without
// credentials are followed, and anything that looks like a secret in the
// query string never leaves the page.
export function safeLink(value: unknown) {
  if (typeof value !== "string") return;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  if (url.username || url.password || url.hostname.endsWith(".invalid")) return;
  // A webhook credential can be part of the path itself.
  try {
    const path = decodeURIComponent(url.pathname);
    if (redact(path) !== path || /\/(?:webhooks?|hooks?|bot\d+:)/i.test(path))
      return;
  } catch {
    return;
  }
  for (const [key, value] of [...url.searchParams])
    if (sensitiveQuery.test(key) || redact(value) !== value)
      url.searchParams.delete(key);

  // Repair pages on spook.boo name the heading they explain in the fragment,
  // like `alert#unknown-notifiers`. That anchor is the only fragment kept.
  const anchor = url.hash.slice(1);
  const onRepairPage =
    url.protocol === "https:" &&
    url.hostname === "spook.boo" &&
    repairPagePath.test(url.pathname);
  url.hash =
    onRepairPage && repairAnchor.test(anchor) && redact(anchor) === anchor
      ? anchor
      : "";
  return url.href;
}
