---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook per Home Assistant arriva su VS Code
description: Modifica Home Assistant in VS Code, senza SSH né Samba. Accedi e apri tutti i tuoi file, le automazioni e le plance. Novità di Spook 6.2, con il supporto per GitHub Copilot.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**In VS Code:** inserisci l'indirizzo di casa tua, accedi, fatto. Tutti i tuoi file, le automazioni e le plance, direttamente nel tuo editor.

**Nelle tue automazioni:** nuove condizioni che conoscono la cronologia, e attivazioni e condizioni che conoscono il meteo. La porta sul retro è stata aperta oggi? Stanotte gela? Senza bisogno di modelli.

## Home Assistant in VS Code {#home-assistant-in-vs-code}

C'è chi preferisce semplicemente un editor a una UI. Se sei tra questi, è per te.

**Spook for Home Assistant** è un'estensione gratuita per Visual Studio Code. Con questa modifichi i file, le automazioni, gli script e le plance del tuo Home Assistant da VS Code, senza SSH né Samba.

### La parte migliore: basta accedere {#the-best-part-just-sign-in}

Niente SSH. Niente Samba. Niente condivisione di file. Inserisci l'indirizzo di casa tua, accedi, e sei dentro.

E hai tutto:

- **Tutti i tuoi file.** L'intera cartella di configurazione di casa tua, da aprire, modificare e in cui cercare. Solo il database, i backup e i posti in cui sono salvate le credenziali restano chiusi.
- **Le tue automazioni, gli script e le scene.** Anche quelli che hai creato nella UI. Senza scorrere un unico file lunghissimo: apri ognuno per nome.
- **Le tue plance.** Anche quelle che hai creato nella UI, che non sono mai state in un file che potevi semplicemente aprire. Con un'anteprima dal vivo che cambia mentre scrivi, o mentre la tua IA ci lavora. Oppure trascina una scheda nell'anteprima, e guarda lo YAML cambiare proprio sotto il tuo naso.

Funziona sul tuo computer, nel tuo browser e in Studio Code Server.

::screenshot{name="vscode-sidebar" alt="La barra laterale Home Assistant in VS Code: una casa con le sue automazioni, script, plance e scene, e sotto i suoi dispositivi ed entità."}
Tutto quello che hai creato nella UI, in un elenco.

::

[Installa Spook in VS Code](/vscode-installation)

### Conosce casa tua {#it-knows-your-home}

Scrivi il nome di una luce, e Spook completa il resto. Punta su un sensore, e vedi il suo valore. Accanto a una condizione, vedi se è vera in questo momento.

::screenshot{name="vscode-hallway" alt="L'automazione Luce del corridoio al passaggio in VS Code. Spook mostra la lettura attuale di 12 lx e una spunta verde accanto alla condizione."}
Nel corridoio ci sono 12 lx. La regola dice sotto 20. Quindi questa è soddisfatta.

::

Fai un errore? Spook te lo dice prima che salvi, e quasi sempre ha già pronta la soluzione.

[Altro sulla modifica](/vscode-editing) e sui [valori dal vivo](/vscode-live-values)

### Modifica la tua plancia con un'anteprima dal vivo {#edit-your-dashboard-with-a-live-preview}

A sinistra lo YAML, a destra la tua plancia vera: il tuo tema, le tue schede personalizzate, i valori di casa tua.

- **Scrivi,** e l'anteprima cambia con te.
- **Lascia fare alla tua IA,** e guarda cosa fa della tua plancia. Non va bene? Annulla.
- **Trascina** una scheda nell'anteprima, oppure cambiala nella sua finestra di dialogo. Lo YAML la segue, e i tuoi commenti restano dove sono.

In casa tua non cambia niente finché non salvi. Seleziona una luce nell'anteprima, e selezioni solo la sua scheda. La luce vera resta com'è.

::screenshot{name="vscode-live" alt="Una plancia Corridoio in VS Code: il suo YAML a sinistra, la plancia vera a destra. Il cursore è sulla scheda della luce del corridoio, e quella scheda ha un bordo nella plancia. Nell'angolo in basso c'è un piccolo fantasma."}

::

[Altro sulle plance](/vscode-dashboards)

### Perché la mia automazione non è partita? {#why-did-my-automation-not-run}

Apri l'esecuzione della notte scorsa, e guarda su quale riga si è fermata. Oppure chiedi cosa farebbe un'automazione in questo momento. Spook te lo dice, passo per passo, e non accende né spegne niente.

::screenshot{name="vscode-run" alt="Un'esecuzione registrata dell'automazione Luce del corridoio al passaggio in VS Code. Accanto allo YAML: l'attivazione è scattata, la condizione sul livello di luce è soddisfatta, e l'azione sulla luce è stata raggiunta."}

::

[Altro sul debug](/vscode-debugging)

### Preferisci lasciar fare all'IA? Ora GitHub Copilot conosce Home Assistant {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

