---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook komt naar de UI & AI
description: Spook 6 is er, de gratis gereedschapskist voor Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: 'De zijbalk van Home Assistant, met Spook geselecteerd. Ernaast een groot cyaan spook dat lacht, met zijn armen omhoog: "Boe! Ik woon hier nu." Daaronder: Spook 6 is er. Nu in je UI & AI.'
---

**In de UI:** zie wat er speelt in je huis, los op wat mis is, en zet nieuwe kaarten op je dashboard.

**In je AI:** vraag het aan ChatGPT, Claude, Copilot of Grok Bot. Waarom ging die lamp aan? Wat is er stuk? Kun je het oplossen? Met Spook wel.

## Spook in je UI {#spook-in-your-ui}

### Is alles goed met mijn huis? {#is-my-home-okay}

Selecteer **Spook** in de zijbalk, en je ziet één getal. 100 betekent dat elke controle die meetelt in orde is.

::screenshot{name="panel-hero-ring" alt="De bovenkant van het paneel van Spook: het spook in een ring die bijna vol is, en de tekst Ik ben 87 procent blij met je huis."}
87 is best goed. Nog een paar dingen om op te lossen.

::

Spook kan meer dan 120 dingen controleren. Of je automatiseringen iets gebruiken dat weg is. Of je een back-up hebt. Of er een batterij bijna leeg is. Hoe meer er mis is, hoe lager het getal, en hoe sipper het spook.

Onder het getal zegt hij wat je het eerst moet oplossen, met een knop die je er direct heen brengt.

::screenshot{name="panel-happiness-cheer" alt="Wat mij het meest zou opvrolijken: nog geen automatische back-ups, plus 12 voor mijn getal, met een knop die de back-ups opent."}
Nog geen back-up? Die telt hier het zwaarst: los het op, en je krijgt er 12 punten bij.

::

[Meer over het getal](/happiness)

### Te veel? Zeg tegen Spook dat hij z'n klep houdt {#too-much-tell-spook-to-shut-up}

Hier vroegen veel mensen om. Nu bepaal jij waar Spook naar kijkt, en wat hij met rust laat.

**Boeit een controle je niet?** Zet hem uit. Eén voor één, of een hele groep tegelijk.

::screenshot{name="panel-guide-checks" alt="De controles in het paneel van Spook, per groep, zoals Alerts en Automatiseringen. Elke controle heeft een schakelaar, en elke groep een knop om alles erin uit te zetten."}

::

**Wil je een uitzondering maken?** Voor die ene automatisering van de kerstverlichting, bijvoorbeeld. Zeg tegen Spook dat hij die moet overslaan, en hij laat hem met rust. Dat kan ook met een apparaat, een dashboard of een hele ruimte.

::screenshot{name="panel-guide-skips" alt="Wat ik oversla, in de instellingen van het paneel van Spook: de werkkamer, de ochtendroutine en het dashboard met camera's staan op de lijst. Elk heeft een knop om het er weer af te halen."}

::

