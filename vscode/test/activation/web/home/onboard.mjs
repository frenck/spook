// The disposable home has all onboarding steps except user creation preseeded.
// In particular, completing core_config via HTTP would start online services.
export async function onboard(url, username, password, remember) {
  const home = new URL(url);
  if (
    home.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(home.hostname) ||
    home.username ||
    home.password
  )
    throw new Error("Expected a loopback test home");

  const client_id = home.origin + "/";
  let token;
  async function request(path, data) {
    const form = data instanceof URLSearchParams;
    const response = await fetch(new URL(path, home), {
      method: data ? "POST" : "GET",
      headers: {
        ...(data && !form && { "Content-Type": "application/json" }),
        ...(token && { Authorization: "Bearer " + token }),
      },
      body: form ? data : JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    // The response can contain credentials. Never include it in test output.
    if (!response.ok)
      throw new Error(`Test home ${path} returned HTTP ${response.status}`);
    return response.json().catch(() => {
      throw new Error(`Invalid test home response for ${path}`);
    });
  }

  const { auth_code } = await request("/api/onboarding/users", {
    client_id,
    name: "Test Owner",
    username,
    password,
    language: "en",
  });
  if (!auth_code) throw new Error("Missing onboarding code");
  const session = await request(
    "/auth/token",
    new URLSearchParams({
      grant_type: "authorization_code",
      client_id,
      code: auth_code,
    }),
  );
  token = session.access_token;
  if (typeof token !== "string" || !token)
    throw new Error("Missing test owner token");

  const entries = "/api/config/config_entries";
  let [spook] = await request(entries + "/entry?domain=spook");
  if (!spook) {
    const flow = await request(entries + "/flow", { handler: "spook" });
    if (flow.type !== "form" || flow.step_id !== "user" || !flow.flow_id)
      throw new Error("Expected the Spook setup form");
    const result = await request(
      entries + "/flow/" + encodeURIComponent(flow.flow_id),
      {},
    );
    if (result.type !== "create_entry") throw new Error("Spook setup failed");
    spook = result.result;
  }
  if (spook?.domain !== "spook" || spook.state !== "loaded")
    throw new Error("Spook did not load");
  if (remember) {
    if (typeof session.refresh_token !== "string" || !session.refresh_token)
      throw new Error("Missing test refresh token");
    remember({
      home: client_id,
      clientId: client_id,
      refreshToken: session.refresh_token,
    });
  }
  return token;
}
