---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook kommt in die UI & AI
description: Spook 6 ist da, der kostenlose Werkzeugkasten für Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: "Die Seitenleiste von Home Assistant, in der Spook ausgewählt ist. Daneben ein großer Geist in Cyan, Arme hoch, der lacht: „Buh! Ich wohne jetzt hier.“ Darunter: Spook 6 ist da. Jetzt in deiner UI & AI."
---

**In der UI:** Sieh, was bei dir zu Hause los ist, bring in Ordnung, was nicht stimmt, und hol dir neue Karten auf dein Dashboard.

**In deiner KI:** Frag ChatGPT, Claude, Copilot oder Grok Bot. Warum ging das Licht an? Was ist kaputt? Kannst du das reparieren? Mit Spook geht das.

## Spook in deiner UI {#spook-in-your-ui}

### Ist bei mir zu Hause alles okay? {#is-my-home-okay}

Wähle **Spook** in der Seitenleiste aus, und du siehst eine Zahl. 100 heißt: Jede Prüfung, die zählt, ist in Ordnung.

::screenshot{name="panel-hero-ring" alt="Der obere Teil des Panels von Spook: der Geist in einem Ring, der fast voll ist, und der Satz Ich bin zu 87 Prozent zufrieden mit deinem Zuhause."}
87 ist ziemlich gut. Ein paar Dinge sind noch zu beheben.

::

Spook kann über 120 Dinge prüfen. Ob deine Automationen etwas verwenden, das es nicht mehr gibt. Ob du ein Backup hast. Ob eine Batterie fast leer ist. Je mehr nicht stimmt, desto kleiner wird die Zahl, und desto trauriger der Geist.

Unter der Zahl steht, was du zuerst beheben solltest, mit einer Schaltfläche, die dich direkt hinbringt.

::screenshot{name="panel-happiness-cheer" alt="Was mich am meisten aufmuntern würde: noch keine automatischen Backups, plus 12 für meine Zahl, mit einer Schaltfläche, die die Backups öffnet."}
Noch kein Backup? Das zählt hier am meisten: Kümmere dich darum, und du bekommst 12 Punkte zurück.

::

[Mehr über die Zahl](/happiness)

### Zu viel? Klappe zu, Spook {#too-much-tell-spook-to-shut-up}

Das haben sich viele von euch gewünscht. Jetzt bestimmst du, was Spook sich ansieht und was nicht.

**Eine Prüfung ist dir egal?** Schalte sie aus. Einzeln, oder gleich eine ganze Gruppe.

::screenshot{name="panel-guide-checks" alt="Die Prüfungen im Panel von Spook, nach Gruppen, etwa Alerts und Automationen. Jede Prüfung hat einen Schalter, und jede Gruppe eine Schaltfläche, um alles darin auszuschalten."}

::

**Du willst eine Ausnahme machen?** Zum Beispiel für diese eine Automation für die Weihnachtsbeleuchtung. Sag Spook, dass es sie auslassen soll, und sie hat ihre Ruhe. Das geht auch mit einem Gerät, einem Dashboard oder einem ganzen Raum.

::screenshot{name="panel-guide-skips" alt="Was ich auslasse, in den Einstellungen im Panel von Spook: Das Büro, die Morgenroutine und das Kamera-Dashboard stehen auf der Liste. Jeder Eintrag hat eine Schaltfläche, um ihn wieder herunterzunehmen."}

::

