---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook arriva su UI & AI
description: È arrivato Spook 6, la cassetta degli attrezzi gratuita per Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: 'La barra laterale di Home Assistant, con Spook selezionato. Accanto, un grande fantasma ciano che ride con le braccia in alto: "Bu! Adesso abito qui." Sotto: è arrivato Spook 6. Ora nella tua UI & AI.'
---

**Nella UI:** guarda cosa succede in casa tua, sistema quello che non va e metti nuove schede sulla tua plancia.

**Nella tua IA:** chiedi a ChatGPT, Claude, Copilot o Grok Bot. Perché si è accesa quella luce? Cosa non funziona? Puoi sistemarlo? Con Spook, sì.

## Spook nella tua UI {#spook-in-your-ui}

### La mia casa sta bene? {#is-my-home-okay}

Seleziona **Spook** nella barra laterale, e vedi un numero. 100 vuol dire che tutti i controlli che contano sono a posto.

::screenshot{name="panel-hero-ring" alt="La parte alta del pannello di Spook: il fantasma in un anello quasi pieno, e le parole Sono felice all'87 percento della tua casa."}
87 è un bel numero. Resta ancora qualcosa da sistemare.

::

Spook può controllare oltre 120 cose. Se le tue automazioni usano qualcosa che non c'è più. Se hai un backup. Se una batteria è quasi scarica. Più cose non vanno, più il numero scende, e più il fantasma è triste.

Sotto il numero ti dice cosa sistemare per primo, con un pulsante che ti ci porta.

::screenshot{name="panel-happiness-cheer" alt="Cosa mi tirerebbe su di più: ancora nessun backup automatico, più 12 al mio numero, con un pulsante che apre i backup."}
Ancora nessun backup? Qui è la cosa che pesa di più: sistemala, e tornano 12 punti.

::

[Di più sul numero](/happiness)

### Troppo? Di' a Spook di stare un po' zitto {#too-much-tell-spook-to-shut-up}

Me l'avete chiesto in tanti. Adesso decidi tu cosa guarda Spook, e cosa lascia stare.

**Un controllo non ti interessa?** Disattivalo. Uno per uno, o un gruppo intero in una volta.

::screenshot{name="panel-guide-checks" alt="I controlli nel pannello di Spook, per gruppo, come Allarmi e Automazioni. Ogni controllo ha un interruttore, e ogni gruppo un pulsante per disattivarlo tutto."}

::

**Vuoi fare un'eccezione?** Come quell'automazione delle luci di Natale. Di' a Spook di saltarla, e lui la lascia stare. Funziona anche con un dispositivo, una plancia o una stanza intera.

::screenshot{name="panel-guide-skips" alt="Cosa salto, nelle impostazioni del pannello di Spook: nella lista ci sono l'ufficio, la routine del mattino e la plancia delle videocamere. Ognuno ha un pulsante per toglierlo dalla lista."}

::