Spook aiuta anche in questo. Dà già al tuo agente IA più di 200 strumenti per fare il suo lavoro in casa tua. Era la grande novità di Spook 6, e funziona con ChatGPT, Claude, Copilot e Grok Bot.

Ora GitHub Copilot in VS Code riceve tutto questo da subito. Installa l'estensione, apri un'automazione, e chiedi:

> Questa potrebbe lasciare accesa la luce del corridoio dopo l'alba?

Copilot sa come funziona Home Assistant, vede a cosa stai lavorando, e può controllare il proprio YAML prima di mostrartelo. Usi il server MCP di Home Assistant? Allora Spook collega Copilot anche a casa tua. Nessun token da copiare.

::screenshot{name="vscode-assistance" alt="Spook: Assistenza IA… in VS Code, sopra un'automazione. Elenca Home Assistant by Spook, i flussi guidati, la skill home-assistant, le istruzioni di modifica, gli strumenti dell'editor, Copilot e MCP, e la skill per altre app."}
Tutto quello che Copilot riceve da Spook, in un elenco.

::

[Altro su Copilot](/vscode-copilot)

## Condizioni che conoscono la cronologia {#conditions-that-know-history}

Una condizione normale guarda a questo momento. Queste guardano indietro. La porta sul retro è stata aperta oggi? Nessun modello, nessun aiutante in più.

::screenshot{name="condition-was" alt="La condizione Was selezionata nell'editor di automazione, che controlla se la porta d'ingresso o la porta sul retro era aperta nell'ultima ora."}
Solo quando la porta d'ingresso o la porta sul retro era aperta nell'ultima ora.

::

| Vuoi sapere...                                        | Usa questo                                                             |
| ----------------------------------------------------- | ---------------------------------------------------------------------- |
| La porta sul retro è stata aperta oggi?               | [Era](/other-features#was)                                             |
| Il riscaldamento è rimasto acceso meno di 2 ore oggi? | [Tempo trascorso](/other-features#time-spent)                          |
| Quante volte si è aperta la porta d'ingresso?         | [Quante volte](/other-features#how-often)                              |
| Quando è andata l'ultima volta la lavastoviglie?      | [Ultima volta](/other-features#last-time)                              |
| Oggi ha fatto più di 25 gradi?                        | [Cronologia dei valori](/other-features#value-history)                 |
| Ho consumato più corrente della settimana scorsa?     | [Cronologia dei valori](/other-features#value-history), con Rispetto a |

[Altro sulla cronologia](/other-features#history)

## Attivazioni e condizioni che conoscono il meteo {#triggers-and-conditions-that-know-the-weather}

Chiudi la tenda da sole prima che arrivi il vento. Manda un messaggio quando stanotte gela. Lascia spenti gli irrigatori quando sta per piovere.

Spook guarda le previsioni per te. Sono otto, ognuna come attivazione e come condizione: pioggia, neve, temporale, temperatura, vento, UV, un periodo asciutto, e una per tutto il resto.

::screenshot{name="trigger-temperature-expected" alt="L'attivazione Temperature expected selezionata nell'editor di automazione, che scatta quando la previsione di casa ha una temperatura sotto 0 °C stanotte."}
Stanotte gela. È ora di coprire le piante.

::

**Quando si può stendere il bucato fuori?** Una nuova azione trova il primo periodo che resta asciutto abbastanza a lungo, e senza troppo vento.

::screenshot{name="action-spook-find-weather-window" alt="Lo strumento Azioni con Find a weather window 👻 eseguita per la previsione di casa, le prossime 12 ore, asciutto per 3 ore con vento sotto i 40 km/h, e sotto la sua risposta: l'inizio e la fine del tratto."}

::

[Altro sul meteo](/other-features#weather-expected)

## Altre novità {#also-new}

- **Automazioni che non possono mai funzionare.** Alcuni passaggi si caricano bene, e poi falliscono ogni volta. Ora Spook li trova, nelle tue automazioni, negli script e nelle scene, e dice cosa cambiare.
- **Matter.** Spook ti diceva già quando un dispositivo Zigbee o Z-Wave è offline. Ora lo fa anche per Matter.
- **Le tue riparazioni, con Ignora.** Crei le tue riparazioni con un'automazione? Ora puoi permettere di ignorarle.
- **Più spazio.** Su uno schermo grande, il pannello di Spook ne usa di più.
- **Meno lavoro per il tuo sistema.** Spook fa meno all'avvio, e non rilegge più i progetti che non sono cambiati.
- **In più lingue.** Tutto quello che è nuovo è tradotto, in 37 lingue.

## Come averlo {#get-it}

**Hai Spook 6?** Aggiornalo, e hai finito.

**Nuovo con Spook?** [Ecco come si installa](/installation). Bastano pochi minuti.

**Per VS Code**, installa anche l'estensione: cerca **Spook for Home Assistant** nelle estensioni di VS Code. Accedi come amministratore. [Ecco come](/vscode-installation).

Ti serve Home Assistant 2026.12.1 o più recente.

../Frenck