[Mehr über Prüfungen](/panel#checks) und [was Spook auslässt](/panel#what-i-skip)

### X-ray: Schau durch die Wände deines Zuhauses {#x-ray-look-right-through-your-home}

Sieh, was in jedem Raum los ist. Was offline ist, welche Batterie fast leer ist, was Strom verbraucht und wie alles verbunden ist.

::screenshot{name="panel-xray" alt="X-ray: ein Haus mit drei Etagen, ein Kästchen für jedes Gerät in jedem Raum, und der Garten unter dem Haus. Daneben die Zahlen des Zuhauses und was einen Blick wert ist."}
Jedes Kästchen ist ein Gerät. Durchgestrichen heißt offline, halb voll heißt schwache Batterie.

::

**Etwas funktioniert nicht?** Sieh, was es ist und in welchem Raum.

::screenshot{name="panel-xray-problems" alt="X-ray im Blickwinkel Probleme. Das Schlafzimmer zeigt zwei Geräte, die nicht erreichbar sind, der Klimasensor im Badezimmer hat noch 11 Prozent Batterie, und der Flur zeigt das Haustürschloss bei 8 Prozent."}

::

**Wohin geht der ganze Strom?** Sieh, welcher Raum gerade am meisten verbraucht.

::screenshot{name="panel-xray-energy-now" alt="X-ray im Blickwinkel Energie: wie viel Strom jeder Raum gerade verbraucht, und neben dem Haus die Summe, 3.38 Kilowatt, und was am meisten verbraucht."}

::

**Ein Gerät ist ständig weg?** Sieh, wie es verbunden ist und wo das Signal schwach ist.

::screenshot{name="panel-xray-connections" alt="X-ray im Blickwinkel Verbindungen: das ganze Haus mit einem Symbol für jedes Gerät, und farbigen Linien dazwischen für Zigbee, Z-Wave, WLAN und Kabel."}
Orange ist Zigbee, Blau ist Z-Wave, Grün ist Kabel.

::

**Du tauschst eine Lampe aus?** Sieh, welche Automationen, Skripte und Dashboards sie verwenden, bevor du sie wegwirfst.

[Mehr über X-ray](/xray)

### Neue Karten für dein Dashboard {#new-cards-for-your-dashboard}

Die Karten sind bei Spook dabei. Du musst sonst nichts installieren: Füge deinem Dashboard eine Karte hinzu, und sie stehen in der Liste.

#### Mehr Tasten auf deinen Kacheln {#more-buttons-on-your-tiles}

Eine Kachel ist die kleine Karte für ein einzelnes Gerät. Spook gibt ihr mehr Tasten und Regler, damit du nichts öffnen musst.

**Dimm einen ganzen Raum.** Ein Regler für alle Lichter, die an sind. Was aus ist, bleibt aus.

::screenshot{name="area-dimmer-feature" alt="Eine Bereichskarte des Wohnzimmers und die Kachel einer Lampe, jede mit einem Helligkeitsregler darunter."}
[Bereichs-Dimmer](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Füge eigene Tasten hinzu.** Hier ein Türschloss, mit den Lichtern gleich daneben.

::::screenshot{name="action-buttons-feature" alt="Die Kachel eines Schlosses mit drei Tasten darunter: die Stehlampe, der Lichtstreifen und der Filmabend."}
[Aktionstasten](/action-buttons)

::::

:::

:::div

**Tipp etwas ein und schick es** an eine To-do-Liste, ein Handy oder einen Sprachassistenten.

::::screenshot{name="text-send-feature" alt="Die Kachel einer Einkaufsliste mit einem Textfeld und einer Taste zum Senden darunter. Im Feld steht Milch."}
[Text senden](/text-send)

::::

:::

:::div

**Gib einem Timer eine Minute mehr.** Der Tee ist noch nicht fertig.

::::screenshot{name="timer-adjust-feature" alt="Die Kacheln von zwei Küchentimern. Tee läuft, mit Tasten, um Minuten abzuziehen oder dazuzugeben. Nudeln ist pausiert, und die Tasten sind grau."}
[Timer anpassen](/timer-adjust)

::::

:::

:::div

**Halte eine Automation für eine Stunde an.** Sie geht von selbst wieder an.

::::screenshot{name="automation-actions-feature" alt="Zwei Automations-Kacheln: eine, die an ist, mit Tasten, um sie auszuführen oder eine Weile schlummern zu lassen, und eine schlummernde, die sagt, wann sie zurückkommt."}
[Automations-Aktionen](/automation-actions)

::::

:::

:::div

**Stell deinen Wecker** direkt auf dem Dashboard.

::::screenshot{name="time-set-feature" alt="Drei Kacheln für einen Wecker, eine Zeit zum Aufwachen und eine Abfahrt, jede mit der Uhrzeit in einem Feld darunter und einer Taste zum Speichern."}
[Uhrzeit einstellen](/time-set)

::::

:::

:::div

**Sieh, wie viele Lichter an sind.** Wähle das Badge aus, und du siehst, welche.

::::screenshot{name="count-badge" alt="Das Anzahl-Badge für die Lichter, die an sind, und darunter die geöffnete Liste der drei Lichter."}
[Anzahl-Badge](/count-badge)

::::

:::

::

#### Karten, die nur da sind, wenn du sie brauchst {#cards-that-only-show-up-when-you-need-them}

Eine Batterie ist fast leer, oder ein Gerät ist seit einem Tag weg: Dann taucht die Karte auf. Alles gut? Dann siehst du sie nicht, und dein Dashboard bleibt aufgeräumt.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="Das Badge für Batterien, und darunter die Karte. Sie listet die Batterien auf, die schwach werden."}
[Batterien](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="Das Badge für nicht verfügbare Geräte, und darunter die Karte, mit einem Fenstersensor im Schlafzimmer, der seit zwei Tagen weg ist."}
[Nicht verfügbare Geräte](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="Das Badge für fehlgeschlagene Integrationen, und darunter die Karte. Sie listet eine Integration auf, deren Einrichtung fehlgeschlagen ist, sagt, warum, und hat eine Taste Neu laden."}
[Fehlgeschlagene Integrationen](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="Das Badge für angehaltene Automationen, und darunter die Karte. Sie listet eine schlummernde Automation auf, sagt, wann sie zurück ist, und hat eine Taste Wecken."}
[Angehaltene Automationen](/held-automations-card)

:::

::

Du willst lieber nichts selbst bauen? Füge **das Spook-Dashboard** hinzu. Da ist das alles auf einer Seite.

::screenshot{name="spook-dashboard" alt="Das Spook-Dashboard: oben Badges, der glückliche Geist bei 87 Prozent, dann Reparaturen, eine fehlgeschlagene Integration, ein nicht verfügbares Gerät, schwache Batterien und eine schlummernde Automation, jede in einer eigenen Karte."}
[Das Spook-Dashboard](/spook-dashboard)

::

#### Eine Wand voller Kameras {#a-wall-of-cameras}

Alle deine Kameras auf einer Seite. Sieht eine Kamera, dass sich etwas bewegt, rückt sie nach oben, groß und live.

::screenshot{name="camera-wall" alt="Die Kamerawand: ein roter Abschnitt Aktivität jetzt mit der Haustür, groß und live, an der jemand ein Paket bringt, dann das Wohnzimmer, der Flur, die Einfahrt und der Garten als Standbilder."}
Da steht jemand mit einem Paket vor der Tür. [Kamerawand](/camera-wall)

::

[Alle Karten und Badges](/dashboards)

### Hilfe, während du Code schreibst {#help-while-you-write-code}

Für Spook brauchst du keinen Code. Aber wenn du YAML und Templates magst, ist das hier für dich.

Spook liest mit, während du tippst. Sieht es einen Fehler, sagt es Bescheid, oft mit einer Schaltfläche, die ihn gleich behebt.

::screenshot{name="editor-template-check" alt="Das Template-Werkzeug mit is_state auf dem Flurlicht und dem Zustand On. Der Hover sagt, dass light.hallway_light nie On ist, fragt, ob du on gemeint hast, und hat eine Schaltfläche Durch on ersetzen."}
Ein Licht ist `on`, nie `On`. Mit `On` ist dieses Template nie wahr, und schuld ist dann die Lampe.

::

Spook schreibt auch den Namen eines Geräts hinter seine ID, damit du weißt, was du vor dir hast. Und im YAML einer Automation zeigt es bei jeder Bedingung, ob sie gerade wahr ist.

::screenshot{name="editor-automation" alt="Eine Automation in YAML. Der Name Temperatur Wohnzimmer steht hinter der ID des Thermometers. Die erste Bedingung hat ein grünes Häkchen am Rand, die zweite ein oranges Kreuz."}
Die erste Bedingung ist gerade wahr, die zweite nicht. Diese Automation würde jetzt also nicht laufen.

::

[Mehr über den Code-Editor](/code-editor)

### Über 40 Themes {#over-40-themes}

Ein Theme ändert die Farben von Home Assistant, und manchmal auch den Hintergrund. Du wählst es in deinem Profil. Manche sind ruhig, manche besser lesbar, und manche sind einfach albern.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="Ein Dashboard in Home Assistant im Christmas-Theme, mit dem Schlitten des Weihnachtsmanns vor dem Mond, einem Schneemann und einem Baum hinter den Karten."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="Ein Dashboard in Home Assistant im Synthwave-Theme, mit einem Sonnenuntergang in Neon und Palmen hinter den Karten."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="Ein Dashboard in Home Assistant im Cyberpunk-Theme, mit einer Neon-Skyline hinter den Karten."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="Ein Dashboard in Home Assistant im Halloween-Theme, mit einem Geist, Kürbissen und Vollmond hinter den Karten."}
Halloween. Was sonst.

