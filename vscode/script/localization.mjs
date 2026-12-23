// Scan syntax rather than source lines so multiline calls, escaped literals and
// both branches of a conditional have the same meaning as in the editor.
import { existsSync, globSync, readFileSync } from "node:fs";
import { API } from "typescript/sync";
import * as ts from "typescript/ast";

const api = new API();
const properties = new Set([
  "title",
  "tooltip",
  "placeHolder",
  "placeholder",
  "prompt",
  "description",
  "detail",
  "label",
]);
// Extension identifiers, YAML syntax, icon names and product names are literal.
const identifiers = new Set([
  "$(hubot) Home Assistant by Spook",
  "$(book) home-assistant",
  "spook.boo",
  "Copilot",
  "Claude Code · Codex · Copilot CLI",
  "Terminal & SSH",
  "Advanced SSH & Web Terminal",
  "group.",
  "sensor · ",
  "binary_sensor · ",
  "use_blueprint · ",
  "tag",
  "!input ",
  "trigger.",
  "trigger.idx",
  "states. ",
  "null",
]);
// These tables are translated by their consumers, once the editor locale is known.
const deferred = new Set([
  "src/editor/automations/recipes.ts",
  "src/editor/dashboards/card-fields.ts",
  "src/editor/dashboards/display-fields.ts",
  "src/editor/dashboards/utility-fields.ts",
  "src/editor/dashboards/entity-rows/fields.ts",
  "src/editor/diagnostics/diagnostics-model.ts",
  "src/editor/explore/home-picker.ts",
  "src/editor/operations/reloads.ts",
  "src/editor/search/reference-roles.ts",
  "src/editor/templates/members/trigger.ts",
  "src/editor/templates/arguments/attributes.ts",
  "src/editor/dashboards/gestures/catalog.ts",
  "src/editor/dashboards/energy-fields.ts",
  "src/editor/dashboards/card-types.ts",
]);
const catalog = JSON.parse(readFileSync("l10n/bundle.l10n.json", "utf8"));
const extracted = new Set();
const literals = process.argv.includes("--unused") ? new Set() : undefined;
const problems = [];
const dialogs = new Set([
  "setStatusBarMessage",
  "showWarningMessage",
  "showErrorMessage",
  "showInformationMessage",
]);
const helpers = new Set(["t", "local", "htmlText", "countText", "pluralKey"]);

