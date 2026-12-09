import { describe, expect, it } from "vitest";
import {
  cssCrossesExpressions,
  minifyCss,
  minifyMarkup,
  minifyTemplates,
} from "../../scripts/minify-templates";

describe("minifyCss", () => {
  it("takes out comments, indentation and what the punctuation needs not", () => {
    const css = `
      /* Like Home Assistant's own. */
      :host {
        display: block;
      }
      .a > .b,
      .c {
        margin: 0 8px;
        color: var(--primary-text-color, #000);
      }
    `;

    expect(minifyCss(css)).toBe(
      ":host{display:block}.a > .b,.c{margin:0 8px;color:var(--primary-text-color,#000)}",
    );
  });

  it("leaves a quoted string as it is, and a quote in a comment alone", () => {
    expect(
      minifyCss(
        ".a::before { content: \"a; b, c: d\"; }\n/* it's */ .b::after { content: '/*keep*/  {x}'; }",
      ),
    ).toBe(
      ".a::before{content:\"a; b, c: d\"}.b::after{content:'/*keep*/  {x}'}",
    );
  });

  it("knows a string or a comment that runs across an expression", () => {
    expect(cssCrossesExpressions(['.a { content: "', '; b"; }'])).toBe(true);
    expect(cssCrossesExpressions([".a { /* ", " */ }"])).toBe(true);
    expect(cssCrossesExpressions(['.a { content: "x', ""])).toBe(true);
    expect(
      cssCrossesExpressions(['.a { content: "x; y"; color: ', "; }"]),
    ).toBe(false);
  });

  it("keeps the whitespace that ends a hex escape, and the combinator after it", () => {
    expect(
      minifyCss(".\\31  .b { color: red; }\n.\\31 0 { color: blue; }"),
    ).toBe(".\\31  .b{color:red}.\\31 0{color:blue}");
  });

  it("never opens a ${ that was not there", () => {
    for (const text of [
      ".price\\\\$ { color: red; }",
      ".a$ { color: red; }",
      ".a$/* x */{ color: red; }",
      ".price\\\\$ { color: red; } /* \\${ */",
    ]) {
      expect(minifyCss(text)).toBe(text);
    }
    expect(minifyCss(".a::before { content: '$'; } .b {}")).toBe(
      ".a::before{content:'$'}.b{}",
    );
    expect(minifyCss(".a\\${ x }", true, true)).toBe(".a\\${x}");
    // A backslash left at the end would escape what comes next.
    expect(minifyCss(".a\\/* */", true, false)).toBe(".a\\/* */");
    expect(minifyCss(".a\\ ", true, true)).toBe(".a\\ ");
    expect(minifyCss(".a\\\\ /* */", true, false)).toBe(".a\\\\ ");
  });

  it("keeps two words two where a comment stood between them", () => {
    expect(minifyCss("@media/**/screen { .a/* x */.b { top: 0 } }")).toBe(
      "@media screen{.a.b{top:0}}",
    );
  });

  it("keeps the space of a descendant combinator", () => {
    expect(minifyCss(".a   .b { top: 0 }")).toBe(".a .b{top:0}");
  });

  it("keeps the space next to an expression, inside the template", () => {
    // `.a ${tag} {`: the space before the expression is a combinator.
    expect(minifyCss(".a\n  ", true, false)).toBe(".a ");
    expect(minifyCss("\n  .b { top: 0 }", false, true)).toBe(" .b{top:0}");
  });

  it("leaves an escape alone", () => {
    expect(minifyCss(".a\\ b { top: 0 }")).toBe(".a\\ b{top:0}");
  });
});

describe("minifyMarkup", () => {
  it("shrinks whitespace with a line break to one space", () => {
    expect(
      minifyMarkup('\n  <div\n    class="a"\n  >\n    Hi there\n  </div>\n'),
    ).toBe(' <div class="a" > Hi there </div> ');
  });

  it("leaves whitespace on one line alone", () => {
    expect(minifyMarkup("<b>a</b>  <i>b</i>")).toBe("<b>a</b>  <i>b</i>");
  });
});

describe("minifyTemplates", () => {
  it("minifies the templates of Lit, nested ones too", () => {
    const code = [
      'import { css, html } from "lit";',
      "const styles = css`",
      "  :host {",
      "    display: block;",
      "  }",
      "`;",
      "const view = (name: string): unknown => html`",
      "  <p>",
      "    ${html`",
      "      <b>${name}</b>",
      "    `}",
      "  </p>",
      "`;",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBe(
      [
        'import { css, html } from "lit";',
        "const styles = css`:host{display:block}`;",
        "const view = (name: string): unknown => html` <p> ${html` <b>${name}</b> `} </p> `;",
      ].join("\n"),
    );
  });

  it("leaves a css template alone where a string runs across an expression", () => {
    const code = [
      'import { css, unsafeCSS } from "lit";',
      "const styles = css`",
      "  .a::before {",
      '    content: "${unsafeCSS("a")}; b";',
      "  }",
      "`;",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBeUndefined();
  });

  it("minifies a file with Windows line endings", () => {
    const code = [
      'import { css } from "lit";',
      "const styles = css`",
      "  :host {",
      "    display: block;",
      "  }",
      "`;",
    ].join("\r\n");

    expect(minifyTemplates(code, "element.ts")).toBe(
      [
        'import { css } from "lit";',
        "const styles = css`:host{display:block}`;",
      ].join("\r\n"),
    );
  });

  it("leaves a css template with a backslash alone", () => {
    const code = [
      'import { css } from "lit";',
      "const styles = css`",
      '  .a::before { content: "a\\\\"; }',
      "`;",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBeUndefined();
  });

  it("leaves a tag alone in a file that declares its own of that name", () => {
    const code = [
      'import { css, html } from "lit";',
      "const styles = css`",
      "  :host { top: 0; }",
      "`;",
      "function view(html = String.raw): string {",
      "  return html`a",
      "  b`;",
      "}",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBe(
      [
        'import { css, html } from "lit";',
        "const styles = css`:host{top:0}`;",
        "function view(html = String.raw): string {",
        "  return html`a",
        "  b`;",
        "}",
      ].join("\n"),
    );
  });

  it("leaves a template alone that is not Lit's", () => {
    const code = [
      'import { css } from "somewhere-else";',
      "const styles = css`",
      "  :host { display: block; }",
      "`;",
      "const text = `",
      "  two lines",
      "`;",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBeUndefined();
  });

  it("leaves a plain template string alone next to Lit's", () => {
    const code = [
      'import { html } from "lit";',
      "const text = `a\n  b`;",
      "const view = html`<p>\n  ${text}\n</p>`;",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBe(
      [
        'import { html } from "lit";',
        "const text = `a\n  b`;",
        "const view = html`<p> ${text} </p>`;",
      ].join("\n"),
    );
  });

  it("counts where a template is past characters of more than one byte", () => {
    const code = [
      'import { css } from "lit";',
      "// The ghost 👻 says boo.",
      "const styles = css`",
      "  :host { display: block; }",
      "`;",
    ].join("\n");

    expect(minifyTemplates(code, "element.ts")).toBe(
      [
        'import { css } from "lit";',
        "// The ghost 👻 says boo.",
        "const styles = css`:host{display:block}`;",
      ].join("\n"),
    );
  });
});