:::

::

[Alle Themes ansehen](/themes)

### Über 4.000 neue Symbole, und jedes andere, das dir gefällt {#over-4-000-new-icons-and-any-other-you-like}

Home Assistant bringt viele Symbole mit, aber nicht für alles. Spook ergänzt, was fehlt, etwa eine Wärmepumpe, die aus ist, eine halb offene Jalousie oder ein Igelhaus.

::screenshot{name="icons-tab" alt="Die Seite Symbole im Panel von Spook: eine Suche nach house, eine Schaltfläche pro Set mit seiner Anzahl, und ein Raster mit den Häusern aus jedem Set."}
Ja, wirklich. Ein Igelhaus.

::

**Deins ist nicht dabei?** Durchsuche über 450.000 kostenlose Symbole von Iconify, direkt in Home Assistant. Such dir eins aus, und du kannst es verwenden.

::screenshot{name="icons-iconify-dashboard" alt="Ein Dashboard mit zwei Kacheln für Heizungen, jede mit einem eigenen Symbol von Iconify."}
Zwei Heizungen, mit Symbolen von Iconify.

::

**Du hast ein eigenes?** Lade es hoch. Auch dein eigenes Logo geht.

[Stöbere in den Symbolen](/icons)

## Spook in deiner KI {#spook-in-your-ai}

