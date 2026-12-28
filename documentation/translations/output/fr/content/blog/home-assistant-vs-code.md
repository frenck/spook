---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook pour Home Assistant arrive dans VS Code
description: Modifiez Home Assistant dans VS Code, sans SSH ni Samba. Connectez-vous, et ouvrez tous vos fichiers, automatisations et tableaux de bord. Nouveau dans Spook 6.2, avec la prise en charge de GitHub Copilot.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**Dans VS Code :** entrez l'adresse de votre maison, connectez-vous, c'est fait. Tous vos fichiers, automatisations et tableaux de bord, directement dans votre éditeur.

**Dans vos automatisations :** de nouvelles conditions qui connaissent l'historique, et des déclencheurs et conditions qui connaissent la météo. La porte de derrière a-t-elle été ouverte aujourd'hui ? Va-t-il geler cette nuit ? Pas besoin de modèles.

## Home Assistant dans VS Code {#home-assistant-in-vs-code}

Certains préfèrent simplement un éditeur à une UI. Si c'est votre cas, celle-ci est pour vous.

**Spook for Home Assistant** est une extension gratuite pour Visual Studio Code. Avec elle, vous modifiez les fichiers, automatisations, scripts et tableaux de bord de votre Home Assistant depuis VS Code, sans SSH ni Samba.

### Le meilleur : il suffit de se connecter {#the-best-part-just-sign-in}

Pas de SSH. Pas de Samba. Pas de partage de fichiers. Entrez l'adresse de votre maison, connectez-vous, et vous y êtes.

Et vous avez tout :

- **Tous vos fichiers.** Le dossier de configuration entier de votre maison, à ouvrir, à modifier et à fouiller. Seuls la base de données, les sauvegardes et les endroits où sont gardés les identifiants restent fermés.
- **Vos automatisations, scripts et scènes.** Aussi ceux que vous avez créés dans l'UI. Plus besoin de faire défiler un long fichier : vous ouvrez chacun par son nom.
- **Vos tableaux de bord.** Aussi ceux que vous avez créés dans l'UI, qui n'ont jamais été dans un fichier que vous pouviez simplement ouvrir. Avec un aperçu en direct qui change pendant que vous tapez, ou pendant que votre IA y travaille. Ou faites glisser une carte dans l'aperçu, et regardez le YAML changer juste sous votre nez.

Ça marche sur votre ordinateur, dans votre navigateur et dans Studio Code Server.

::screenshot{name="vscode-sidebar" alt="La barre latérale Home Assistant dans VS Code : une maison avec ses automatisations, scripts, tableaux de bord et scènes, et ses appareils et entités en dessous."}
Tout ce que vous avez créé dans l'UI, dans une liste.

::

[Installer Spook dans VS Code](/vscode-installation)

### Il connaît votre maison {#it-knows-your-home}

Tapez le nom d'une lumière, et Spook complète le reste. Pointez un capteur, et vous voyez sa valeur. À côté d'une condition, vous voyez si elle est vraie en ce moment.

::screenshot{name="vscode-hallway" alt="L'automatisation Lumière du couloir au passage dans VS Code. Spook montre la mesure actuelle de 12 lx et une coche verte à côté de la condition."}
Il y a 12 lx dans le couloir. La règle dit moins de 20. Donc celle-ci passe.

::

Vous faites une erreur ? Spook le dit avant que vous enregistriez, et la plupart du temps il a déjà la solution.

