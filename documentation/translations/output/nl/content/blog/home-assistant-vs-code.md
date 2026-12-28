---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook voor Home Assistant komt naar VS Code
description: Bewerk Home Assistant in VS Code, zonder SSH of Samba. Log in, en open al je bestanden, automatiseringen en dashboards. Nieuw in Spook 6.2, met ondersteuning voor GitHub Copilot.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**In VS Code:** vul het adres van je huis in, log in, klaar. Al je bestanden, automatiseringen en dashboards, gewoon in je editor.

**In je automatiseringen:** nieuwe voorwaarden die de geschiedenis kennen, en triggers en voorwaarden die het weer kennen. Stond de achterdeur vandaag open? Gaat het vannacht vriezen? Geen templates nodig.

## Home Assistant in VS Code {#home-assistant-in-vs-code}

Sommige mensen werken gewoon liever in een editor dan in een UI. Ben jij er zo een? Dan is deze voor jou.

**Spook for Home Assistant** is een gratis extensie voor Visual Studio Code. Je bewerkt er de bestanden, automatiseringen, scripts en dashboards van je Home Assistant mee vanuit VS Code, zonder SSH of Samba.

### Het mooiste: gewoon inloggen {#the-best-part-just-sign-in}

Geen SSH. Geen Samba. Geen gedeelde mappen. Vul het adres van je huis in, log in, en je bent binnen.

En je krijgt alles:

- **Al je bestanden.** De hele configuratiemap van je huis, om te openen, te bewerken en te doorzoeken. Alleen de database, back-ups en de plekken waar inloggegevens staan, blijven dicht.
- **Je automatiseringen, scripts en scènes.** Ook die je in de UI hebt gemaakt. Niet scrollen door één lang bestand: je opent ze stuk voor stuk op naam.
- **Je dashboards.** Ook die je in de UI hebt gemaakt, en die nooit in een bestand stonden dat je zomaar kon openen. Met een live voorbeeld dat verandert terwijl je typt, of terwijl je AI eraan werkt. Of sleep gewoon een kaart in het voorbeeld, en zie de YAML onder je neus veranderen.

Het werkt op je computer, in je browser en in Studio Code Server.

::screenshot{name="vscode-sidebar" alt="De Home Assistant-zijbalk in VS Code: een huis met zijn automatiseringen, scripts, dashboards en scènes, en daaronder zijn apparaten en entiteiten."}
Alles wat je in de UI hebt gemaakt, in één lijst.

::

[Installeer Spook in VS Code](/vscode-installation)

### Het kent je huis {#it-knows-your-home}

Typ de naam van een lamp, en Spook vult de rest in. Wijs een sensor aan, en je ziet zijn waarde. Naast een voorwaarde zie je of die nu waar is.

::screenshot{name="vscode-hallway" alt="De automatisering Ganglamp bij beweging in VS Code. Spook toont de huidige meting van 12 lx en een groen vinkje naast de voorwaarde."}
Het is 12 lx in de gang. De regel zegt onder de 20. Dus deze klopt.

::

Maak je een fout? Spook zegt het voordat je opslaat, en meestal heeft hij de oplossing al klaarstaan.

[Meer over bewerken](/vscode-editing) en [live waarden](/vscode-live-values)

### Bewerk je dashboard met een live voorbeeld {#edit-your-dashboard-with-a-live-preview}

Links de YAML, rechts je echte dashboard: je thema, je eigen kaarten, de waarden van je huis.

- **Typ,** en het voorbeeld verandert mee.
- **Laat je AI het doen,** en zie wat die van je dashboard maakt. Niet goed? Ongedaan maken.
- **Versleep** een kaart in het voorbeeld, of pas hem aan in zijn eigen dialoogvenster. De YAML volgt, en je opmerkingen blijven staan waar ze staan.

Er verandert niets in je huis tot je opslaat. Selecteer een lamp in het voorbeeld, en je selecteert alleen de kaart. De lamp zelf blijft zoals hij is.

::screenshot{name="vscode-live" alt="Een dashboard Gang in VS Code: links de YAML, rechts het echte dashboard. De cursor staat op de kaart van de ganglamp, en die kaart heeft een rand in het dashboard. Onderin de hoek zit een klein spookje."}

::

[Meer over dashboards](/vscode-dashboards)

### Waarom ging mijn automatisering niet af? {#why-did-my-automation-not-run}

Open de uitvoering van afgelopen nacht, en zie op welke regel hij stopte. Of vraag wat een automatisering nu zou doen. Spook vertelt het je, stap voor stap, en schakelt niets.

::screenshot{name="vscode-run" alt="Een opgenomen uitvoering van de automatisering Ganglamp bij beweging in VS Code. Naast de YAML: de trigger ging af, de voorwaarde op de lichtsterkte klopte, en de lampactie werd bereikt."}

::

[Meer over debuggen](/vscode-debugging)

### Laat je het liever aan AI over? GitHub Copilot kent Home Assistant nu {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

