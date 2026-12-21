function sameText(a: string, b: string) {
  if (a.length !== b.length) return false;

  let difference = 0;
  for (let index = 0; index < a.length; index++) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }

  return difference === 0;
}

export type CallbackResult = { code: string } | { error: string };

// Reads what came back from the browser. Returns nothing when the callback is
// not an answer to this sign-in, so a stray or forged link can neither finish
// nor cancel it.
export function parseCallback(
  query: string,
  state: string,
): CallbackResult | undefined {
  const params = new URLSearchParams(query);

  const received = params.getAll("state");
  if (received.length !== 1 || !sameText(received[0], state)) return;

  if (params.has("error")) return { error: params.get("error") ?? "" };

  const codes = params.getAll("code");
  if (codes.length !== 1 || !codes[0]) return { error: "invalid_response" };

  return { code: codes[0] };
}
