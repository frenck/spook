import { afterEach, describe, expect, it, vi } from "vitest";
import {
  askForVSCode,
  isExpired,
  openVSCodeForTheWeb,
  vscodeAddress,
} from "../src/vscode";
import { fetchSpookSavedDocuments } from "../src/websocket/editor-saved-documents";

const TICKET = "0123456789abcdef".repeat(3);
const HALL = { kind: "automation", key: "hall" } as const;

const answering = (answer: unknown) => ({
  callWS: vi.fn().mockResolvedValue(answer),
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("askForVSCode", () => {
  it("names the document to Spook, and only the ticket in the address", async () => {
    const hass = answering({ ticket: TICKET });

    const handoff = await askForVSCode(hass, HALL, "the_issue");

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/editor/handoff",
      kind: "automation",
      key: "hall",
      issue_id: "the_issue",
    });
    expect(vscodeAddress("vscode-insiders", handoff)).toBe(
      `vscode-insiders://frenck.spook/open?ticket=${TICKET}`,
    );
  });

  it("hands over a template that is saved nowhere, and not in the address", async () => {
    const hass = answering({ ticket: TICKET });
    const template = "{{ states('sun.sun') }}";

    const handoff = await askForVSCode(hass, { kind: "template", template });

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/editor/handoff_template",
      template,
    });
    expect(vscodeAddress("vscode", handoff)).toBe(
      `vscode://frenck.spook/open?ticket=${TICKET}`,
    );
  });

  it("leaves the issue out for a thing as a whole", async () => {
    const hass = answering({ ticket: TICKET });

    await askForVSCode(hass, HALL);

    expect(hass.callWS).toHaveBeenCalledExactlyOnceWith({
      type: "spook/editor/handoff",
      kind: "automation",
      key: "hall",
    });
  });

  it.each([undefined, 12, "", `${TICKET}&host=example.com`])(
    "refuses %s for a ticket",
    async (ticket) => {
      await expect(askForVSCode(answering({ ticket }), HALL)).rejects.toThrow(
        "Invalid ticket",
      );
    },
  );

  it("keeps only the windows that look like one, each once", async () => {
    const sessions = ["abcdef012345", 12, "bad", "abcdef012345"];

    const { windows } = await askForVSCode(
      answering({ ticket: TICKET, sessions }),
      HALL,
    );

    expect(windows).toEqual(["abcdef012345"]);
  });

  it.each([
    [undefined, undefined],
    ["abcdef012345", undefined],
    [[], []],
    [["abcdef012345", 12, "bad", "abcdef012345"], ["abcdef012345"]],
  ])(
    "takes %j for the windows of Studio Code Server",
    async (studio, expected) => {
      const handoff = await askForVSCode(
        answering({ ticket: TICKET, studio }),
        HALL,
      );

      expect(handoff.studio).toEqual(expected);
    },
  );

  it("knows when a ticket is too old, counted from the asking", async () => {
    vi.useFakeTimers({ now: 0, toFake: ["Date"] });
    const handoff = await askForVSCode(answering({ ticket: TICKET }), HALL);

    vi.setSystemTime(59_999);
    expect(isExpired(handoff)).toBe(false);
    vi.setSystemTime(60_000);
    expect(isExpired(handoff)).toBe(true);
  });
});

it("opens VS Code for the Web without a ticket", () => {
  const open = vi.fn();
  vi.stubGlobal("window", { open });

  openVSCodeForTheWeb();

  expect(open).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^https:\/\/vscode\.dev\/\?utm_/),
    "_blank",
    "noopener,noreferrer",
  );
});

it("asks about every document, in parts that Spook takes", async () => {
  const documentsOf = (ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, { kind: "script", key: id }]));
  const callWS = vi.fn(async ({ ids }: { ids: string[] }) => ({
    documents: documentsOf(ids),
  }));
  const hass = { callWS } as unknown as Parameters<
    typeof fetchSpookSavedDocuments
  >[0];
  const ids = Array.from({ length: 1200 }, (_, index) => `script.s${index}`);

  const answer = await fetchSpookSavedDocuments(hass, ids);

  expect(answer).toEqual({ documents: documentsOf(ids) });
  expect(callWS.mock.calls).toEqual([
    [{ type: "spook/editor/saved_documents", ids: ids.slice(0, 1000) }],
    [{ type: "spook/editor/saved_documents", ids: ids.slice(1000) }],
  ]);
});
