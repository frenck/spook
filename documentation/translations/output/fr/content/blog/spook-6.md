---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook débarque dans l'UI & AI
description: Spook 6 est là, la boîte à outils gratuite pour Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: "La barre latérale de Home Assistant, avec Spook sélectionné. À côté, un grand fantôme cyan, les bras en l'air, qui rit : « Bouh ! J'habite ici maintenant. » En dessous : Spook 6 est là. Maintenant dans votre UI & AI."
---

**Dans votre UI :** voyez ce qui se passe chez vous, réglez ce qui ne va pas, et mettez de nouvelles cartes sur votre tableau de bord.

**Dans votre IA :** demandez à ChatGPT, Claude, Copilot ou Grok Bot. Pourquoi cette lumière s'est allumée ? Qu'est-ce qui est cassé ? Et votre IA peut réparer ça ? Avec Spook, oui.

## Spook dans votre UI {#spook-in-your-ui}

### Est-ce que ma maison va bien ? {#is-my-home-okay}

Sélectionnez **Spook** dans la barre latérale, et vous voyez un seul nombre. 100 veut dire que toutes les vérifications qui comptent sont bonnes.

::screenshot{name="panel-hero-ring" alt="Le haut du panneau de Spook : le fantôme dans un anneau presque plein, et les mots Je suis heureux à 87 pour cent de votre maison."}
87, c'est plutôt bien. Il reste quelques petites choses à régler.

::

Spook peut vérifier plus de 120 choses. Si vos automatisations utilisent quelque chose qui a disparu. Si vous avez une sauvegarde. Si une batterie est presque vide. Plus il y a de problèmes, plus le nombre baisse, et plus le fantôme est triste.

Sous le nombre, il vous dit quoi régler en premier, avec un bouton qui vous y emmène.

::screenshot{name="panel-happiness-cheer" alt="Ce qui me remonterait le plus le moral : pas encore de sauvegardes automatiques, plus 12 à mon chiffre, avec un bouton qui ouvre les sauvegardes."}
Pas encore de sauvegarde ? C'est ce qui compte le plus ici : réglez ça, et vous récupérez 12 points.

::

[En savoir plus sur le nombre](/happiness)

### C'est trop ? Dites à Spook de la mettre en veilleuse {#too-much-tell-spook-to-shut-up}

Vous avez été nombreux à le demander. Maintenant, c'est vous qui décidez ce que Spook regarde, et ce qu'il laisse tranquille.

**Une vérification ne vous intéresse pas ?** Désactivez-la. Une par une, ou tout un groupe d'un coup.

::screenshot{name="panel-guide-checks" alt="Les vérifications dans le panneau de Spook, par groupe, comme Alertes et Automatisations. Chaque vérification a un interrupteur, et chaque groupe un bouton pour tout désactiver."}

::

**Vous voulez faire une exception ?** Pour l'automatisation des guirlandes de Noël, par exemple. Dites à Spook de l'écarter, et il la laisse tranquille. Ça marche aussi pour un appareil, un tableau de bord ou toute une pièce.

::screenshot{name="panel-guide-skips" alt="Ce que j'écarte, dans les paramètres du panneau de Spook : le bureau, la routine du matin et le tableau de bord des caméras sont dans la liste. Chacun a un bouton pour l'en retirer."}

::

