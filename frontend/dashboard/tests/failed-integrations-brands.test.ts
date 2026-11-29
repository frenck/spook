import { describe, expect, it } from "vitest";
import {
  TOKEN_REFRESH,
  TOKEN_RETRY,
  brandIconUrl,
  brandsToken,
} from "../src/elements/failed-integrations/brands";
import { failedHass } from "./failed-hass";

describe("the token for integration icons", () => {
  it("is asked once, and again after half an hour", async () => {
    const { hass } = failedHass();

    expect(await brandsToken(hass, 0)).toBe("secret");
    expect(await brandsToken(hass, TOKEN_REFRESH - 1)).toBe("secret");
    expect(hass.callWS).toHaveBeenCalledTimes(1);

    await brandsToken(hass, TOKEN_REFRESH);
    expect(hass.callWS).toHaveBeenCalledTimes(2);
  });

  it("is asked again after a minute when Home Assistant had none", async () => {
    const { hass } = failedHass({ token: null });

    expect(await brandsToken(hass, 0)).toBeUndefined();
    expect(await brandsToken(hass, TOKEN_RETRY - 1)).toBeUndefined();
    expect(hass.callWS).toHaveBeenCalledTimes(1);

    await brandsToken(hass, TOKEN_RETRY);
    expect(hass.callWS).toHaveBeenCalledTimes(2);
  });

  it("goes in the address, dark when the frontend is", () => {
    expect(brandIconUrl("hue", "a b", true)).toBe(
      "/api/brands/integration/hue/dark_icon.png?token=a%20b",
    );
  });
});
