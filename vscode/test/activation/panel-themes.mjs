// What VS Code gives a webview: its default stylesheet and the colours of a
// theme. High contrast leaves some of them out, like the background of a
// second button, so a page has to manage without.
const shared = {
  "font-family": "-apple-system, 'Segoe UI', system-ui, sans-serif",
  "editor-font-family": "Menlo, Consolas, monospace",
  "editor-font-size": "12px",
};

const dark = {
  foreground: "#cccccc",
  "badge-background": "#616161",
  "badge-foreground": "#f8f8f8",
  "button-background": "#0078d4",
  "button-border": "#ffffff1a",
  "button-foreground": "#ffffff",
  "button-hoverBackground": "#026ec1",
  "button-secondaryBackground": "#00000000",
  "button-secondaryForeground": "#cccccc",
  "button-secondaryHoverBackground": "#2b2b2b",
  "charts-green": "#89d185",
  "charts-orange": "#d18616",
  "charts-purple": "#b180d7",
  "charts-yellow": "#cca700",
  descriptionForeground: "#9d9d9d",
  disabledForeground: "#cccccc80",
  "dropdown-background": "#313131",
  "dropdown-border": "#3c3c3c",
  "dropdown-foreground": "#cccccc",
  "editor-background": "#1f1f1f",
  "editor-foreground": "#cccccc",
  "editorError-foreground": "#f14c4c",
  "editorWarning-foreground": "#cca700",
  "editorWidget-background": "#202020",
  errorForeground: "#f85149",
  focusBorder: "#0078d4",
  "input-background": "#313131",
  "input-border": "#3c3c3c",
  "input-foreground": "#cccccc",
  "input-placeholderForeground": "#989898",
  "inputValidation-warningBackground": "#352a05",
  "inputValidation-warningBorder": "#b89500",
  "list-hoverBackground": "#2a2d2e",
  "list-inactiveSelectionBackground": "#37373d",
  "panel-border": "#2b2b2b",
  "sideBar-background": "#181818",
  "sideBar-foreground": "#cccccc",
  "testing-iconPassed": "#73c991",
  "textBlockQuote-background": "#2b2b2b",
  "textCodeBlock-background": "#2b2b2b",
  "textLink-foreground": "#4daafc",
  "toolbar-hoverBackground": "#5a5d5e50",
  "tree-indentGuidesActiveStroke": "#585858",
  "widget-border": "#313131",
};

const light = {
  foreground: "#3b3b3b",
  "badge-background": "#cccccc",
  "badge-foreground": "#3b3b3b",
  "button-background": "#005fb8",
  "button-border": "#0000001a",
  "button-foreground": "#ffffff",
  "button-hoverBackground": "#0258a8",
  "button-secondaryBackground": "#e5e5e5",
  "button-secondaryForeground": "#3b3b3b",
  "button-secondaryHoverBackground": "#cccccc",
  "charts-green": "#388a34",
  "charts-orange": "#d18616",
  "charts-purple": "#652d90",
  "charts-yellow": "#bf8803",
  descriptionForeground: "#3b3b3b",
  disabledForeground: "#61616180",
  "dropdown-background": "#ffffff",
  "dropdown-border": "#cecece",
  "dropdown-foreground": "#3b3b3b",
  "editor-background": "#ffffff",
  "editor-foreground": "#3b3b3b",
  "editorError-foreground": "#e51400",
  "editorWarning-foreground": "#bf8803",
  "editorWidget-background": "#f8f8f8",
  errorForeground: "#f85149",
  focusBorder: "#005fb8",
  "input-background": "#ffffff",
  "input-border": "#cecece",
  "input-foreground": "#3b3b3b",
  "input-placeholderForeground": "#767676",
  "inputValidation-warningBackground": "#f6f5d2",
  "inputValidation-warningBorder": "#b89500",
  "list-hoverBackground": "#f2f2f2",
  "list-inactiveSelectionBackground": "#e4e6f1",
  "panel-border": "#e5e5e5",
  "sideBar-background": "#f8f8f8",
  "sideBar-foreground": "#3b3b3b",
  "testing-iconPassed": "#73c991",
  "textBlockQuote-background": "#f8f8f8",
  "textCodeBlock-background": "#f8f8f8",
  "textLink-foreground": "#005fb8",
  "toolbar-hoverBackground": "#b8b8b850",
  "tree-indentGuidesActiveStroke": "#a9a9a9",
  "widget-border": "#e5e5e5",
};