[En savoir plus sur les vérifications](/panel#checks) et [ce que Spook écarte](/panel#what-i-skip)

### X-ray : voyez à travers les murs de votre maison {#x-ray-look-right-through-your-home}

Voyez ce qui se passe dans chaque pièce. Ce qui est hors ligne, quelle batterie est presque vide, ce qui consomme, et comment tout est connecté.

::screenshot{name="panel-xray" alt="X-ray : une maison à trois étages, un carré pour chaque appareil dans chaque pièce, et le jardin sous la maison. À côté, les chiffres de la maison et ce qui mérite un coup d'œil."}
Chaque carré est un appareil. Barré : hors ligne. À moitié plein : batterie faible.

::

**Quelque chose ne marche pas ?** Voyez ce que c'est, et dans quelle pièce.

::screenshot{name="panel-xray-problems" alt="X-ray sous l'angle Problèmes. La chambre montre deux appareils injoignables, le capteur de climat de la salle de bain a sa batterie à 11 pour cent, et le couloir montre la serrure de la porte d'entrée à 8 pour cent."}

::

**Où part toute cette électricité ?** Voyez quelle pièce consomme le plus, en ce moment même.

::screenshot{name="panel-xray-energy-now" alt="X-ray sous l'angle Énergie : ce que chaque pièce consomme en ce moment, et à côté de la maison le total, 3,38 kilowatts, et ce qui consomme le plus."}

::

**Un appareil qui décroche sans arrêt ?** Voyez comment il est connecté, et où le signal est faible.

::screenshot{name="panel-xray-connections" alt="X-ray sous l'angle Connexions : toute la maison avec une icône pour chaque appareil, et entre eux des lignes de couleur pour Zigbee, Z-Wave, Wi-Fi et câble."}
Orange, c'est Zigbee. Bleu, c'est Z-Wave. Vert, c'est le câble.

::

**Vous remplacez une lampe ?** Voyez quels scripts, automatisations et tableaux de bord l'utilisent, avant de la jeter.

[En savoir plus sur X-ray](/xray)

### De nouvelles cartes pour votre tableau de bord {#new-cards-for-your-dashboard}

Les cartes sont fournies avec Spook. Rien d'autre à installer : ajoutez une carte à votre tableau de bord, et elles sont dans la liste.

#### Plus de boutons sur vos tuiles {#more-buttons-on-your-tiles}

Une tuile, c'est une petite carte pour un seul appareil. Spook y ajoute des commandes, et vous n'avez plus rien à ouvrir.

**Baissez la lumière de toute une pièce.** Un seul curseur pour toutes les lumières allumées. Celles qui sont éteintes le restent.

::screenshot{name="area-dimmer-feature" alt="La carte pièce du salon et la tuile d'une lampe, chacune avec un curseur de luminosité en dessous."}
[Variateur de pièce](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Ajoutez vos propres boutons.** Ici, une serrure avec les lumières juste à côté.

::::screenshot{name="action-buttons-feature" alt="La tuile d'une serrure avec trois boutons en dessous : le lampadaire, le ruban lumineux et la soirée cinéma."}
[Boutons d'action](/action-buttons)

::::

:::

:::div

**Écrivez quelque chose et envoyez-le** à une liste de tâches, un téléphone ou un assistant vocal.

::::screenshot{name="text-send-feature" alt="La tuile d'une liste de courses avec un champ de texte et un bouton d'envoi en dessous. Le champ dit Lait."}
[Envoi de texte](/text-send)

::::

:::

:::div

**Donnez une minute de plus à un minuteur.** Le thé n'est pas encore prêt.

::::screenshot{name="timer-adjust-feature" alt="Les tuiles de deux minuteurs de cuisine. Celui du thé tourne, avec des boutons pour retirer ou ajouter des minutes. Celui des pâtes est en pause, et ses boutons sont gris."}
[Ajustement du minuteur](/timer-adjust)

::::

:::

:::div

**Mettez une automatisation en pause pour une heure.** Elle revient toute seule.

::::screenshot{name="automation-actions-feature" alt="Deux tuiles d'automatisation : une activée, avec des boutons pour la lancer et pour la mettre en veille un moment, et une en veille qui dit quand elle revient."}
[Actions d'automatisation](/automation-actions)

::::

:::

:::div

**Réglez votre réveil** directement sur le tableau de bord.

::::screenshot{name="time-set-feature" alt="Trois tuiles pour une alarme, une heure de réveil et un départ, chacune avec l'heure dans un champ en dessous et un bouton pour l'enregistrer."}
[Réglage de l'heure](/time-set)

::::

:::

:::div

**Voyez combien de lumières sont allumées.** Sélectionnez le badge pour voir lesquelles.

::::screenshot{name="count-badge" alt="Le badge de comptage pour les lumières allumées, avec la liste des trois lumières ouverte en dessous."}
[Badge de comptage](/count-badge)

::::

:::

::

#### Des cartes qui n'apparaissent que quand il le faut {#cards-that-only-show-up-when-you-need-them}

Une batterie est presque vide, ou un appareil a disparu depuis un jour : la carte apparaît. Tout va bien ? Alors vous ne la voyez pas, et votre tableau de bord reste propre.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="Le badge des batteries, et en dessous la carte, qui liste les batteries bientôt à plat."}
[Batteries](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="Le badge des appareils indisponibles, et en dessous la carte, avec un capteur de fenêtre de la chambre disparu depuis deux jours."}
[Appareils indisponibles](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="Le badge des intégrations en échec, et en dessous la carte, qui liste une intégration qui n'a pas pu être configurée, pourquoi, et un bouton Recharger."}
[Intégrations en échec](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="Le badge des automatisations en attente, et en dessous la carte, qui liste une automatisation en veille avec l'heure de son retour et un bouton Réveiller."}
[Automatisations en attente](/held-automations-card)

:::

::

Pas envie de construire quoi que ce soit ? Ajoutez **le tableau de bord Spook**. Il réunit tout ça sur une seule page.

::screenshot{name="spook-dashboard" alt="Le tableau de bord Spook : des badges en haut, le fantôme content à 87 pour cent, puis des corrections, une intégration en échec, un appareil indisponible, des batteries faibles et une automatisation en veille, chacun dans sa propre carte."}
[Le tableau de bord Spook](/spook-dashboard)

::

#### Un mur de caméras {#a-wall-of-cameras}

Toutes vos caméras sur une seule page. Quand une caméra voit quelque chose bouger, elle passe tout en haut, en grand et en direct.

::screenshot{name="camera-wall" alt="Le mur de caméras : une section rouge Activité en cours avec la porte d'entrée en grand et en direct, où quelqu'un apporte un colis, puis le salon, le couloir, l'allée et le jardin en images fixes."}
Quelqu'un est à la porte avec un colis. [Mur de caméras](/camera-wall)

::

[Toutes les cartes et tous les badges](/dashboards)

### Un coup de main quand vous écrivez du code {#help-while-you-write-code}

Pas besoin de code pour utiliser Spook. Mais si vous aimez le YAML et les modèles, ceci est pour vous.

Spook lit avec vous pendant que vous écrivez. Quand il voit une erreur, il le dit, et il a souvent un bouton pour la corriger.

::screenshot{name="editor-template-check" alt="L'outil de modèles avec is_state sur la lumière du couloir et l'état On. L'infobulle dit que light.hallway_light n'est jamais On, demande si vous vouliez dire on, et a un bouton Remplacer par on."}
Une lumière est `on`, jamais `On`. Avec `On`, ce modèle n'est jamais vrai, et c'est la lampe qu'on accuse.

::

Il met aussi le nom d'un appareil derrière son ID, pour que vous sachiez ce que vous regardez. Et dans le YAML d'une automatisation, il montre si chaque condition est vraie en ce moment.

::screenshot{name="editor-automation" alt="Une automatisation en YAML. Le nom Température du salon apparaît après l'ID du thermomètre. La première condition a une coche verte dans la marge, la deuxième une croix orange."}
La première condition est vraie en ce moment, la deuxième non. Donc cette automatisation ne se lancerait pas.

::

[En savoir plus sur l'éditeur de code](/code-editor)

### Plus de 40 thèmes {#over-40-themes}

Un thème change les couleurs de Home Assistant, et parfois aussi le fond. Vous en choisissez un dans votre profil. Certains sont calmes, d'autres plus faciles à lire, et quelques-uns sont juste idiots.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="Un tableau de bord dans Home Assistant, avec le thème Christmas, le traîneau du père Noël devant la lune, un bonhomme de neige et un sapin derrière les cartes."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="Un tableau de bord dans Home Assistant, avec le thème Synthwave, un coucher de soleil néon et des palmiers derrière les cartes."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="Un tableau de bord dans Home Assistant, avec le thème Cyberpunk, une ville néon derrière les cartes."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="Un tableau de bord dans Home Assistant, avec le thème Halloween, un fantôme, des citrouilles et une pleine lune derrière les cartes."}
Halloween. Évidemment.

:::

::

[Voir tous les thèmes](/themes)

### Plus de 4 000 nouvelles icônes, et toutes celles que vous voulez {#over-4-000-new-icons-and-any-other-you-like}

Home Assistant est fourni avec beaucoup d'icônes, mais il n'y en a pas pour tout. Spook ajoute celles qui manquent, comme une pompe à chaleur éteinte, des stores à moitié ouverts, ou une maison à hérisson.

::screenshot{name="icons-tab" alt="La page Icônes du panneau de Spook : une recherche sur house, un bouton par jeu avec son total, et une grille des maisons de tous les jeux."}
Oui, vraiment. Une maison à hérisson.

::

**La vôtre n'y est pas ?** Cherchez parmi plus de 450 000 icônes gratuites d'Iconify, directement dans Home Assistant. Choisissez-en une, et vous pouvez l'utiliser.

::screenshot{name="icons-iconify-dashboard" alt="Un tableau de bord avec deux tuiles pour des radiateurs, chacune avec sa propre icône prise sur Iconify."}
Deux radiateurs, avec des icônes d'Iconify.

::

**Vous avez la vôtre ?** Téléversez-la. Votre propre logo marche aussi.

[Parcourir les icônes](/icons)

## Spook dans votre IA {#spook-in-your-ai}

Vous utilisez ChatGPT, Claude, Copilot ou Grok Bot ? Vous pouvez le connecter à Home Assistant, puis lui poser des questions sur votre propre maison :

> Pourquoi la lumière du couloir s'est allumée cette nuit ?

> Quelles batteries sont presque vides ?

> Je veux renommer ce capteur. Qu'est-ce qui va casser ?

> Fais-moi une automatisation pour le ventilateur de la salle de bain. Vérifie-la avant de l'enregistrer.

Sans Spook, votre IA ne sait pas grand-chose de la façon dont votre maison est organisée. Avec Spook, elle peut aller voir. Il y a maintenant **215** choses qu'elle peut chercher ou faire pour vous. Dans Spook 5, il y en avait 9.

**Que peut-elle faire pour vous ?**

- **Expliquer.** Pourquoi une lumière s'est allumée, ou pourquoi une automatisation ne s'est pas lancée.
- **Trouver.** Où une lampe est utilisée, ce qui est cassé, ou ce qui consomme le plus.
- **Construire.** Une automatisation, un script, ou tout un tableau de bord.
- **Essayer d'abord.** Voir ce qu'une automatisation ferait, sans le faire pour de vrai.
- **Ranger.** Donner à vos appareils une pièce, une étiquette ou un meilleur nom.
- **Trouver des idées.** Demandez ce que votre maison sait faire d'autre. Spook a plus de mille idées, et choisit celles qui vont avec les appareils que vous avez.

### C'est vous le patron {#you-are-the-boss}

Vous choisissez ce que votre IA peut faire avec Spook. Chacune de ces 215 choses a son propre interrupteur.

::screenshot{name="panel-agents-group" alt="Le groupe Énergie de la page Agents IA du panneau de Spook, ouvert, avec une ligne par chose que les agents IA peuvent faire. Chacune a un interrupteur, et un badge : Regarde seulement, Peut changer des choses, ou Peut écraser ou supprimer des choses."}
Le badge dit jusqu'où elle peut aller : seulement regarder, changer des choses, ou en supprimer.

::

Vous voulez que votre IA regarde, mais ne change jamais rien ? Activez **Laisser les agents IA seulement regarder, jamais changer** dans Spook, et **Lecture seule** pour les outils de Home Assistant lui-même. [Voici comment](/connect-your-ai-app#choose-what-it-may-do).

Seuls les administrateurs peuvent s'en servir, et les assistants vocaux n'y ont pas accès. Donc non, les enfants ne peuvent pas supprimer vos automatisations en criant sur l'enceinte.

Vous ne voulez pas d'IA chez vous ? Très bien. Tout le reste de cet article marche sans.

Vous en voulez une ? Il y a des guides pas à pas pour 16 applications IA. [Connectez la vôtre](/connect-your-ai-app)

## Et 157 nouvelles actions {#and-157-new-actions}

Une action, c'est quelque chose qu'une automatisation fait pour vous, comme allumer une lumière. Spook 5 en ajoutait 133 à Home Assistant. Spook 6 en ajoute **290**. Quelques nouvelles :

| Vous voulez...                                                                   | Utilisez ceci                                                          |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Vous réveiller avec une lumière qui monte tout doucement                         | [`light.fade`](/light#fade)                                            |
| Allumer le ventilateur 20 minutes, puis l'éteindre                               | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Dire « à table » bien fort, puis revenir au volume de la musique                 | [`media_player.announce`](/media-player#announce)                      |
| Poser une question sur votre téléphone, avec des boutons pour répondre           | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Retenir comment sont les lumières maintenant, et les remettre comme ça plus tard | [`scene.snapshot`](/scene#snapshot)                                    |
| Lancer un script dans une demi-heure                                             | [`script.run_in`](/script#run-in)                                      |
| Avancer de 30 secondes                                                           | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Installer toutes les mises à jour d'un coup, sauf Home Assistant lui-même        | [`update.install_all`](/update#install-all-updates)                    |
| Laisser revenir votre propre téléphone après trop de mauvais mots de passe       | [`http.unban_ip`](/http#unban-ip-address)                              |

Vous les trouvez dans l'éditeur d'automatisation, parmi toutes les autres. Celles avec un 👻 derrière leur nom viennent de Spook.

::screenshot{name="action-light-fade" alt="L'outil Actions avec Variation progressive 👻 choisi et rempli avec un exemple."}
Celle-ci augmente la lumière de la lampe de la chambre, doucement, pendant une demi-heure. Pas besoin de code.

::

[Les 290 actions](/actions)

## Et aussi {#also-new}

- **De l'aide pour les nouveaux appareils.** Quand Spook voit sur votre réseau un appareil qu'il connaît et que vous n'avez pas encore configuré, il vous dit quelle intégration il vous faut. [Découvrir des appareils](/discovery)
- **Quatre nouvelles entrées.** [Compter des choses](/count). Penser à [changer le filtre](/recurring-task). Montrer la serrure aux invités, [sans les laisser l'ouvrir](/read-only-copy). Faire [d'un attribut un capteur](/attribute-as-sensor).
- **Un nouveau site web.** Vous êtes dessus. Il a plus de 200 pages, en neuf langues, et même les captures d'écran sont dans votre langue. Commencez par [le petit tour](/tour).

## Installez-le {#get-it}

**Vous découvrez Spook ?** [Voici comment l'installer](/installation). Ça prend quelques minutes.

**Vous avez Spook 5 ?** Vos automatisations continuent de marcher. Deux choses à savoir :

1. Il vous faut Home Assistant 2026.12.1 ou plus récent.
2. Vous utilisiez déjà Spook avec une application IA ? Alors il faudra peut-être sélectionner **Spook** une fois dans les paramètres. [Voici comment](/updating#ai-agents-select-spook).

Vous ne voyez pas les nouvelles cartes ? Rechargez la page, ou relancez l'application sur votre téléphone.

Ensuite, ouvrez Spook et regardez votre nombre. Je suis curieux : c'est combien, chez vous ?

../Frenck
