export function possibleCredential(text: string) {
  // Screen before transport. Server-side checks happen after socket logging.
  return (
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}|\bgh[pousr]_[A-Za-z0-9]{36,}|https?:\/\/[^\s/@]+:[^\s/@]+@/i.test(
      text,
    ) ||
    /(?:^|[\s{,])["']?(?:password|passwd|passphrase|api[_-]?key|secret|access[_-]?token|refresh[_-]?token|token|client_secret|authorization)["']?[ \t]*[:=][ \t]*(?![ \t]|!secret(?:\s|$)|!input(?:\s|$)|#)\S/im.test(
      text,
    )
  );
}
