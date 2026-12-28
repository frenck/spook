---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook für Home Assistant kommt in VS Code
description: Bearbeite Home Assistant in VS Code, ohne SSH oder Samba. Melde dich an, und öffne alle deine Dateien, Automationen und Dashboards. Neu in Spook 6.2, mit Unterstützung für GitHub Copilot.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**In VS Code:** Gib die Adresse deines Zuhauses ein, melde dich an, fertig. Alle deine Dateien, Automationen und Dashboards, direkt in deinem Editor.

**In deinen Automationen:** neue Bedingungen, die den Verlauf kennen, und Auslöser und Bedingungen, die das Wetter kennen. War die Hintertür heute offen? Gibt es heute Nacht Frost? Ganz ohne Templates.

## Home Assistant in VS Code {#home-assistant-in-vs-code}

Manche arbeiten lieber in einem Editor als in einer UI. Wenn du dazugehörst: Das hier ist für dich.

**Spook for Home Assistant** ist eine kostenlose Erweiterung für Visual Studio Code. Damit bearbeitest du die Dateien, Automationen, Skripte und Dashboards deines Home Assistant aus VS Code heraus, ohne SSH oder Samba.

### Das Beste: nur anmelden {#the-best-part-just-sign-in}

Kein SSH. Kein Samba. Keine Dateifreigabe. Gib die Adresse deines Zuhauses ein, melde dich an, und du bist drin.

Und du bekommst alles:

- **Alle deine Dateien.** Der ganze Konfigurationsordner deines Zuhauses, zum Öffnen, Bearbeiten und Durchsuchen. Nur die Datenbank, Backups und die Orte, an denen Anmeldedaten liegen, bleiben zu.
- **Deine Automationen, Skripte und Szenen.** Auch die, die du in der UI erstellt hast. Kein Scrollen durch eine lange Datei: Du öffnest jede einzeln über ihren Namen.
- **Deine Dashboards.** Auch die, die du in der UI erstellt hast und die nie in einer Datei lagen, die du einfach öffnen konntest. Mit einer Live-Vorschau, die sich ändert, während du tippst oder während deine KI daran arbeitet. Oder zieh eine Karte in der Vorschau an einen anderen Platz, und sieh zu, wie sich das YAML direkt vor deiner Nase ändert.

Es funktioniert auf deinem Computer, in deinem Browser und in Studio Code Server.

::screenshot{name="vscode-sidebar" alt="Die Seitenleiste von Home Assistant in VS Code: ein Zuhause mit seinen Automationen, Skripten, Dashboards und Szenen, und darunter seine Geräte und Entitäten."}
Alles, was du in der UI erstellt hast, in einer Liste.

::

[Spook in VS Code installieren](/vscode-installation)

### Es kennt dein Zuhause {#it-knows-your-home}

Tipp den Namen einer Lampe, und Spook ergänzt den Rest. Zeig auf einen Sensor, und du siehst seinen Wert. Neben einer Bedingung siehst du, ob sie gerade erfüllt ist.

::screenshot{name="vscode-hallway" alt="Die Automation Flurlicht bei Bewegung in VS Code. Spook zeigt den aktuellen Messwert von 12 lx und ein grünes Häkchen neben der Bedingung."}
Im Flur sind es 12 lx. Die Regel sagt unter 20. Also ist diese hier erfüllt.

::

Du machst einen Fehler? Spook sagt es dir, bevor du speicherst, und meistens hat er die Lösung schon parat.

[Mehr über das Bearbeiten](/vscode-editing) und [Live-Werte](/vscode-live-values)

### Bearbeite dein Dashboard mit einer Live-Vorschau {#edit-your-dashboard-with-a-live-preview}

Links das YAML, rechts dein echtes Dashboard: dein Theme, deine eigenen Karten, die Werte deines Zuhauses.

- **Tippe,** und die Vorschau ändert sich mit.
- **Lass es deine KI machen,** und sieh, was sie aus deinem Dashboard macht. Nicht gut? Rückgängig.
- **Zieh** eine Karte in der Vorschau an ihren neuen Platz, oder ändere sie in ihrem eigenen Dialog. Das YAML zieht mit, und deine Kommentare bleiben, wo sie sind.

In deinem Zuhause ändert sich nichts, bis du speicherst. Wähle eine Lampe in der Vorschau aus, und du wählst nur ihre Karte aus. Die Lampe selbst bleibt, wie sie ist.

::screenshot{name="vscode-live" alt="Ein Dashboard Flur in VS Code: links sein YAML, rechts das echte Dashboard. Der Cursor steht auf der Karte des Flurlichts, und diese Karte hat im Dashboard einen Rahmen. Unten in der Ecke sitzt ein kleiner Geist."}

::

[Mehr über Dashboards](/vscode-dashboards)

### Warum lief meine Automation nicht? {#why-did-my-automation-not-run}

Öffne den Lauf von letzter Nacht, und sieh, in welcher Zeile er aufgehört hat. Oder frag, was eine Automation jetzt tun würde. Spook sagt es dir, Schritt für Schritt, und schaltet nichts.

::screenshot{name="vscode-run" alt="Ein aufgezeichneter Lauf der Automation Flurlicht bei Bewegung in VS Code. Neben dem YAML: Der Auslöser hat ausgelöst, die Bedingung zur Beleuchtungsstärke war erfüllt, und die Licht-Aktion wurde erreicht."}

::

[Mehr über die Fehlersuche](/vscode-debugging)

### Lieber die KI machen lassen? GitHub Copilot kennt jetzt Home Assistant {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

