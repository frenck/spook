import { describe, expect, it } from "vitest";
import {
  BROWSER_DASHBOARD_COOKIE,
  isDashboardPath,
  readBrowserDashboard,
  writeBrowserDashboard,
} from "../src/browser-dashboard";

/**
 * The cookies of a browser, the way `document.cookie` hands them out: read
 * as one line, written one at a time, gone at a `Max-Age` of 0.
 */
class CookieJar {
  readonly written: string[] = [];
  private readonly cookies = new Map<string, string>();

  constructor(
    initial: Record<string, string> = {},
    private readonly refuses = false,
  ) {
    for (const [name, value] of Object.entries(initial)) {
      this.cookies.set(name, value);
    }
  }

  get cookie(): string {
    return [...this.cookies]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  set cookie(line: string) {
    this.written.push(line);
    if (this.refuses) {
      return;
    }

    const [pair = "", ...attributes] = line.split("; ");
    const [name = "", value = ""] = pair.split("=");
    if (attributes.includes("Max-Age=0")) {
      this.cookies.delete(name);
    } else {
      this.cookies.set(name, value);
    }
  }
}

describe("isDashboardPath", () => {
  it("takes the addresses Home Assistant gives dashboards", () => {
    for (const path of ["home", "energy", "dashboard-hallway", "my_wall-1"]) {
      expect(isDashboardPath(path)).toBe(true);
    }
  });

  it("refuses anything that could lead elsewhere", () => {
    for (const path of ["", "/home", "//example.com", "a/b", "x:y", null, 1]) {
      expect(isDashboardPath(path)).toBe(false);
    }
  });
});

describe("the dashboard of this browser", () => {
  it("is what was picked, until it is forgotten", () => {
    const jar = new CookieJar({ other: "cookie" });

    expect(readBrowserDashboard(jar)).toBeUndefined();

    expect(writeBrowserDashboard(jar, "dashboard-hallway", false)).toBe(true);
    expect(readBrowserDashboard(jar)).toBe("dashboard-hallway");

    expect(writeBrowserDashboard(jar, undefined, false)).toBe(true);
    expect(readBrowserDashboard(jar)).toBeUndefined();
    expect(jar.cookie).toBe("other=cookie");
  });

  it("is a cookie for Home Assistant's pages alone, for 400 days", () => {
    const jar = new CookieJar();

    writeBrowserDashboard(jar, "dashboard-hallway", false);
    writeBrowserDashboard(jar, "dashboard-hallway", true);
    writeBrowserDashboard(jar, undefined, false);

    expect(jar.written).toEqual([
      `${BROWSER_DASHBOARD_COOKIE}=dashboard-hallway; Path=/; Max-Age=34560000; SameSite=Strict`,
      `${BROWSER_DASHBOARD_COOKIE}=dashboard-hallway; Path=/; Max-Age=34560000; SameSite=Strict; Secure`,
      `${BROWSER_DASHBOARD_COOKIE}=; Path=/; Max-Age=0; SameSite=Strict`,
    ]);
  });

  it("finds it among the other cookies", () => {
    const jar = new CookieJar({
      a: "1",
      [`x${BROWSER_DASHBOARD_COOKIE}`]: "not-this",
      [BROWSER_DASHBOARD_COOKIE]: "energy",
    });

    expect(readBrowserDashboard(jar)).toBe("energy");
  });

  it("is nothing when the cookie holds something else", () => {
    const jar = new CookieJar({ [BROWSER_DASHBOARD_COOKIE]: "//example.com" });

    expect(readBrowserDashboard(jar)).toBeUndefined();
  });

  it("says so when the browser does not keep it", () => {
    const jar = new CookieJar({}, true);

    expect(writeBrowserDashboard(jar, "dashboard-hallway", false)).toBe(false);
  });

  it("refuses to save what is not the address of a dashboard", () => {
    const jar = new CookieJar();

    expect(() => writeBrowserDashboard(jar, "//example.com", false)).toThrow();
    expect(jar.written).toEqual([]);
  });
});
