// Some diagnostic tables are built as their modules load, before activate runs.
import * as vscode from "vscode";

import { initializeTranslations } from "./i18n.ts";

initializeTranslations(vscode.env?.language, vscode.l10n);