function scan(file, source) {
  // Resolve local constants at the declaration site, where their own dependencies
  // are in scope. Parameters and mutable bindings shadow outer constants.
  const scopes = new Map();
  function bindings(scope) {
    if (scopes.has(scope)) return scopes.get(scope);
    const names = new Map();
    function bind(name, value) {
      if (ts.isIdentifier(name)) names.set(name.text, value);
      else
        for (const element of name.elements)
          if (element.name) bind(element.name);
    }
    if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters) bind(parameter.name);
    } else {
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const list = statement.declarationList;
        for (const declaration of list.declarations)
          bind(
            declaration.name,
            list.flags & ts.NodeFlags.Const
              ? declaration.initializer
              : undefined,
          );
      }
    }
    scopes.set(scope, names);
    return names;
  }
  function initializer(node) {
    for (let scope = node.parent; scope; scope = scope.parent) {
      if (
        !ts.isBlock(scope) &&
        !ts.isSourceFile(scope) &&
        !ts.isFunctionLike(scope)
      )
        continue;
      const names = bindings(scope);
      if (names.has(node.text)) return names.get(node.text);
    }
  }
  function location(node) {
    return file + ":" + source.slice(0, node.getStart()).split("\n").length;
  }
  const visiting = new Set();
  function check(node, translated, indirect = false) {
    if (!node || visiting.has(node)) return;
    if (ts.isIdentifier(node)) {
      visiting.add(node);
      check(initializer(node), translated, true);
      visiting.delete(node);
      return;
    }
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
      return check(node.expression, translated, indirect);
    if (ts.isConditionalExpression(node)) {
      check(node.whenTrue, translated, indirect);
      check(node.whenFalse, translated, indirect);
      return;
    }
    if (ts.isParenthesizedExpression(node))
      return check(node.expression, translated, indirect);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      if (translated) {
        // Some lookup keys are derived from YAML identifiers (e.g. title + "s").
        if (indirect && !ts.isStringLiteral(node.left)) return;
        problems.push(
          location(node) +
            ": use placeholders instead of constructing a translation key",
        );
        return;
      }
      check(node.left, false);
      check(node.right, false);
      return;
    }
    const literal =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
    if (!literal && !ts.isTemplateExpression(node)) return;
    const message = literal
      ? node.text
      : [
          node.head.text,
          ...node.templateSpans.map((span) => span.literal.text),
        ].join(" ");
    if (!translated && identifiers.has(message)) return;
    // These input examples are literal syntax in every language.
    if (
      !translated &&
      (message === "https://home.example.com" ||
        message === "homeassistant.local:8123" ||
        message === "data['actions'][0]['data']['brightness_pct']")
    )
      return;
    if (
      !translated &&
      /^(?:Spook|Studio Code Server|X-ray|Home Assistant)?[ ·:]*$/.test(
        message.replace(/\$\([\w~-]+\)/g, "").trim(),
      )
    )
      return;
    if (translated && !literal) {
      problems.push(
        location(node) +
          ": use placeholders instead of constructing a translation key",
      );
      return;
    }
    if (translated) {
      extracted.add(message);
      if (Object.hasOwn(catalog, message)) return;
    } else if (!/[A-Za-z]{2}/.test(message)) return;
    problems.push(
      location(node) +
        " " +
        (translated ? "missing catalog entry" : "untranslated UI text") +
        " " +
        JSON.stringify(message),
    );
  }

  function isTranslation(node) {
    return (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      helpers.has(node.expression.text)
    );
  }
  function visit(node) {
    if (
      literals &&
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isIdentifier(node))
    )
      literals.add(node.text);
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind) &&
      (isTranslation(node.left) || isTranslation(node.right))
    ) {
      problems.push(
        location(node) +
          ": compare stable identifiers instead of translated text",
      );
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ["DocumentPasteEdit", "DocumentDropEdit"].includes(node.expression.text)
    ) {
      check(node.arguments?.[1], false);
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ["CodeAction", "TreeItem"].includes(node.expression.text)
    )
      check(node.arguments?.[0], false);
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "createWebviewPanel"
      )
        check(node.arguments[1], false);
      if (ts.isIdentifier(expression) && helpers.has(expression.text)) {
        if (
          expression.text === "countText" ||
          expression.text === "pluralKey"
        ) {
          check(node.arguments[1], true);
          check(node.arguments[2], true);
        } else check(node.arguments[0], true);
      }
      if (
        ts.isPropertyAccessExpression(expression) &&
        dialogs.has(expression.name.text)
      ) {
        for (const arg of node.arguments) check(arg, false);
      }
    }
    if (
      ts.isShorthandPropertyAssignment(node) &&
      properties.has(node.name.text)
    )
      check(node.name, deferred.has(file));
    if (ts.isPropertyAssignment(node) && properties.has(node.name.text)) {
      const title = node.name.text === "title";
      // Initial dashboard YAML is user data.
      if (!(
        title &&
        file === "src/editor/drafts/create.ts" &&
        node.initializer.text === "Home"
      ))
        check(node.initializer, deferred.has(file));
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      (properties.has(node.left.name.text) ||
        (node.left.name.text === "text" &&
          node.left.expression.text === "status"))
    ) {
      check(node.right, false);
    }
    node.forEachChild(visit);
  }
  const lease = api.createSourceFile(file, source);
  try {
    visit(lease.sourceFile);
  } finally {
    lease.dispose();
  }
}

try {
  for (const file of globSync("src/**/*.ts").sort())
    scan(file, readFileSync(file, "utf8"));
} finally {
  api.close();
}
if (literals) {
  // Include deferred tables. Server messages and composed keys still require review.
  function collect(value) {
    if (typeof value === "string") {
      literals.add(value);
      // The integration uses named placeholders, VS Code uses positional ones.
      const names = new Map();
      literals.add(
        value.replace(/\{(\w+)\}/g, (_, name) => {
          if (!names.has(name)) names.set(name, names.size);
          return "{" + names.get(name) + "}";
        }),
      );
    } else if (value && typeof value === "object") {
      Object.values(value).forEach(collect);
    }
  }
  for (const path of [
    ...globSync("src/**/*.json"),
    "../custom_components/spook/translations/en.json",
  ])
    if (existsSync(path)) collect(JSON.parse(readFileSync(path, "utf8")));
  console.log(
    JSON.stringify(
      Object.keys(catalog)
        .filter((key) => !literals.has(key) && !extracted.has(key))
        .sort(),
      null,
      2,
    ),
  );
} else if (process.argv.includes("--extract")) {
  console.log(
    JSON.stringify(
      Object.fromEntries([...extracted].sort().map((key) => [key, key])),
      null,
      2,
    ),
  );
} else if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exitCode = 1;
}