Daar helpt Spook ook bij. Hij geeft je AI-agent al meer dan 200 tools om zijn werk te doen in je huis. Dat was de grote in Spook 6, en het werkt met ChatGPT, Claude, Copilot en Grok Bot.

Nu krijgt GitHub Copilot in VS Code het allemaal meteen mee. Installeer de extensie, open een automatisering, en vraag:

> Kan hierdoor de ganglamp aan blijven na zonsopkomst?

Copilot weet hoe Home Assistant werkt, ziet waar je mee bezig bent, en kan zijn eigen YAML controleren voordat je die te zien krijgt. Gebruik je de MCP-server van Home Assistant? Dan verbindt Spook Copilot ook met je huis. Geen token om te kopiëren.

::screenshot{name="vscode-assistance" alt="Spook: AI-assistentie… in VS Code, over een automatisering heen. Het toont Home Assistant by Spook, de begeleide workflows, de skill home-assistant, de instructies voor het bewerken, de editortools, Copilot en MCP, en de skill voor andere apps."}
Alles wat Copilot van Spook krijgt, in één lijst.

::

[Meer over Copilot](/vscode-copilot)

## Voorwaarden die de geschiedenis kennen {#conditions-that-know-history}

Een gewone voorwaarde kijkt naar nu. Deze kijken terug. Stond de achterdeur vandaag open? Geen template, geen extra helper.

::screenshot{name="condition-was" alt="De voorwaarde Was in de automatiseringseditor, die controleert of de voordeur of de achterdeur het afgelopen uur open stond."}
Alleen als de voordeur of de achterdeur het afgelopen uur open stond.

::

| Je wilt weten...                                  | Gebruik dit                                                             |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| Stond de achterdeur vandaag open?                 | [Was](/other-features#was)                                              |
| Stond de verwarming vandaag minder dan 2 uur aan? | [Bestede tijd](/other-features#time-spent)                              |
| Hoe vaak ging de voordeur open?                   | [Hoe vaak](/other-features#how-often)                                   |
| Wanneer draaide de vaatwasser voor het laatst?    | [Laatste keer](/other-features#last-time)                               |
| Was het vandaag warmer dan 25 graden?             | [Waardegeschiedenis](/other-features#value-history)                     |
| Heb ik meer stroom verbruikt dan vorige week?     | [Waardegeschiedenis](/other-features#value-history), met Vergeleken met |

[Meer over geschiedenis](/other-features#history)

## Triggers en voorwaarden die het weer kennen {#triggers-and-conditions-that-know-the-weather}

Haal het zonnescherm binnen voordat de wind komt. Stuur een bericht als het vannacht gaat vriezen. Laat de sproeiers uit als het gaat regenen.

Spook kijkt voor je naar de weersverwachting. Het zijn er acht, elk als trigger en als voorwaarde: regen, sneeuw, onweer, temperatuur, wind, uv, een droog stuk, en een voor al het andere.

::screenshot{name="trigger-temperature-expected" alt="De trigger Temperature expected geselecteerd in de automatiseringseditor, die afgaat als de weersverwachting van thuis vannacht een temperatuur onder 0 °C heeft."}
Het gaat vannacht vriezen. Tijd om de planten af te dekken.

::

**Wanneer kan de was naar buiten?** Een nieuwe actie zoekt het eerste stuk dat lang genoeg droog blijft, zonder te veel wind.

::screenshot{name="action-spook-find-weather-window" alt="Het hulpmiddel Acties met Find a weather window 👻 uitgevoerd voor de weersverwachting van thuis, de komende 12 uur, 3 uur droog met wind onder 40 km/h, met het antwoord eronder: het begin en het einde van het stuk."}

::

[Meer over het weer](/other-features#weather-expected)

## Ook nieuw {#also-new}

- **Automatiseringen die nooit kunnen werken.** Sommige stappen laden prima, en gaan daarna elke keer mis. Spook vindt ze nu, in je automatiseringen, scripts en scènes, en zegt wat je moet veranderen.
- **Matter.** Spook vertelde je al wanneer een Zigbee- of Z-Wave-apparaat offline is. Nu doet hij dat ook voor Matter.
- **Je eigen reparaties, met Negeren.** Maak je zelf reparaties met een automatisering? Dan kun je mensen ze nu laten negeren.
- **Meer ruimte.** Op een groot scherm gebruikt het paneel van Spook er meer van.
- **Minder werk voor je systeem.** Spook doet minder bij het opstarten, en leest blueprints die niet veranderd zijn niet nog een keer.
- **In meer talen.** Alles wat nieuw is, is vertaald, in 37 talen.

## Aan de slag {#get-it}

**Heb je Spook 6?** Werk hem bij, en je bent klaar.

**Nieuw met Spook?** [Zo installeer je hem](/installation). Het kost een paar minuten.

**Voor VS Code** installeer je ook de extensie: zoek naar **Spook for Home Assistant** bij de extensies van VS Code. Je logt in als beheerder. [Zo doe je dat](/vscode-installation).

Je hebt Home Assistant 2026.12.1 of nieuwer nodig.

../Frenck
