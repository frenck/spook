// Logs and repairs are written by integrations, and integrations like to
// print what they were given: URLs with credentials, tokens in headers, a
// password in a dumped config. Everything shown in the diagnostics view, or
// copied out of it, passes through here first. Redaction errs on the side of
// hiding too much: a masked word costs a click in Home Assistant, a leaked
// token costs a lot more.

export const redacted = "[redacted]";

const keyWords =
  "password|passwd|passphrase|secret|token|(?:api|private|network)[_-]?key|credentials?|cookie|signature|webhook[_-]?id";
// The name of a secret, from the word that says so. What an `InvalidTokenError`
// has to say is no secret, and often the one thing that helps.
export const secretName =
  "(?:(?:" +
  keyWords +
  ")[\\w.-]{0,128}(?![\\w.-])(?<!error|exception)|\\b(?:auth(?:orization)?|pwd|pass))";
const queryWords =
  "pass|pwd|secret|token|key|auth|sign|code|session|cookie|credential|jwt|bearer|otp|nonce|hash";

const urlPattern = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>`]+/gi;
const sensitiveQuery = new RegExp(queryWords, "i");
// A cookie is several values on one line, and a log puts words in front of it.
const cookieHeader = /(\b(?:set-)?cookie:[ \t]*)[^\r\n]+/gi;
const authorizationPattern =
  /\b(proxy-authorization|authorization)(["']?\s*[:=]\s*["']?)(?!\d{3}\b)(?:(?:basic|bearer|digest|token)\s+)?[^\s"',;]+/gi;
const bearerPattern = /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
// Also matches the start of what turns out not to be a web token. The search then
// goes on behind it, instead of once more from every "eyJ" in there.
const webTokenPattern = /\beyJ[\w-]{5,}(\.[\w-]{5,}\.[\w-]*)?/g;
// A value in quotes goes up to the quote that closes it, or to the end of the
// line. One after a backslash is part of it, however many there are: Python
// writes one more for every time it prints a text.
const quotedValue =
  "\"(?:[^\"\\\\]|\\\\+[^\\\\])*\"|'(?:[^'\\\\]|\\\\+[^\\\\])*'|[\"'][^\\r\\n]*";
const secretPattern = new RegExp(
  "(?<![\\w.-])([\"']?[\\w.-]{0,128}?" +
    secretName +
    "\\\\*[\"']?\\s*[:=]\\s*)" +
    "(\\[redacted\\]|\\[[^\\]]*\\]?|" +
    quotedValue +
    "|(?!\\\\+[\"'])[^\\s,;&)}\\]\"']+)",
  "gi",
);
// JSON in a text of JSON, the way many integrations log what they received.
// It ends at a quote with as many backslashes as the first one.
const escapedSecretPattern = new RegExp(
  "(" +
    secretName +
    "\\\\+[\"']\\s{0,8}[:=]\\s{0,8})(\\\\+[\"'])(?:(?!(?<!\\\\)\\2)[^\\r\\n])+",
  "gi",
);
// How YAML has it: the value is everything after the name, also with spaces.
const secretLine = new RegExp(
  "^([ \\t]*(?:- )?[\"']?[\\w.-]{0,128}?" +
    secretName +
    "[\"']?:[ \\t]+)(?![\"'[{]|(?:[|>][+-]?\\d?|\\d{3})[ \\t]*$)\\S[^\\r\\n]*",
  "gim",
);
// How Home Assistant and its Supervisor say that an option is wrong, with where
// it is and what they got: `data['password']. Got 'x'`.
const wrongOption = new RegExp(
  "(" +
    secretName +
    "[^\\s,]{0,160}[.,] got )(?!None\\b)(?:" +
    quotedValue +
    "|[^\\r\\n]+)",
  "gi",
);
// What came back, like in `Error refreshing the token: 401`.
const statusCode = /^\d{3}[.:]?$/;
// The key of ESPHome and of WireGuard: 32 bytes, wherever they are.
const base64Key = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{43}=(?![A-Za-z0-9+/=])/g;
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
    /([?&#;])([^=?&#;\s]+)=([^&#;\s]*)/g,
    (whole, separator: string, key: string, value: string) =>
      // The closing bracket may have been trimmed off as punctuation.
      secretQueryKey(key) && !value.startsWith("[redacted")
        ? separator + key + "=" + redacted
        : whole,
  );
  return path + params;
}

// Where the text that leads up to a URL goes on after it. From the end back, as
// a search from the start looks at every dot of a long line again and again.
function endOfUrl(url: string) {
  let end = url.length;
  while (end && ".,;:!?)]}".includes(url[end - 1])) end--;
  return end;
}

function maskValue(whole: string, name: string, value: string) {
  if (value === redacted || statusCode.test(value)) return whole;
  const wrapper = /^["']/.test(value) ? value[0] : "";
  return name + wrapper + redacted + wrapper;
}

// The most that is looked at. What comes after it is not in the result.
export const redactedLength = 100_000;

// Home Assistant can write its log with colors, for a terminal.
export function withoutColors(text: string) {
  return text.replace(escapes, "");
}

export function redact(text: string) {
  return withoutColors(text.slice(0, redactedLength))
    .replace(control, "")
    .replace(cookieHeader, "$1" + redacted)
    .replace(urlPattern, (match) => {
      const end = endOfUrl(match);
      return maskUrl(match.slice(0, end)) + match.slice(end);
    })
    .replace(secretLine, "$1" + redacted)
    .replace(wrongOption, "$1" + redacted)
    .replace(authorizationPattern, "$1$2" + redacted)
    .replace(bearerPattern, "Bearer " + redacted)
    .replace(webTokenPattern, (text, rest) => (rest ? redacted : text))
    .replace(escapedSecretPattern, "$1$2" + redacted)
    .replace(secretPattern, maskValue)
    .replace(/(\/api\/webhook\/)[^/?#\s"'<>]+/gi, "$1" + redacted)
    .replace(emailPattern, "[email]")
    .replace(base64Key, redacted)
    .replace(hexToken, redacted)
    .replace(mixedToken, redacted)
    .replace(homeDirectory, "$1~")
    .replace(windowsHome, "$1~");
}

// What is fine on a screen of your own can say where somebody lives. A name, or
// the number of a device, still gets through: nothing tells those apart.
const macAddress =
  /(?<![\da-f])[\da-f]{2}([:_-])(?:[\da-f]{2}\1){4,}[\da-f]{2}(?![\da-f])/gi;
// Without anything in between it is like a part of a UUID, which can stay. With
// only digits it is like any number, unless it says what it is.
const bareMacAddress =
  /(?<![\da-z]|[\da-f]{4}-[\da-f]{4}-)(?:(?=\d*[a-f])|(?<=\bmac\W{1,4}|\bmac.?address\W{1,4}))[\da-f]{12}(?![\da-z])/gi;
// Eight groups, or fewer around a double colon. So 12:34:56 is still a time. A
// word before it can have a colon too, like in `IPv6:`.
const ipv6Address =
  /(?<=^|[^\w:.]|[g-z]\w{0,8}:)(?:(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?=:*[\da-f])(?:[\da-f]{1,4}(?::[\da-f]{1,4})*)?::(?:[\da-f]{1,4}(?::[\da-f]{1,4})*)?)(?:(?:\.\d{1,3}){3})?(?:%\w+)?(?![\w:])/gi;
const ipv4Address =
  /(?<![\d.]|\bv)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?!\d|\.\d)/g;
const localNetwork =
  /^(?:10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168)\./;
const versionBefore = /(?:version|firmware|==)["'\s:=]*$/i;
const coordinate =
  /(?<![a-z])((?:lat(?:itude)?|lon(?:gitude)?|lng)\d?["']?(?:\s{0,8}[:=]\s{0,8}|\s{1,8})["'(]{0,3})-?\d{1,3}(?:\.\d+)?/gi;
const coordinates =
  /(?<![\d.])(?:-?\d{1,2}\.\d{3,}\s{0,8}[,;/]\s{0,8}-?\d{1,3}\.\d{3,}|(?<=\bgps\w{0,12}["']?\s{0,3}[:=]?\s{0,3}[[(]?)-?\d{1,3}(?:\.\d+)?\s{0,3},\s{0,3}-?\d{1,3}(?:\.\d+)?)/gi;
// What opens a lock or switches off an alarm. Three digits or fewer are the code
// of an answer, like 404, or of a program that stopped.
const entryCode =
  /(?<![\w-])((?:pin|(?:(?:alarm|user|access|lock|pin)_?)?code|access_?key)\\{0,4}["']?\s{0,8}[:=]\s{0,8}(?:\\{0,4}["'])?)(?!\d{1,3}(?!\w)|\[redacted)(?:(?<=["'])[^"'\\\r\n]+|[^\s"'\\,;&)}\]]+)/gi;

// For what goes to Copilot or in a report.
export function forSharing(text: string) {
  return redact(withoutHidden(text))
    .replace(entryCode, "$1" + redacted)
    .replace(macAddress, "[MAC address]")
    .replace(bareMacAddress, "[MAC address]")
    .replace(ipv6Address, "[IP address]")
    .replace(ipv4Address, (address, offset: number, whole: string) => {
      const before = whole.slice(Math.max(0, offset - 20), offset);
      return versionBefore.test(before) && !localNetwork.test(address)
        ? address
        : "[IP address]";
    })
    .replace(coordinate, "$1[coordinate]")
    .replace(coordinates, "[coordinates]");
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