Benutzt du ChatGPT, Claude, Copilot oder Grok Bot? Dann verbinde deine KI mit Home Assistant, und frag sie nach deinem eigenen Zuhause:

> Warum ging gestern Nacht das Licht im Flur an?

> Welche Batterien sind fast leer?

> Ich will diesen Sensor umbenennen. Was geht dann kaputt?

> Bau mir eine Automation für den Lüfter im Bad. Prüf sie, bevor du sie speicherst.

Ohne Spook weiß deine KI wenig darüber, wie dein Zuhause aufgebaut ist. Mit Spook kann sie nachsehen. Es gibt jetzt **215** Dinge, die sie für dich nachsehen oder erledigen kann. In Spook 5 waren es 9.

**Was kann sie für dich tun?**

- **Erklären.** Warum ein Licht anging, oder warum eine Automation nicht lief.
- **Finden.** Wo eine Lampe verwendet wird, was kaputt ist oder was am meisten Strom verbraucht.
- **Bauen.** Eine Automation, ein Skript oder ein ganzes Dashboard.
- **Erst ausprobieren.** Sehen, was eine Automation tun würde, ohne dass wirklich etwas passiert.
- **Aufräumen.** Deinen Geräten einen Raum, ein Label oder einen besseren Namen geben.
- **Ideen holen.** Frag, was dein Zuhause noch kann. Spook hat über tausend Ideen und sucht die aus, die zu deinen Geräten passen.

### Du bist der Boss {#you-are-the-boss}

Du bestimmst, was deine KI mit Spook machen darf. Jedes dieser 215 Dinge hat einen eigenen Schalter.

::screenshot{name="panel-agents-group" alt="Die Gruppe Energie auf der Seite KI-Agenten im Panel von Spook, aufgeklappt, mit einer Zeile für alles, was KI-Agenten tun können. Jede hat einen Schalter und ein Badge: Schaut nur, Kann Dinge ändern oder Kann Dinge überschreiben oder entfernen."}
Das Badge sagt, wie weit deine KI gehen kann: nur schauen, Dinge ändern oder Dinge entfernen.