[En savoir plus sur l'édition](/vscode-editing) et les [valeurs en direct](/vscode-live-values)

### Modifiez votre tableau de bord avec un aperçu en direct {#edit-your-dashboard-with-a-live-preview}

À gauche le YAML, à droite votre vrai tableau de bord : votre thème, vos propres cartes, les valeurs de votre maison.

- **Tapez,** et l'aperçu change avec vous.
- **Laissez faire votre IA,** et voyez ce qu'elle fait de votre tableau de bord. Pas bon ? Annuler.
- **Glissez-déposez** une carte dans l'aperçu, ou modifiez-la dans sa propre boîte de dialogue. Le YAML suit, et vos commentaires restent où ils sont.

Rien ne change chez vous tant que vous n'enregistrez pas. Sélectionnez une lumière dans l'aperçu, et vous ne sélectionnez que sa carte. La lumière elle-même reste comme elle est.

::screenshot{name="vscode-live" alt="Un tableau de bord Couloir dans VS Code : son YAML à gauche, le vrai tableau de bord à droite. Le curseur est sur la carte de la lumière du couloir, et cette carte a un contour dans le tableau de bord. Un petit fantôme se tient dans le coin en bas."}

::

[En savoir plus sur les tableaux de bord](/vscode-dashboards)

### Pourquoi mon automatisation ne s'est pas lancée ? {#why-did-my-automation-not-run}

Ouvrez l'exécution de la nuit dernière, et voyez à quelle ligne elle s'est arrêtée. Ou demandez ce que ferait une automatisation en ce moment. Spook vous le dit, étape par étape, et n'allume ni n'éteint rien.

::screenshot{name="vscode-run" alt="Une exécution enregistrée de l'automatisation Lumière du couloir au passage dans VS Code. À côté du YAML : le déclencheur s'est déclenché, la condition de niveau de lumière est passée, et l'action de lumière a été atteinte."}

::

[En savoir plus sur le débogage](/vscode-debugging)

### Vous préférez laisser faire l'IA ? GitHub Copilot connaît maintenant Home Assistant {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

Spook aide aussi pour ça. Il donne déjà à votre agent IA plus de 200 outils pour faire son travail chez vous. C'était la grande nouveauté de Spook 6, et ça marche avec ChatGPT, Claude, Copilot et Grok Bot.

Maintenant, GitHub Copilot dans VS Code reçoit tout ça d'office. Installez l'extension, ouvrez une automatisation, et demandez :

> Est-ce que ça pourrait laisser la lumière du couloir allumée après le lever du soleil ?

Copilot sait comment marche Home Assistant, voit ce sur quoi vous travaillez, et peut vérifier son propre YAML avant de vous le montrer. Vous utilisez le serveur MCP de Home Assistant ? Alors Spook relie aussi Copilot à votre maison. Aucun jeton à copier.

::screenshot{name="vscode-assistance" alt="Spook: Assistance IA… dans VS Code, au-dessus d'une automatisation. Il liste Home Assistant by Spook, les workflows guidés, le skill home-assistant, les instructions d'édition, les outils de l'éditeur, Copilot et MCP, et le skill pour les autres applications."}
Tout ce que Copilot reçoit de Spook, dans une liste.

::

[En savoir plus sur Copilot](/vscode-copilot)

## Des conditions qui connaissent l'historique {#conditions-that-know-history}

Une condition normale regarde le moment présent. Celles-ci regardent en arrière. La porte de derrière a-t-elle été ouverte aujourd'hui ? Pas de modèle, pas d'entrée en plus.

::screenshot{name="condition-was" alt="La condition Was choisie dans l'éditeur d'automatisation, qui vérifie si la Porte d'entrée ou la Porte de derrière a été ouverte dans la dernière heure."}
Seulement quand la porte d'entrée ou la porte de derrière a été ouverte dans la dernière heure.

::

| Vous voulez savoir...                                         | Utilisez ceci                                                               |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| La porte de derrière a-t-elle été ouverte aujourd'hui ?       | [A été](/other-features#was)                                                |
| Le chauffage a-t-il tourné moins de 2 heures aujourd'hui ?    | [Temps passé](/other-features#time-spent)                                   |
| Combien de fois la porte d'entrée s'est-elle ouverte ?        | [Combien de fois](/other-features#how-often)                                |
| Quand le lave-vaisselle a-t-il tourné pour la dernière fois ? | [Dernière fois](/other-features#last-time)                                  |
| A-t-il fait plus de 25 degrés aujourd'hui ?                   | [Historique des valeurs](/other-features#value-history)                     |
| Ai-je consommé plus d'électricité que la semaine dernière ?   | [Historique des valeurs](/other-features#value-history), avec Par rapport à |

[En savoir plus sur l'historique](/other-features#history)

## Des déclencheurs et conditions qui connaissent la météo {#triggers-and-conditions-that-know-the-weather}

Rentrez le store avant que le vent arrive. Envoyez un message quand il va geler cette nuit. Laissez les arroseurs éteints quand il va pleuvoir.

Spook regarde les prévisions pour vous. Il y en a huit, chacun comme déclencheur et comme condition : pluie, neige, orage, température, vent, UV, une période sèche, et un pour tout le reste.

::screenshot{name="trigger-temperature-expected" alt="Le déclencheur Temperature expected choisi dans l'éditeur d'automatisation, qui se déclenche quand les prévisions de la maison ont une température en dessous de 0 °C cette nuit."}
Il va geler cette nuit. C'est le moment de couvrir les plantes.

::

**Quand peut-on étendre le linge dehors ?** Une nouvelle action trouve la première période qui reste sèche assez longtemps, et sans trop de vent.

::screenshot{name="action-spook-find-weather-window" alt="L'outil Actions avec Find a weather window 👻 exécuté pour les prévisions de la maison, les 12 prochaines heures, sec pendant 3 heures avec un vent sous 40 km/h, et sa réponse en dessous : le début et la fin de la plage."}

::

[En savoir plus sur la météo](/other-features#weather-expected)

## Aussi nouveau {#also-new}

- **Les automatisations qui ne peuvent jamais marcher.** Certaines étapes se chargent bien, puis échouent à chaque fois. Spook les trouve maintenant, dans vos automatisations, scripts et scènes, et dit ce qu'il faut changer.
- **Matter.** Spook vous disait déjà quand un appareil Zigbee ou Z-Wave est hors ligne. Maintenant, il le fait aussi pour Matter.
- **Vos propres corrections, avec Ignorer.** Vous créez vos propres corrections avec une automatisation ? Vous pouvez maintenant laisser les gens les ignorer.
- **Plus de place.** Sur un grand écran, le panneau de Spook en utilise davantage.
- **Moins de travail pour votre système.** Spook en fait moins au démarrage, et ne relit plus les blueprints qui n'ont pas changé.
- **Dans plus de langues.** Tout ce qui est nouveau est traduit, en 37 langues.

## Lancez-vous {#get-it}

**Vous avez Spook 6 ?** Mettez-le à jour, et c'est fait.

**Nouveau avec Spook ?** [Voici comment l'installer](/installation). Ça prend quelques minutes.

**Pour VS Code**, installez aussi l'extension : cherchez **Spook for Home Assistant** dans les extensions de VS Code. Vous vous connectez en tant qu'administrateur. [Voici comment faire](/vscode-installation).

Il vous faut Home Assistant 2026.12.1 ou plus récent.

../Frenck