[Meer over controles](/panel#checks) en [wat Spook overslaat](/panel#what-i-skip)

### X-ray: kijk dwars door je huis heen {#x-ray-look-right-through-your-home}

Zie wat er in elke ruimte speelt. Wat offline is, welke batterij bijna leeg is, wat stroom verbruikt, en hoe alles met elkaar verbonden is.

::screenshot{name="panel-xray" alt="X-ray: een huis met drie verdiepingen, een vakje voor elk apparaat in elke ruimte, en de tuin onder het huis. Ernaast de aantallen van het huis en wat het bekijken waard is."}
Elk vakje is een apparaat. Een kruis erdoor is offline, half vol is een bijna lege batterij.

::

**Doet iets het niet?** Zie wat het is, en in welke ruimte.

::screenshot{name="panel-xray-problems" alt="X-ray door de lens Problemen. De Slaapkamer toont twee apparaten die niet bereikbaar zijn, de klimaatsensor van de Badkamer heeft zijn batterij op 11 procent, en de Gang toont het slot van de voordeur op 8 procent."}

::

**Waar blijft al die stroom?** Zie welke ruimte op dit moment het meest verbruikt.

::screenshot{name="panel-xray-energy-now" alt="X-ray door de lens Energie: hoeveel stroom elke ruimte nu verbruikt, en naast het huis het totaal, 3.38 kilowatt, en wat het meest verbruikt."}

::

**Valt een apparaat steeds weg?** Zie hoe het verbonden is, en waar het signaal zwak is.

::screenshot{name="panel-xray-connections" alt="X-ray door de lens Verbindingen: het hele huis met een icoon voor elk apparaat, en gekleurde lijnen ertussen voor Zigbee, Z-Wave, wifi en kabel."}
Oranje is Zigbee, blauw is Z-Wave, groen is kabel.

::

**Ga je een lamp vervangen?** Zie welke automatiseringen, scripts en dashboards hem gebruiken, voordat je hem weggooit.

[Meer over X-ray](/xray)

### Nieuwe kaarten voor je dashboard {#new-cards-for-your-dashboard}

De kaarten zitten bij Spook. Je hoeft verder niets te installeren: voeg een kaart toe aan je dashboard, en ze staan in de lijst.

#### Meer knoppen op je tegels {#more-buttons-on-your-tiles}

Een tegel is de kleine kaart voor één apparaat. Spook zet er extra bediening op, zodat je niets hoeft te openen.

**Dim een hele ruimte.** Eén schuifregelaar voor alle lampen die aan zijn. Wat uit is, blijft uit.

::screenshot{name="area-dimmer-feature" alt="Een ruimtekaart van de woonkamer en de tegel van een lamp, elk met een schuifregelaar voor de helderheid eronder."}
[Ruimtedimmer](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Voeg je eigen knoppen toe.** Hier een deurslot, met de lampen ernaast.

::::screenshot{name="action-buttons-feature" alt="De tegel van een slot met drie knoppen eronder: de staande lamp, de ledstrip en filmavond."}
[Actieknoppen](/action-buttons)

::::

:::

:::div

**Typ iets en stuur het** naar een takenlijst, een telefoon of een spraakassistent.

::::screenshot{name="text-send-feature" alt="De tegel van een boodschappenlijst met een tekstvak en een verzendknop eronder. In het vak staat Melk."}
[Tekst versturen](/text-send)

::::

:::

:::div

**Geef een timer een minuut extra.** De thee is nog niet klaar.

::::screenshot{name="timer-adjust-feature" alt="De tegels van twee keukentimers. Thee loopt, met knoppen om er minuten af te halen of bij te doen. Pasta staat op pauze, en de knoppen zijn grijs."}
[Timer bijstellen](/timer-adjust)

::::

:::

:::div

**Zet een automatisering een uur op pauze.** Daarna gaat hij vanzelf weer aan.

::::screenshot{name="automation-actions-feature" alt="Twee tegels van automatiseringen: een die aan staat, met knoppen om hem uit te voeren en om hem een tijdje te snoozen, en een gesnoozede die zegt wanneer hij terugkomt."}
[Automatiseringsacties](/automation-actions)

::::

:::

:::div

**Zet je wekker** gewoon op het dashboard.

::::screenshot{name="time-set-feature" alt="Drie tegels, voor een wekker, een tijd om op te staan en een vertrek, elk met de tijd in een veld eronder en een knop om die op te slaan."}
[Tijd instellen](/time-set)

::::

:::

:::div

**Zie hoeveel lampen er aan zijn.** Selecteer de badge om te zien welke.

::::screenshot{name="count-badge" alt="De tellingbadge voor de lampen die aan zijn, met daaronder de geopende lijst met de drie lampen."}
[Tellingbadge](/count-badge)

::::

:::

::

#### Kaarten die er alleen zijn als je ze nodig hebt {#cards-that-only-show-up-when-you-need-them}

Is een batterij bijna leeg, of is een apparaat al een dag weg? Dan verschijnt de kaart. Alles in orde? Dan zie je hem niet, en blijft je dashboard opgeruimd.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="De batterijbadge, en daaronder de kaart, met de batterijen die bijna leeg zijn."}
[Batterijen](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="De badge met onbeschikbare apparaten, en daaronder de kaart, met een raamsensor in de slaapkamer die al twee dagen weg is."}
[Onbeschikbare apparaten](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="De badge met mislukte integraties, en daaronder de kaart, met een integratie die niet kon worden ingesteld, waarom, en een knop Herladen."}
[Mislukte integraties](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="De badge met automatiseringen in de wacht, en daaronder de kaart, met een gesnoozede automatisering, wanneer die terug is, en een knop Wekken."}
[Automatiseringen in de wacht](/held-automations-card)

:::

::

Liever niets zelf bouwen? Voeg **het Spook-dashboard** toe. Daar staan deze allemaal op één pagina.

::screenshot{name="spook-dashboard" alt="Het Spook-dashboard: bovenaan badges, het blije spook op 87 procent, en dan reparaties, een mislukte integratie, een onbeschikbaar apparaat, bijna lege batterijen en een gesnoozede automatisering, elk op een eigen kaart."}
[Het Spook-dashboard](/spook-dashboard)

::

#### Een wand vol camera's {#a-wall-of-cameras}

Al je camera's op één pagina. Ziet een camera iets bewegen, dan gaat die naar boven, groot en live.

::screenshot{name="camera-wall" alt="De camerawand: een rode sectie Nu activiteit met de voordeur groot en live, waar iemand een pakje brengt, dan de woonkamer, de gang, de oprit en de tuin als stilstaande beelden."}
Er staat iemand met een pakje voor de deur. [Camerawand](/camera-wall)

::

[Alle kaarten en badges](/dashboards)

### Hulp terwijl je code schrijft {#help-while-you-write-code}

Voor Spook heb je geen code nodig. Maar hou je van YAML en templates, dan is deze voor jou.

Spook leest mee terwijl je typt. Ziet hij een fout, dan zegt hij het, vaak met een knop erbij die het oplost.

::screenshot{name="editor-template-check" alt="De template-tool met is_state op de ganglamp en de status On. De hover zegt dat light.hallway_light nooit On is, vraagt of je on bedoelde, en heeft een knop Vervangen door on."}
Een lamp is `on`, nooit `On`. Met `On` is deze template nooit waar, en krijgt de lamp de schuld.

::

Hij zet ook de naam van een apparaat achter de ID, zodat je weet waar je naar kijkt. En in de YAML van een automatisering laat hij bij elke voorwaarde zien of die nu klopt.

::screenshot{name="editor-automation" alt="Een automatisering in YAML. De naam Temperatuur woonkamer staat achter de ID van de thermometer. De eerste voorwaarde heeft een groen vinkje in de marge, de tweede een oranje kruis."}
De eerste voorwaarde klopt nu, de tweede niet. Deze automatisering zou nu dus niets doen.

::

[Meer over de code-editor](/code-editor)

### Meer dan 40 thema's {#over-40-themes}

Een thema verandert de kleuren van Home Assistant, en soms ook de achtergrond. Je kiest er een in je profiel. Sommige zijn rustig, sommige lezen makkelijker, en sommige slaan gewoon nergens op.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="Een dashboard in Home Assistant, in het Christmas-thema, met de slee van de Kerstman voor de maan, een sneeuwpop en een boom achter de kaarten."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="Een dashboard in Home Assistant, in het Synthwave-thema, met een zonsondergang in neon en palmbomen achter de kaarten."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="Een dashboard in Home Assistant, in het Cyberpunk-thema, met een neonskyline achter de kaarten."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="Een dashboard in Home Assistant, in het Halloween-thema, met een spook, pompoenen en een volle maan achter de kaarten."}
Halloween. Uiteraard.