const highContrast = {
  foreground: "#ffffff",
  "badge-background": "#000000",
  "badge-foreground": "#ffffff",
  "button-background": "#000000",
  "button-border": "#6fc3df",
  "button-foreground": "#ffffff",
  "button-hoverBackground": "#000000",
  "button-secondaryForeground": "#ffffff",
  "charts-green": "#89d185",
  "charts-orange": "#ab5a00",
  "charts-purple": "#b180d7",
  "charts-yellow": "#ffd370",
  contrastActiveBorder: "#f38518",
  contrastBorder: "#6fc3df",
  descriptionForeground: "#ffffffb3",
  disabledForeground: "#a5a5a5",
  "dropdown-background": "#000000",
  "dropdown-border": "#6fc3df",
  "dropdown-foreground": "#ffffff",
  "editor-background": "#000000",
  "editor-foreground": "#ffffff",
  "editorError-foreground": "#f48771",
  "editorWarning-foreground": "#ffd370",
  "editorWidget-background": "#0c141f",
  errorForeground: "#f48771",
  focusBorder: "#f38518",
  "input-background": "#000000",
  "input-border": "#6fc3df",
  "input-foreground": "#ffffff",
  "input-placeholderForeground": "#ffffffb3",
  "inputValidation-warningBackground": "#000000",
  "inputValidation-warningBorder": "#6fc3df",
  "list-hoverBackground": "#ffffff1a",
  "panel-border": "#6fc3df",
  "sideBar-background": "#000000",
  "testing-iconPassed": "#73c991",
  "textCodeBlock-background": "#000000",
  "textLink-foreground": "#21a6ff",
  "tree-indentGuidesActiveStroke": "#a9a9a9",
  "widget-border": "#6fc3df",
};

const highContrastLight = {
  foreground: "#292929",
  "badge-background": "#0f4a85",
  "badge-foreground": "#ffffff",
  "button-background": "#0f4a85",
  "button-border": "#0f4a85",
  "button-foreground": "#ffffff",
  "button-hoverBackground": "#0f4a85",
  "button-secondaryBackground": "#ffffff",
  "button-secondaryForeground": "#292929",
  "charts-green": "#374e06",
  "charts-orange": "#0f4a85",
  "charts-purple": "#652d90",
  "charts-yellow": "#895503",
  contrastActiveBorder: "#006bbd",
  contrastBorder: "#0f4a85",
  descriptionForeground: "#292929b3",
  disabledForeground: "#7f7f7f",
  "dropdown-background": "#ffffff",
  "dropdown-border": "#0f4a85",
  "dropdown-foreground": "#292929",
  "editor-background": "#ffffff",
  "editor-foreground": "#292929",
  "editorError-foreground": "#b5200d",
  "editorWarning-foreground": "#895503",
  "editorWidget-background": "#ffffff",
  errorForeground: "#b5200d",
  focusBorder: "#006bbd",
  "input-background": "#ffffff",
  "input-border": "#0f4a85",
  "input-foreground": "#292929",
  "input-placeholderForeground": "#292929b3",
  "inputValidation-warningBackground": "#ffffff",
  "inputValidation-warningBorder": "#0f4a85",
  "inputValidation-warningForeground": "#292929",
  "list-hoverBackground": "#0f4a851a",
  "list-inactiveSelectionBackground": "#0f4a851a",
  "panel-border": "#0f4a85",
  "sideBar-background": "#ffffff",
  "testing-iconPassed": "#007100",
  "textBlockQuote-background": "#f2f2f2",
  "textCodeBlock-background": "#f2f2f2",
  "textLink-foreground": "#0f4a85",
  "tree-indentGuidesActiveStroke": "#a5a5a5",
  "widget-border": "#0f4a85",
};

// The light high contrast theme carries the class of the dark one as well.
export const themes = {
  light: { classes: ["vscode-light"], colors: light },
  dark: { classes: ["vscode-dark"], colors: dark },
  "high contrast": {
    classes: ["vscode-high-contrast"],
    colors: highContrast,
  },
  "high contrast light": {
    classes: ["vscode-high-contrast-light", "vscode-high-contrast"],
    colors: highContrastLight,
  },
};

// VS Code puts it before the content security policy of the page.
export const defaultStyles = `@layer vscode-default {
  body { background-color: transparent; color: var(--vscode-editor-foreground);
    font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
    margin: 0; padding: 0 20px }
  img, video { max-width: 100%; max-height: 100% }
  a:focus, input:focus, select:focus, textarea:focus {
    outline: 1px solid -webkit-focus-ring-color; outline-offset: -1px }
  code { font-family: var(--monaco-monospace-font); padding: 1px 3px; border-radius: 4px }
  pre code { background-color: transparent; padding: 0 }
}`;

// Zooming to 200% halves the room, and larger letters do the same.
export async function applyTheme(tab, name, fontSize = 13) {
  const { classes, colors } = themes[name];
  const variables = Object.entries({
    ...shared,
    ...colors,
    "font-size": fontSize + "px",
  });
  await tab.evaluate(
    ({ classes, variables, background }) => {
      const root = document.documentElement;
      root.removeAttribute("style");
      for (const [key, value] of variables)
        root.style.setProperty("--vscode-" + key, value);
      // The editor behind the page.
      root.style.background = background;
      document.body.classList.remove(
        ...[...document.body.classList].filter((name) =>
          name.startsWith("vscode-"),
        ),
      );
      document.body.classList.add(...classes);
    },
    { classes, variables, background: colors["editor-background"] },
  );
}