[Di più sui controlli](/panel#checks) e su [cosa salta Spook](/panel#what-i-skip)

### X-ray: guarda attraverso i muri di casa {#x-ray-look-right-through-your-home}

Guarda cosa succede in ogni stanza. Cosa è offline, quale batteria è quasi scarica, cosa consuma corrente, e come è collegato il tutto.

::screenshot{name="panel-xray" alt="X-ray: una casa con tre piani, un quadrato per ogni dispositivo in ogni stanza, e il giardino sotto la casa. Accanto, i conteggi della casa e cosa merita uno sguardo."}
Ogni quadrato è un dispositivo. Se è barrato è offline, se è mezzo pieno ha la batteria scarica.

::

**Qualcosa non funziona?** Guarda cos'è, e in quale stanza.

::screenshot{name="panel-xray-problems" alt="X-ray dal punto di vista Problemi. La Camera da letto mostra due dispositivi non raggiungibili, il clima del Bagno ha la batteria all'11 percento, e il Corridoio mostra la serratura della porta d'ingresso all'8 percento."}

::

**Dove va a finire tutta quella corrente?** Guarda quale stanza consuma di più, in questo momento.

::screenshot{name="panel-xray-energy-now" alt="X-ray dal punto di vista Energia: quanta corrente consuma ogni stanza in questo momento, e accanto alla casa il totale, 3.38 kilowatt, e cosa consuma di più."}

::

**Un dispositivo continua a scollegarsi?** Guarda come è collegato, e dove il segnale è debole.

::screenshot{name="panel-xray-connections" alt="X-ray dal punto di vista Collegamenti: tutta la casa con un'icona per ogni dispositivo, e tra loro linee colorate per Zigbee, Z-Wave, Wi-Fi e cavo."}
L'arancione è Zigbee, il blu è Z-Wave, il verde è il cavo.

::

**Cambi una lampada?** Guarda quali automazioni, script e plance la usano, prima di buttarla.

[Di più su X-ray](/xray)

### Nuove schede per la tua plancia {#new-cards-for-your-dashboard}

Le schede arrivano con Spook. Non c'è altro da installare: aggiungi una scheda alla tua plancia, e le trovi nella lista.

#### Più pulsanti sui tuoi riquadri {#more-buttons-on-your-tiles}

Un riquadro è la scheda piccola di un solo dispositivo. Spook ci aggiunge dei comandi, così non devi aprire niente.

**Abbassa le luci di tutta la stanza.** Un solo cursore per tutte le luci accese. Quelle spente restano spente.

::screenshot{name="area-dimmer-feature" alt="La scheda area del soggiorno e il riquadro di una lampada, ognuno con sotto un cursore della luminosità."}
[Dimmer dell'area](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Aggiungi i tuoi pulsanti.** Qui, la serratura di una porta con accanto le luci.

::::screenshot{name="action-buttons-feature" alt="Il riquadro di una serratura con sotto tre pulsanti: la lampada da terra, la striscia LED e la serata cinema."}
[Pulsanti di azione](/action-buttons)

::::

:::

:::div

**Scrivi qualcosa e invialo** a una lista di cose da fare, a un telefono o a un assistente vocale.

::::screenshot{name="text-send-feature" alt="Il riquadro di una lista della spesa con sotto una casella di testo e un pulsante di invio. Nella casella c'è scritto Latte."}
[Invio di testo](/text-send)

::::

:::

:::div

**Dai un minuto in più a un timer.** Il tè non è ancora pronto.

::::screenshot{name="timer-adjust-feature" alt="I riquadri di due timer da cucina. Quello del tè è in corso, con pulsanti per togliere o aggiungere minuti. Quello della pasta è in pausa, e i suoi pulsanti sono grigi."}
[Regolazione del timer](/timer-adjust)

::::

:::

:::div

**Metti in pausa un'automazione per un'ora.** Si riattiva da sola.

::::screenshot{name="automation-actions-feature" alt="Due riquadri di automazioni: una attiva, con pulsanti per eseguirla e per rimandarla per un po', e una rimandata che dice quando torna."}
[Azioni dell'automazione](/automation-actions)

::::

:::

:::div

**Imposta la sveglia** direttamente sulla plancia.

::::screenshot{name="time-set-feature" alt="Tre riquadri per una sveglia, un orario in cui alzarsi e una partenza, ognuno con l'orario in un campo sotto e un pulsante per salvarlo."}
[Impostazione dell'orario](/time-set)

::::

:::

:::div

**Guarda quante luci sono accese.** Seleziona il badge per vedere quali.

::::screenshot{name="count-badge" alt="Il badge conteggio per le luci accese, con sotto aperta la lista delle tre luci."}
[Badge conteggio](/count-badge)

::::

:::

::

#### Schede che compaiono solo quando servono {#cards-that-only-show-up-when-you-need-them}

Una batteria è quasi scarica, o un dispositivo è sparito da un giorno: allora la scheda compare. Tutto a posto? Allora non la vedi, e la tua plancia resta pulita.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="Il badge delle batterie, e sotto la scheda, che elenca le batterie che si stanno scaricando."}
[Batterie](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="Il badge dei dispositivi non disponibili, e sotto la scheda, con un sensore della finestra della camera da letto sparito da due giorni."}
[Dispositivi non disponibili](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="Il badge delle integrazioni non riuscite, e sotto la scheda, che elenca un'integrazione che non si è configurata, il perché, e un pulsante Ricarica."}
[Integrazioni non riuscite](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="Il badge delle automazioni in pausa, e sotto la scheda, che elenca un'automazione rimandata con quando torna attiva e un pulsante Riattiva."}
[Automazioni in pausa](/held-automations-card)

:::

::

Non hai voglia di costruire niente? Aggiungi **la plancia Spook**. Ha tutte queste schede in una pagina.

::screenshot{name="spook-dashboard" alt="La plancia Spook: in cima i badge, il fantasma contento all'87 percento, poi riparazioni, un'integrazione non riuscita, un dispositivo non disponibile, batterie scariche e un'automazione rimandata, ognuna in una scheda tutta sua."}
[La plancia Spook](/spook-dashboard)

::

#### Una parete di videocamere {#a-wall-of-cameras}

Tutte le tue videocamere in una pagina. Quando una vede qualcosa che si muove, passa in cima, grande e dal vivo.

::screenshot{name="camera-wall" alt="La parete di videocamere: una sezione rossa Attività adesso con la porta d'ingresso grande e dal vivo, dove qualcuno porta un pacco, poi il soggiorno, il corridoio, il vialetto e il giardino come immagini fisse."}
C'è qualcuno alla porta con un pacco. [Parete di videocamere](/camera-wall)

::

[Tutte le schede e i badge](/dashboards)

### Una mano mentre scrivi codice {#help-while-you-write-code}

Per usare Spook il codice non serve. Ma se ti piacciono YAML e i modelli, questa parte è per te.

Spook legge con te mentre scrivi. Quando vede un errore te lo dice, e spesso ha un pulsante per correggerlo.

::screenshot{name="editor-template-check" alt="Lo strumento dei modelli con is_state sulla luce del corridoio e lo stato On. Il suggerimento dice che light.hallway_light non è mai On, chiede se intendevi on, e ha un pulsante Sostituisci con on."}
Una luce è `on`, mai `On`. Con `On` questo modello non è mai vero, e la colpa se la prende la luce.

::

Mette anche il nome di un dispositivo dopo il suo ID, così sai cosa stai guardando. E nello YAML di un'automazione mostra se ogni condizione è vera in questo momento.

::screenshot{name="editor-automation" alt="Un'automazione in YAML. Il nome Temperatura del soggiorno sta dopo l'ID del termometro. La prima condizione ha una spunta verde a margine, la seconda una croce arancione."}
In questo momento la prima condizione è vera, la seconda no. Quindi questa automazione non partirebbe.

::

[Di più sull'editor di codice](/code-editor)

### Oltre 40 temi {#over-40-themes}

Un tema cambia i colori di Home Assistant, e a volte anche lo sfondo. Lo scegli nel tuo profilo. Alcuni sono tranquilli, altri si leggono meglio, e altri ancora sono solo scemi.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="Una plancia in Home Assistant con il tema Christmas: dietro le schede la slitta di Babbo Natale che passa davanti alla luna, un pupazzo di neve e un albero."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="Una plancia in Home Assistant con il tema Synthwave: dietro le schede un tramonto al neon e delle palme."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="Una plancia in Home Assistant con il tema Cyberpunk: dietro le schede i grattacieli di una città al neon."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="Una plancia in Home Assistant con il tema Halloween: dietro le schede un fantasma, delle zucche e la luna piena."}
Halloween. Ovviamente.

:::

::

[Guarda tutti i temi](/themes)

### Oltre 4000 nuove icone, e qualsiasi altra ti piaccia {#over-4-000-new-icons-and-any-other-you-like}

Home Assistant ha già tante icone, ma non per tutto. Spook aggiunge quelle che mancano, come una pompa di calore spenta, una tapparella aperta a metà, o una casetta per ricci.

::screenshot{name="icons-tab" alt="La pagina Icone del pannello di Spook: una ricerca di house, un pulsante per ogni set con il suo conteggio, e una griglia con le case di tutti i set."}
Sì, davvero. Una casetta per ricci.

::

**La tua non c'è?** Cerca tra oltre 450.000 icone gratuite di Iconify, direttamente in Home Assistant. Scegline una, e puoi usarla dove vuoi.

::screenshot{name="icons-iconify-dashboard" alt="Una plancia con due riquadri per dei caloriferi, ognuno con la sua icona presa da Iconify."}
Due caloriferi, con icone di Iconify.

::

**Ne hai una tua?** Caricala. Va bene anche il tuo logo.

[Sfoglia le icone](/icons)

## Spook nella tua IA {#spook-in-your-ai}

Usi ChatGPT, Claude, Copilot o Grok Bot? Puoi collegarlo a Home Assistant, e poi fargli domande sulla tua casa:

> Perché stanotte si è accesa la luce del corridoio?

> Quali batterie sono quasi scariche?

> Voglio rinominare questo sensore. Cosa smette di funzionare?

> Fammi un'automazione per la ventola del bagno. Controllala prima di salvarla.

Senza Spook, la tua IA sa poco di come è fatta la tua casa. Con Spook, può andare a vedere. Adesso ci sono **215** cose che può cercare o fare per te. In Spook 5 erano 9.

**Cosa può fare per te?**

- **Spiegare.** Perché si è accesa una luce, o perché un'automazione non è partita.
- **Trovare.** Dove si usa una lampada, cosa non funziona, o cosa consuma più corrente.
- **Costruire.** Un'automazione, uno script, o una plancia intera.
- **Provare prima.** Guarda cosa farebbe un'automazione, senza farlo davvero.
- **Mettere ordine.** Dai ai tuoi dispositivi una stanza, un'etichetta, o un nome migliore.
- **Darti idee.** Chiedi cos'altro può fare la tua casa. Spook ha oltre mille idee, e sceglie quelle adatte ai dispositivi che hai.

### Comandi tu {#you-are-the-boss}

Scegli tu cosa può fare la tua IA con Spook. Ognuna di quelle 215 cose ha il suo interruttore.

::screenshot{name="panel-agents-group" alt="Il gruppo Energia nella pagina Agenti IA del pannello di Spook, aperto, con una riga per ogni cosa che gli agenti IA possono fare. Ognuna ha un interruttore e un badge: Guarda soltanto, Può cambiare le cose, o Può sovrascrivere o rimuovere le cose."}
Il badge dice fin dove può arrivare: guardare soltanto, cambiare le cose, o rimuoverle.

::

Vuoi che la tua IA guardi, ma non cambi mai niente? Attiva **Lascia solo guardare gli agenti IA, mai cambiare** in Spook, e **Sola lettura** per gli strumenti di Home Assistant stesso. [Ecco come](/connect-your-ai-app#choose-what-it-may-do).

Solo gli amministratori possono usare tutto questo, e gli assistenti vocali non hanno accesso. Quindi no, i bambini non possono cancellare le tue automazioni urlando all'altoparlante.

Non vuoi l'IA in casa tua? Va bene. Tutto il resto di questo articolo funziona anche senza.

La vuoi? Ci sono guide passo passo per 16 app IA. [Collega la tua](/connect-your-ai-app)

## E 157 nuove azioni {#and-157-new-actions}

Un'azione è una cosa che un'automazione fa per te, come accendere una luce. Spook 5 ne aggiungeva 133 a Home Assistant. Spook 6 ne aggiunge **290**. Eccone alcune nuove:

| Vuoi...                                                                       | Usa questa                                                             |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Svegliarti con una luce che diventa piano piano più forte                     | [`light.fade`](/light#fade)                                            |
| Accendere il ventilatore per 20 minuti, e poi spegnerlo                       | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Dire "la cena è pronta" a volume alto, e poi tornare al volume della musica   | [`media_player.announce`](/media-player#announce)                      |
| Mandare una domanda al tuo telefono, con i pulsanti per rispondere            | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Ricordare come sono le luci adesso, e rimetterle così più tardi               | [`scene.snapshot`](/scene#snapshot)                                    |
| Eseguire uno script tra mezz'ora                                              | [`script.run_in`](/script#run-in)                                      |
| Saltare avanti di 30 secondi                                                  | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Installare tutti gli aggiornamenti in una volta, tranne Home Assistant stesso | [`update.install_all`](/update#install-all-updates)                    |
| Far rientrare il tuo telefono dopo troppe password sbagliate                  | [`http.unban_ip`](/http#unban-ip-address)                              |

Le trovi nell'editor di automazione, in mezzo a tutte le altre. Quelle con un 👻 dopo il nome sono di Spook.

::screenshot{name="action-light-fade" alt="Lo strumento Azioni con Sfuma 👻 scelta e compilata con un esempio."}
Questa alza la luminosità della lampada in camera da letto, piano piano, per mezz'ora. Senza codice.

::

[Tutte le 290 azioni](/actions)

## Altre novità {#also-new}

- **Aiuto con i nuovi dispositivi.** Quando Spook vede sulla tua rete un dispositivo che conosce, e non l'hai ancora configurato, ti dice quale integrazione ti serve. [Rilevare dispositivi](/discovery)
- **Quattro nuovi aiutanti.** [Conta le cose](/count). Ricordati di [cambiare il filtro](/recurring-task). Mostra agli ospiti la serratura della porta, [senza lasciargliela aprire](/read-only-copy). Trasforma [un attributo in un sensore](/attribute-as-sensor).
- **Un nuovo sito.** Lo stai guardando. Ha oltre 200 pagine, in nove lingue, e anche le schermate sono nella tua lingua. Comincia dal [tour](/tour).

## Come averlo {#get-it}

**Non conosci ancora Spook?** [Ecco come si installa](/installation). Bastano pochi minuti.

**Hai Spook 5?** Le tue automazioni continuano a funzionare. Due cose da sapere:

1. Ti serve Home Assistant 2026.12.1 o più recente.
2. Usavi già Spook con un'app IA? Allora potresti dover selezionare **Spook** una volta nelle impostazioni. [Ecco come](/updating#ai-agents-select-spook).

Non vedi le nuove schede? Ricarica la pagina, o riavvia l'app sul telefono.

Poi apri Spook e guarda il tuo numero. Sono curioso: il tuo qual è?

../Frenck
