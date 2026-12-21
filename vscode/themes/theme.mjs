// Home Assistant's cards become the editing surface. The page around them
// carries through to the explorer, title bar and inactive tabs.
function channels(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function luminance(hex) {
  const [r, g, b] = channels(hex).map((value) => {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mix(base, tint, amount) {
  const rgb = channels(tint);
  return (
    "#" +
    channels(base)
      .map((c, i) =>
        Math.round(c + (rgb[i] - c) * amount)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

// Keep the original shade whenever it meets the target on its new surface.
function readable(color, surface, target) {
  const background = luminance(surface) + 0.05;
  const end = background > Math.sqrt(0.05 * 1.05) ? "#000000" : "#ffffff";
  for (let i = 0; i < 100; i++) {
    const candidate = i ? mix(color, end, i / 100) : color;
    const ratio = (luminance(candidate) + 0.05) / background;
    if (Math.max(ratio, 1 / ratio) >= target) return candidate;
  }
  return end;
}

export function colorTheme(label, mode, palette, highContrast) {
  const dark = mode === "dark";
  const minimum = highContrast ? 7 : 4.5;
  const page = palette["primary-background-color"];
  const editor = palette["card-background-color"] ?? page;
  const panel = palette["secondary-background-color"] ?? page;
  const text = readable(
    palette["primary-text-color"] ??
      palette["ha-color-text-primary"] ??
      palette[dark ? "ha-color-neutral-90" : "ha-color-neutral-05"],
    editor,
    minimum,
  );
  const subdued = readable(
    palette["secondary-text-color"] ??
      palette["ha-color-text-secondary"] ??
      palette[dark ? "ha-color-neutral-70" : "ha-color-neutral-40"] ??
      text,
    page,
    minimum,
  );
  // Link and status colors also appear on the sidebar and in the explorer.
  const shared = (color) =>
    readable(readable(color, editor, minimum), page, minimum);
  const primary = shared(palette["primary-color"]);
  const focus = readable(
    palette["ha-color-focus"] ?? primary,
    page,
    highContrast ? 4.5 : 3,
  );
  const edge = highContrast
    ? text
    : (palette["ha-card-border-color"] ?? mix(page, text, 0.18));
  const border = readable(
    palette["ha-color-border-neutral-normal"] ?? edge,
    editor,
    highContrast ? 4.5 : 3,
  );
  const fill =
    palette["ha-color-fill-primary-loud-resting"] ??
    palette["accent-color"] ??
    palette["primary-color"];
  const onFill = readable(
    palette["ha-color-on-primary-loud"] ??
      palette["text-accent-color"] ??
      (dark ? editor : text),
    fill,
    minimum,
  );
  const hover = readable(
    palette["ha-color-fill-primary-loud-hover"] ??
      mix(fill, dark ? "#ffffff" : "#000000", 0.06),
    onFill,
    minimum,
  );
  const selected = highContrast ? fill : mix(page, primary, dark ? 0.16 : 0.12);
  const onSelected = highContrast ? onFill : readable(text, selected, minimum);
  const muted = readable(subdued, editor, minimum);
  const error = shared(palette["error-color"]);
  const warning = shared(palette["warning-color"]);
  const success = shared(palette["success-color"]);
  const info = shared(palette["info-color"] ?? primary);
  const syntax = (key, fallback) =>
    readable(palette["codemirror-" + key] ?? fallback, editor, minimum);
  const property = syntax("property", primary);
  const variable = syntax("variable", primary);
  const string = syntax("string", success);
  const number = syntax("number", warning);
  const atom = syntax("atom", info);
  const keyword = syntax("keyword", info);
  const fn = syntax("def", keyword);
  const operator = syntax("operator", muted);
  const comment = syntax("comment", muted);
  const rule = (name, scope, foreground, fontStyle) => ({
    name,
    scope,
    settings: { foreground, ...(fontStyle ? { fontStyle } : {}) },
  });

  return {
    $schema: "vscode://schemas/color-theme",
    name: label,
    type: mode,
    colors: {
      foreground: text,
      descriptionForeground: subdued,
      errorForeground: error,
      focusBorder: focus,
      ...(highContrast && {
        contrastBorder: text,
        contrastActiveBorder: focus,
      }),
      "icon.foreground": subdued,
      "textLink.foreground": primary,
      "textLink.activeForeground": primary,
      "textCodeBlock.background": panel,
      "progressBar.background": focus,
      "titleBar.activeBackground": page,
      "titleBar.activeForeground": text,
      "titleBar.inactiveBackground": page,
      "titleBar.inactiveForeground": subdued,
      "titleBar.border": edge,
      "activityBar.background": page,
      "activityBar.foreground": primary,
      "activityBar.inactiveForeground": subdued,
      "activityBar.activeBorder": focus,
      "activityBar.border": edge,
      "activityBarBadge.background": fill,
      "activityBarBadge.foreground": onFill,
      "sideBar.background": page,
      "sideBar.foreground": text,
      "sideBar.border": edge,
      "sideBarTitle.foreground": text,
      "sideBarSectionHeader.background": page,
      "sideBarSectionHeader.foreground": text,
      "sideBarSectionHeader.border": edge,
      "tree.indentGuidesStroke": border,
      "list.activeSelectionBackground": selected,
      "list.activeSelectionForeground": onSelected,
      "list.inactiveSelectionBackground": panel,
      "list.inactiveSelectionForeground": readable(text, panel, minimum),
      "list.focusBackground": selected,
      "list.focusForeground": onSelected,
      "list.focusOutline": focus,
      "list.hoverBackground": mix(page, primary, 0.07),
      "list.hoverForeground": text,
      "list.highlightForeground": primary,
      "list.focusHighlightForeground": readable(primary, selected, minimum),
      "quickInput.background": editor,
      "quickInput.foreground": text,
      "quickInputList.focusBackground": selected,
      "quickInputList.focusForeground": onSelected,
      "input.background": editor,
      "input.foreground": text,
      "input.placeholderForeground": muted,
      "input.border": border,
      "dropdown.background": editor,
      "dropdown.foreground": text,
      "dropdown.border": border,
      "button.background": fill,
      "button.foreground": onFill,
      "button.hoverBackground": hover,
      "button.secondaryBackground": panel,
      "button.secondaryForeground": readable(text, panel, minimum),
      "badge.background": fill,
      "badge.foreground": onFill,
      "editorGroup.border": edge,
      "editorGroupHeader.tabsBackground": page,
      "tab.activeBackground": editor,
      "tab.activeForeground": text,
      "tab.activeBorderTop": focus,
      "tab.inactiveBackground": page,
      "tab.inactiveForeground": subdued,
      "tab.border": edge,
      "editor.background": editor,
      "editor.foreground": text,
      "editorCursor.foreground": primary,
      "editorLineNumber.foreground": muted,
      "editorLineNumber.activeForeground": primary,
      "editorIndentGuide.background1": edge,
      "editorIndentGuide.activeBackground1": border,
      "editorWhitespace.foreground": border,
      "editor.selectionBackground": highContrast ? fill : primary + "38",
      ...(highContrast && { "editor.selectionForeground": onFill }),
      "editor.inactiveSelectionBackground": primary + "24",
      "editor.selectionHighlightBackground": primary + "1a",
      "editor.findMatchBackground": warning + "42",
      "editor.findMatchBorder": warning,
      "editor.findMatchHighlightBackground": warning + "26",
      "editor.lineHighlightBorder": highContrast ? border : primary + "26",
      "editorBracketMatch.border": primary,
      "editorBracketMatch.background": primary + "19",
      "editorWidget.background": editor,
      "editorWidget.foreground": text,
      "editorWidget.border": border,
      "editorSuggestWidget.selectedBackground": selected,
      "editorSuggestWidget.selectedForeground": onSelected,
      "editorHoverWidget.background": editor,
      "editorHoverWidget.border": border,
      "editorError.foreground": error,
      "editorWarning.foreground": warning,
      "editorInfo.foreground": info,
      "problemsErrorIcon.foreground": error,
      "problemsWarningIcon.foreground": warning,
      "problemsInfoIcon.foreground": info,
      "editorGutter.addedBackground": success,
      "editorGutter.modifiedBackground": info,
      "editorGutter.deletedBackground": error,
      "diffEditor.insertedTextBackground": success + "30",
      "diffEditor.removedTextBackground": error + "30",
      "gitDecoration.addedResourceForeground": success,
      "gitDecoration.modifiedResourceForeground": info,
      "gitDecoration.deletedResourceForeground": error,
      "panel.background": editor,
      "panel.border": edge,
      "panelTitle.activeBorder": focus,
      "panelTitle.activeForeground": text,
      "panelTitle.inactiveForeground": muted,
      "terminal.background": editor,
      "terminal.foreground": text,
      "statusBar.background": page,
      "statusBar.foreground": text,
      "statusBar.border": edge,
      "statusBar.noFolderBackground": page,
      "statusBar.noFolderForeground": text,
      "statusBarItem.remoteBackground": fill,
      "statusBarItem.remoteForeground": onFill,
    },
    tokenColors: [
      rule(
        "Embedded code",
        [
          "meta.embedded",
          "meta.embedded.inline.jinja",
          "meta.embedded.block.jinja",
        ],
        text,
      ),
      rule("Comments", ["comment", "comment.block.jinja"], comment, "italic"),
      rule(
        "Strings",
        ["string", "string.quoted.single.jinja", "string.quoted.double.jinja"],
        string,
      ),
      rule("Escapes", ["constant.character.escape", "constant.regexp"], atom),
      rule("Numbers", ["constant.numeric", "constant.numeric.jinja"], number),
      rule(
        "Constants",
        ["constant.language", "constant.language.jinja", "support.constant"],
        atom,
      ),
      rule(
        "Keywords",
        ["keyword", "storage", "keyword.control.jinja"],
        keyword,
      ),
      rule(
        "Operators",
        [
          "keyword.operator",
          "keyword.operator.jinja",
          "punctuation.separator.mapping.yaml",
        ],
        operator,
      ),
      rule(
        "Types",
        ["entity.name.type", "support.type", "entity.name.class"],
        atom,
      ),
      rule(
        "Functions",
        [
          "entity.name.function",
          "support.function",
          "support.function.jinja",
          "support.function.filter.jinja",
        ],
        fn,
      ),
      rule("Variables", ["variable", "variable.other.jinja"], variable),
      rule(
        "Properties",
        [
          "variable.other.property",
          "support.type.property-name",
          "entity.other.attribute-name",
          "entity.name.tag",
        ],
        property,
      ),
      rule(
        "YAML keys",
        ["entity.name.tag.yaml", "meta.map.key.yaml", "meta.flow.map.key.yaml"],
        property,
      ),
      rule(
        "YAML tags and references",
        [
          "storage.type.tag.yaml",
          "storage.type.tag.shorthand.yaml",
          "variable.other.anchor.yaml",
          "variable.other.alias.yaml",
        ],
        atom,
        "bold",
      ),
      rule(
        "Jinja delimiters",
        ["punctuation.section.embedded.jinja"],
        keyword,
        "bold",
      ),
      rule("Headings", ["markup.heading", "markup.bold"], primary, "bold"),
      rule("Invalid syntax", ["invalid"], error, "underline"),
    ],
    semanticHighlighting: true,
    semanticTokenColors: {
      spookHeading: { foreground: primary, bold: true },
      spookBold: { foreground: text, bold: true },
      spookItalic: { foreground: text, italic: true },
      spookCode: atom,
      spookLink: { foreground: property, underline: true },
      property,
      variable,
      string,
      number,
      keyword,
      operator,
      comment,
      function: fn,
      method: fn,
      type: atom,
      enumMember: atom,
      parameter: variable,
    },
  };
}