:::

::

[Bekijk alle thema's](/themes)

### Meer dan 4.000 nieuwe iconen, en elk ander dat je wilt {#over-4-000-new-icons-and-any-other-you-like}

Home Assistant heeft veel iconen, maar niet voor alles. Spook vult aan wat ontbreekt, zoals een warmtepomp die uit staat, jaloezieën die half open zijn, of een egelhuis.

::screenshot{name="icons-tab" alt="De pagina Iconen van het paneel van Spook: house als zoekwoord, een knop per set met het aantal, en een raster met de huizen uit elke set."}
Ja, echt. Een egelhuis.

::

**Staat de jouwe er niet bij?** Doorzoek meer dan 450.000 gratis iconen van Iconify, gewoon in Home Assistant. Kies er een, en je kunt hem gebruiken.

::screenshot{name="icons-iconify-dashboard" alt="Een dashboard met twee tegels voor kachels, elk met een eigen icoon van Iconify."}
Twee kachels, met iconen van Iconify.

::

**Heb je er zelf een?** Upload hem. Je eigen logo kan ook.

[Blader door de iconen](/icons)

## Spook in je AI {#spook-in-your-ai}

Gebruik je ChatGPT, Claude, Copilot of Grok Bot? Die kun je met Home Assistant verbinden, en dan vraag je hem van alles over je eigen huis:

> Waarom ging de ganglamp vannacht aan?

> Welke batterijen zijn bijna leeg?

> Ik wil deze sensor een andere naam geven. Wat gaat er dan stuk?

> Maak een automatisering voor de ventilator in de badkamer. Controleer hem voordat je hem opslaat.

Zonder Spook weet je AI weinig over hoe je huis in elkaar zit. Met Spook kan hij het opzoeken. Er zijn nu **215** dingen die hij voor je kan opzoeken of doen. In Spook 5 waren dat er 9.

**Wat kan hij voor je doen?**

- **Uitleggen.** Waarom een lamp aanging, of waarom een automatisering niets deed.
- **Zoeken.** Waar een lamp wordt gebruikt, wat er stuk is, of wat de meeste stroom verbruikt.
- **Bouwen.** Een automatisering, een script of een heel dashboard.
- **Eerst proberen.** Zien wat een automatisering zou doen, zonder het echt te doen.
- **Opruimen.** Je apparaten een ruimte, een label of een betere naam geven.
- **Ideeën geven.** Vraag wat je huis nog meer kan. Spook heeft meer dan duizend ideeën, en kiest wat past bij de apparaten die je hebt.

### Jij bent de baas {#you-are-the-boss}

Jij kiest wat je AI met Spook mag. Elk van die 215 dingen heeft een eigen schakelaar.

::screenshot{name="panel-agents-group" alt="De groep Energie op de pagina AI-agents in het paneel van Spook, opengeklapt, met een rij per ding dat AI-agents kunnen doen. Elk heeft een schakelaar, en een badge: Kijkt alleen, Kan dingen wijzigen, of Kan dingen overschrijven of verwijderen."}
De badge zegt hoe ver het kan gaan: alleen kijken, dingen wijzigen, of dingen verwijderen.

::

Mag je AI wel kijken, maar nooit iets wijzigen? Zet **AI-agents alleen laten kijken, nooit wijzigen** aan in Spook, en **Alleen-lezen** voor de eigen tools van Home Assistant. [Zo doe je dat](/connect-your-ai-app#choose-what-it-may-do).

Alleen beheerders kunnen dit gebruiken, en spraakassistenten krijgen het niet. Dus nee, de kinderen kunnen je automatiseringen niet wissen door tegen de speaker te schreeuwen.

Wil je geen AI in de buurt van je huis? Prima. Al het andere in dit bericht werkt ook zonder.

Wil je het wel? Er zijn handleidingen voor 16 AI-apps, stap voor stap. [Verbind de jouwe](/connect-your-ai-app)

## En 157 nieuwe acties {#and-157-new-actions}

Een actie is iets wat een automatisering voor je doet, zoals een lamp aanzetten. Spook 5 voegde er 133 toe aan Home Assistant. Spook 6 voegt er **290** toe. Een paar van de nieuwe:

| Je wilt...                                                                       | Gebruik dan                                                            |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Wakker worden met een lamp die langzaam feller wordt                             | [`light.fade`](/light#fade)                                            |
| De ventilator 20 minuten aanzetten, en dan weer uit                              | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Hard "het eten is klaar" omroepen, en daarna terug naar het volume van de muziek | [`media_player.announce`](/media-player#announce)                      |
| Een vraag stellen op je telefoon, met knoppen om te antwoorden                   | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Onthouden hoe de lampen nu staan, en ze later weer zo terugzetten                | [`scene.snapshot`](/scene#snapshot)                                    |
| Over een half uur een script uitvoeren                                           | [`script.run_in`](/script#run-in)                                      |
| 30 seconden vooruitspoelen                                                       | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Alle updates in één keer installeren, behalve Home Assistant zelf                | [`update.install_all`](/update#install-all-updates)                    |
| Je eigen telefoon weer binnenlaten na te veel foute wachtwoorden                 | [`http.unban_ip`](/http#unban-ip-address)                              |

Je vindt ze in de automatiseringseditor, tussen alle andere. Die met een 👻 achter hun naam zijn van Spook.

::screenshot{name="action-light-fade" alt="Het hulpmiddel Acties met Faden 👻 gekozen en ingevuld met een voorbeeld."}
Deze maakt de lamp in de slaapkamer langzaam feller, een half uur lang. Geen code nodig.

::

[Alle 290 acties](/actions)

## Ook nieuw {#also-new}

- **Hulp bij nieuwe apparaten.** Ziet Spook een apparaat op je netwerk dat hij kent, en dat je nog niet hebt ingesteld, dan zegt hij welke integratie je nodig hebt. [Apparaten ontdekken](/discovery)
- **Vier nieuwe helpers.** [Tel dingen](/count). Vergeet niet meer om [het filter te vervangen](/recurring-task). Laat gasten het deurslot zien, [zonder dat ze het kunnen openen](/read-only-copy). Maak [van een attribuut een sensor](/attribute-as-sensor).
- **Een nieuwe website.** Daar kijk je nu naar. Er staan meer dan 200 pagina's op, in negen talen, en zelfs de screenshots zijn in jouw taal. Begin met [de rondleiding](/tour).

## Aan de slag {#get-it}

**Nieuw met Spook?** [Zo installeer je hem](/installation). Het kost je een paar minuten.

**Heb je Spook 5?** Je automatiseringen blijven werken. Twee dingen om te weten:

1. Je hebt Home Assistant 2026.12.1 of nieuwer nodig.
2. Gebruikte je Spook al met een AI-app? Dan moet je misschien één keer **Spook** selecteren in de instellingen. [Zo doe je dat](/updating#ai-agents-select-spook).

Zie je de nieuwe kaarten niet? Herlaad de pagina, of start de app op je telefoon opnieuw.

Open daarna Spook en kijk naar je getal. Ik ben benieuwd: hoeveel heb jij?

../Frenck
