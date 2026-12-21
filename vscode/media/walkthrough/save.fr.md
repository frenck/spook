# Vérifiez la destination

## Brouillon ouvert depuis la barre latérale Home Assistant

L’**enregistrement automatique** conserve un brouillon local. **Comparer avec la version enregistrée** affiche les modifications prévues. Appuyez sur **Ctrl+S** (Mac **⌘S**) pour publier dans Home Assistant. Les commentaires et la mise en forme peuvent disparaître lors de l’enregistrement par Home Assistant. Retrouvez les modifications non publiées dans **Home Assistant → Brouillons locaux**.

## Fichier ouvert depuis l’Explorateur

L’**enregistrement manuel ou automatique** écrit directement dans le fichier. Dans un espace de travail de configuration distante, cela modifie le fichier de votre maison. Dans un dossier local associé, cela modifie votre copie locale.

## Vérifications avant l’enregistrement

Dans un espace de travail approuvé, la validation et la vérification des modèles sont automatiques par défaut. Spook envoie les modifications non enregistrées à votre maison connectée pour validation. La vérification des modèles inclut les commentaires du brouillon géré ou des sections d’automatisations et de scripts prises en charge dans un fichier associé ou distant. Ces vérifications n’enregistrent rien et n’exécutent aucune action.

Pour passer aux vérifications manuelles, recherchez `@ext:frenck.spook checkOnEdit` dans les paramètres. Désactivez `spook.validation.checkOnEdit` et `spook.templates.checkOnEdit`.