::

Deine KI soll schauen, aber nie etwas ändern? Schalte in Spook **KI-Agenten nur schauen lassen, nie ändern** ein, und **Schreibgeschützt** für die eigenen Werkzeuge von Home Assistant. [So geht das](/connect-your-ai-app#choose-what-it-may-do).

Nur Administratoren können das benutzen, und Sprachassistenten bekommen es nicht. Also nein, die Kinder können deine Automationen nicht löschen, indem sie den Lautsprecher anschreien.

Du willst keine KI in deinem Zuhause? Auch gut. Alles andere in diesem Beitrag funktioniert ohne.

Du willst eine? Dann gibt es Schritt-für-Schritt-Anleitungen für 16 KI-Apps. [Verbinde deine](/connect-your-ai-app)

## Und 157 neue Aktionen {#and-157-new-actions}

Eine Aktion ist etwas, das eine Automation für dich tut, etwa ein Licht einschalten. Spook 5 brachte 133 davon in Home Assistant mit. Spook 6 bringt **290** mit. Ein paar von den neuen:

| Du willst ...                                                               | Nimm das                                                               |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Mit einem Licht aufwachen, das langsam heller wird                          | [`light.fade`](/light#fade)                                            |
| Den Ventilator 20 Minuten laufen lassen, dann wieder aus                    | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Laut „Essen ist fertig“ sagen, dann zurück zur Lautstärke der Musik         | [`media_player.announce`](/media-player#announce)                      |
| Eine Frage aufs Handy schicken, mit Tasten zum Antworten                    | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Dir merken, wie die Lichter jetzt sind, und sie später wieder so einstellen | [`scene.snapshot`](/scene#snapshot)                                    |
| Ein Skript in einer halben Stunde ausführen                                 | [`script.run_in`](/script#run-in)                                      |
| 30 Sekunden vorspulen                                                       | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Alle Updates auf einmal installieren, außer Home Assistant selbst           | [`update.install_all`](/update#install-all-updates)                    |
| Dein eigenes Handy wieder hereinlassen, nach zu vielen falschen Passwörtern | [`http.unban_ip`](/http#unban-ip-address)                              |

Du findest sie im Automations-Editor, zwischen all den anderen. Die mit einem 👻 hinter dem Namen sind von Spook.

::screenshot{name="action-light-fade" alt="Das Werkzeug Aktionen mit Dimmen 👻 ausgewählt und mit einem Beispiel ausgefüllt."}
Die hier macht die Schlafzimmerlampe heller, langsam, eine halbe Stunde lang. Code brauchst du dafür nicht.

::

[Alle 290 Aktionen](/actions)

## Auch neu {#also-new}

- **Hilfe bei neuen Geräten.** Sieht Spook in deinem Netzwerk ein Gerät, das es kennt und das du noch nicht eingerichtet hast, sagt es dir, welche Integration du dafür brauchst. [Geräte entdecken](/discovery)
- **Vier neue Helfer.** [Dinge zählen](/count). Daran denken, [den Filter zu wechseln](/recurring-task). Gästen das Türschloss zeigen, [ohne dass sie es öffnen können](/read-only-copy). Aus [einem Attribut einen Sensor](/attribute-as-sensor) machen.
- **Eine neue Website.** Du siehst sie gerade vor dir. Sie hat über 200 Seiten, in neun Sprachen, und sogar die Screenshots sind in deiner Sprache. Fang mit [der Tour](/tour) an.

## Hol es dir {#get-it}

**Neu bei Spook?** [So installierst du es](/installation). Das dauert ein paar Minuten.

**Du hast Spook 5?** Deine Automationen funktionieren weiter. Zwei Dinge solltest du wissen:

1. Du brauchst Home Assistant 2026.12.1 oder neuer.
2. Hast du Spook schon mit einer KI-App benutzt? Dann musst du vielleicht **Spook** einmal in den Einstellungen auswählen. [So geht das](/updating#ai-agents-select-spook).

Du siehst die neuen Karten nicht? Lade die Seite neu, oder starte die App auf deinem Handy neu.

Öffne dann Spook und schau auf deine Zahl. Ich bin neugierig: Welche hast du?

../Frenck