Auch dabei hilft Spook. Er gibt deinem KI-Agenten schon über 200 Werkzeuge für seine Arbeit in deinem Zuhause. Das war die große Neuerung in Spook 6, und es funktioniert mit ChatGPT, Claude, Copilot und Grok Bot.

Jetzt bekommt GitHub Copilot in VS Code das alles von Haus aus. Installiere die Erweiterung, öffne eine Automation, und frag:

> Könnte das Flurlicht dadurch nach Sonnenaufgang an bleiben?

Copilot weiß, wie Home Assistant funktioniert, sieht, woran du arbeitest, und kann sein eigenes YAML prüfen, bevor er es dir zeigt. Du nutzt den MCP-Server von Home Assistant? Dann verbindet Spook Copilot auch mit deinem Zuhause. Kein Token zum Kopieren.

::screenshot{name="vscode-assistance" alt="Spook: KI-Unterstützung… in VS Code, über einer Automation. Es listet Home Assistant by Spook, die geführten Workflows, den Skill home-assistant, die Anweisungen zum Bearbeiten, die Editor-Werkzeuge, Copilot und MCP, und den Skill für andere Apps."}
Alles, was Copilot von Spook bekommt, in einer Liste.

::

[Mehr über Copilot](/vscode-copilot)

## Bedingungen, die den Verlauf kennen {#conditions-that-know-history}

Eine normale Bedingung schaut auf jetzt. Diese hier schauen zurück. War die Hintertür heute offen? Kein Template, kein zusätzlicher Helfer.

::screenshot{name="condition-was" alt="Die Bedingung Was im Automations-Editor ausgewählt, die prüft, ob die Haustür oder die Hintertür in der letzten Stunde offen war."}
Nur wenn die Haustür oder die Hintertür in der letzten Stunde offen war.

::

| Du willst wissen...                              | Nimm das                                                          |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| War die Hintertür heute offen?                   | [War](/other-features#was)                                        |
| Lief die Heizung heute weniger als 2 Stunden?    | [Verbrachte Zeit](/other-features#time-spent)                     |
| Wie oft ging die Haustür auf?                    | [Wie oft](/other-features#how-often)                              |
| Wann lief der Geschirrspüler zuletzt?            | [Letztes Mal](/other-features#last-time)                          |
| War es heute wärmer als 25 Grad?                 | [Werteverlauf](/other-features#value-history)                     |
| Habe ich mehr Strom verbraucht als letzte Woche? | [Werteverlauf](/other-features#value-history), mit Verglichen mit |

[Mehr über den Verlauf](/other-features#history)

## Auslöser und Bedingungen, die das Wetter kennen {#triggers-and-conditions-that-know-the-weather}

Fahr die Markise ein, bevor der Wind kommt. Schick eine Nachricht, wenn es heute Nacht Frost gibt. Lass die Rasensprenger aus, wenn es regnen wird.

Spook schaut für dich auf die Vorhersage. Es gibt acht davon, jede als Auslöser und als Bedingung: Regen, Schnee, Gewitter, Temperatur, Wind, UV, eine trockene Strecke, und eine für alles andere.

::screenshot{name="trigger-temperature-expected" alt="Der Auslöser Temperature expected im Automations-Editor ausgewählt, der auslöst, wenn die Vorhersage für zu Hause heute Nacht eine Temperatur unter 0 °C hat."}
Heute Nacht gibt es Frost. Zeit, die Pflanzen abzudecken.

::

**Wann kann die Wäsche nach draußen?** Eine neue Aktion findet die erste Strecke, die lange genug trocken bleibt, ohne zu viel Wind.

::screenshot{name="action-spook-find-weather-window" alt="Das Werkzeug Aktionen mit Find a weather window 👻, ausgeführt für die Vorhersage für zu Hause, die nächsten 12 Stunden, 3 Stunden trocken mit Wind unter 40 km/h, und darunter seine Antwort: der Beginn und das Ende der Strecke."}

::

[Mehr über das Wetter](/other-features#weather-expected)

## Auch neu {#also-new}

- **Automationen, die nie funktionieren können.** Manche Schritte laden problemlos und schlagen dann jedes Mal fehl. Spook findet sie jetzt, in deinen Automationen, Skripten und Szenen, und sagt, was du ändern musst.
- **Matter.** Spook hat dir schon gesagt, wenn ein Zigbee- oder Z-Wave-Gerät offline ist. Jetzt macht er das auch für Matter.
- **Deine eigenen Reparaturen, mit Ignorieren.** Du erstellst eigene Reparaturen mit einer Automation? Jetzt kannst du andere sie ignorieren lassen.
- **Mehr Platz.** Auf einem großen Bildschirm nutzt das Panel von Spook mehr davon.
- **Weniger Arbeit für dein System.** Spook macht beim Start weniger, und liest Blueprints, die sich nicht geändert haben, nicht noch einmal.
- **In mehr Sprachen.** Alles Neue ist übersetzt, in 37 Sprachen.

## Hol es dir {#get-it}

**Du hast Spook 6?** Aktualisiere ihn, und du bist fertig.

**Neu bei Spook?** [So installierst du ihn](/installation). Es dauert ein paar Minuten.

**Für VS Code** installierst du auch die Erweiterung: Such in den Erweiterungen von VS Code nach **Spook for Home Assistant**. Du meldest dich als Administrator an. [So geht es](/vscode-installation).

Du brauchst Home Assistant 2026.12.1 oder neuer.

../Frenck
