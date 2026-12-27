import { describe, expect, it } from "vitest";
import { referralLink } from "../src/referral";

const campaign =
  "utm_source=spook&utm_medium=referral&utm_campaign=spook_integration";

describe("integration referrals", () => {
  it.each([
    "https://spook.boo/",
    "https://www.home-assistant.io/integrations/light/",
    "https://github.com/frenck/spook",
    "https://vscode.dev/",
  ])("tags %s once", (link) => {
    const tagged = referralLink(link);
    expect(tagged).toBe(link + "?" + campaign);
    expect(referralLink(tagged)).toBe(tagged);
  });

  it("preserves encoded query values, repeated keys and anchors", () => {
    const page = "https://spook.boo/icons?q=hall%20light&q=%23";
    expect(referralLink(page + "#your-own-icons")).toBe(
      page + "&" + campaign + "#your-own-icons",
    );
  });

  it.each([
    "/config/repairs",
    "https://spook.boo.example.org/automation",
    "https://spook.boo/automation?UTM_Content=old#example",
    "https://spook.boo/api/example",
    "https://spook.boo/download/icons",
    "https://spook.boo/icons.zip",
    "https://spook.boo/icons?X-Amz-Signature=abc",
    "https://spook.boo/icons?access_token=abc",
    "https://spook.boo/icons?api_key=abc",
    "https://spook.boo/icons#access_token=abc",
    "https://www.home-assistant.io/auth/authorize",
    "https://my.home-assistant.io/redirect/config_flow_start",
    "https://vscode.dev/?ticket=123",
    "https://vscode.dev/#session",
    "vscode://frenck.spook/open?ticket=123",
  ])("leaves %s untouched", (link) => {
    expect(referralLink(link)).toBe(link);
  });
});
