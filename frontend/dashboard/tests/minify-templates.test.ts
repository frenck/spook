import { parseAst } from "vite";
import { describe, expect, it } from "vitest";
import {
  applyEdits,
  minifyCss,
  minifyHtml,
  templateEdits,
} from "../../scripts/minify-templates.ts";

/** The code as the build hands it on, through the bundler's own parser. */
const minified = (code: string): string =>
  applyEdits(
    code,
    templateEdits(
      code,
      parseAst(code) as unknown as Parameters<typeof templateEdits>[1],
    ),
  );

describe("minifying styles", () => {
  it("drops comments and indentation", () => {
    expect(
      minifyCss(`
        /* The badge, like core's. */
        :host {
          display: block;
        }
        ha-badge.error,
        .message {
          --badge-color: var(--red-color, #f00);
          max-width: calc(var(--size) / 2);
        }
      `),
    ).toBe(
      ":host{display: block;}ha-badge.error,.message{--badge-color: var(--red-color,#f00);max-width: calc(var(--size) / 2);}",
    );
  });

  it("keeps a space next to a colon, which a selector needs", () => {
    expect(minifyCss(".row :hover { color: red }")).toBe(
      ".row :hover{color: red}",
    );
  });

  it("adds no space where a comment had none around it", () => {
    expect(minifyCss(".row/* note */:hover { color: red }")).toBe(
      ".row:hover{color: red}",
    );
    expect(minifyCss(".row /* note */ :hover { color: red }")).toBe(
      ".row :hover{color: red}",
    );
  });

  it("leaves quoted text alone", () => {
    expect(minifyCss(`.icon::before { content: " ,  { } "; }`)).toBe(
      `.icon::before{content: " ,  { } ";}`,
    );
    expect(minifyCss(`a { content: "say \\"  hi\\"" }`)).toBe(
      `a{content: "say \\"  hi\\""}`,
    );
  });
});

describe("minifying templates", () => {
  it("turns indentation into one space, and leaves other spaces", () => {
    expect(minifyHtml("\n  <p>\n    two  words\n  </p>\n")).toBe(
      " <p> two  words </p> ",
    );
  });
});

describe("minifying the literals of code", () => {
  it("minifies css and html literals, and leaves other strings", () => {
    const code = [
      "const a = css`\n  :host {\n    display: block;\n  }\n`;",
      "const b = html`\n  <p class=${x}>\n    ${y}\n  </p>\n`;",
      "const c = `\n  kept\n`;",
      "const d = other`\n  kept\n`;",
    ].join("\n");

    expect(minified(code)).toBe(
      [
        "const a = css`:host{display: block;}`;",
        "const b = html` <p class=${x}> ${y} </p> `;",
        "const c = `\n  kept\n`;",
        "const d = other`\n  kept\n`;",
      ].join("\n"),
    );
  });

  it("minifies a template inside a template", () => {
    expect(
      minified(
        "html`\n  <ul>\n    ${items.map((i) => html`\n      <li>${i}</li>\n    `)}\n  </ul>\n`",
      ),
    ).toBe("html` <ul> ${items.map((i) => html` <li>${i}</li> `)} </ul> `");
  });

  it("leaves a css literal with an interpolation alone", () => {
    const code = "css`\n  :host {\n    ${unsafeCSS(x)}\n  }\n`";

    expect(minified(code)).toBe(code);
  });
});
