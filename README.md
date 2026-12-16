# OpenCode Trajectoire

Voir ce que fait l’IA dans une session OpenCode : chaque demande, requête au modèle, appel
d’outil, sous-agent, permission et erreur, sur une **frise chronologique navigable** et dans
un **registre détaillé**, à la manière de Langfuse et du harness DeepSeek, avec le style
natif du panneau Contexte de Rune.

<p align="center">
  <img src="docs/panel-dark.png" width="440" alt="Panneau Trajectoire en thème sombre : en-tête, frise et chronologie d’une session fictive">
  <img src="docs/panel-light.png" width="440" alt="Le même panneau en thème clair">
</p>

> Toutes les captures sont rendues à partir d’une **session fictive**
> (`tests/fixtures/scenario.ts`), jamais à partir de vraies sessions.

## Ce que montre le panneau

- **En-tête** : durée, statut en toutes lettres (« En cours », « Terminé avec erreurs »…),
  nombre d’actions, répartition du temps par catégorie, agent, modèle, tokens et coût.
- **Frise** : trois couloirs (Entrée, Modèle, Outils) avec les barres à leur vraie position et
  durée, pauses compressées, bandes de tours au-dessus. Les requêtes au modèle séparent
  l’attente du premier token de la génération. Mode **Séquence** : une colonne par action.
- **Chronologie** : actions groupées par tour et par requête, sous-agents imbriqués et
  dépliables, filtres Tout / Outils / Erreurs / Sous-agents, repli des tours.
- **Inspecteur** sous l’action choisie : statut, tour, début, durée, tokens, coût, erreur,
  entrée et sortie, navigation Précédent / Suivant.
- **Détail complet** dans une fenêtre : onglets Entrée / Sortie / Erreur, texte intégral
  (jusqu’à 200 000 caractères, chargé à la demande), lignes numérotées, sélection, copie,
  retour à la ligne, navigation entre actions.

<p align="center">
  <img src="docs/panel-inspector.png" width="440" alt="Inspecteur ouvert sous un appel d’outil en erreur">
  <img src="docs/panel-zoom.png" width="440" alt="Frise zoomée ×2 avec la barre de position">
</p>
<p align="center">
  <img src="docs/detail-dialog.png" width="640" alt="Fenêtre de détail complet d’une action">
</p>

## Navigation

| | Souris / trackpad | Tactile | Clavier (frise focalisée) |
|---|---|---|---|
| Zoomer | Ctrl/Cmd + molette, pincement, double-clic (Maj : dézoomer), boutons − + | double tape | `+` `-` ↑ ↓ |
| Tout voir | bouton **Ajuster** | | `0` ou Début |
| Défiler | glisser, balayage horizontal, Maj + molette, molette une fois zoomé, barre de position | glisser | Maj + ← → |
| Choisir une action | clic sur une barre ou une ligne | tape | ← → , Fin |
| Détail complet | double-clic sur une barre, bouton **Détail complet** | double tape | Entrée |
| Isoler un tour | clic sur sa bande (le cadre aussi) | tape | |
| Effacer | | | Échap |

Dans la fenêtre de détail : ← → action précédente / suivante, Tab onglet suivant,
`W` retour à la ligne, Ctrl+C copier.

Survoler une barre ou une ligne met en évidence son pendant dans l’autre vue et affiche son
nom, sa durée et son début sous la frise. Le statut est toujours écrit, pas seulement en
couleur ; chaque élément interactif a un libellé accessible et se focalise au clavier.

## Architecture

- **Plugin serveur** (`src/`) : écoute le bus d’événements OpenCode V2 et construit pour
  chaque session une trajectoire avec durées, tokens, coût et erreurs. Aucune requête au
  modèle, rien n’est ajouté au contexte. RPC `erwan.opencode-trajectoire` : `trace`
  (incrémental via `since`), `detail` (texte intégral d’une action) et `stats`.
- **Stockage** : `~/.local/share/opencode-trajectoire/traces/` (ou
  `$OPENCODE_TRAJECTOIRE_DIR`), fichiers en `0600`. La trace garde des aperçus bornés
  (4 000 caractères) ; le texte intégral des 300 dernières actions longues va dans un fichier
  `<session>.detail` à côté.
- **Panneau Rune** (`rune/opencode-trajectoire`) : bouton **Trace** dans l’en-tête de
  session et panneau latéral **Trajectoire**, rafraîchi automatiquement.

## Installation locale

```sh
pnpm install && pnpm build
node scripts/install-local.mjs --reload /chemin/du/projet   # --profile, --config
```

Le script recharge le service OpenCode pour les dossiers passés à `--reload` (le dossier
courant par défaut) : redémarrer Rune seul ne recharge pas les plugins serveur. Activez
ensuite « OpenCode Trajectoire » dans Rune.

## Développement

`pnpm verify` lance Biome, TypeScript, Vitest et le build. Les tests sont déterministes
(horloge fixe, scénario fictif `tests/fixtures/scenario.ts`) :

- `tests/trajectory.test.ts` : le réducteur d’événements et la capture du texte intégral ;
- `tests/plugin.test.ts` : le plugin serveur avec un faux contexte OpenCode (bus, hooks,
  RPC, persistance et rechargement) ;
- `tests/rune-panel.test.ts` : le vrai `init.js` chargé avec des services Rune simulés —
  zoom, défilement, molette, pincement, glisser, tape et double tape, clavier, survol lié,
  fenêtre de détail — et instantanés de l’arbre d’interface ;
- `tests/visual/` : rendu HTML dans Chromium headless, comparaison pixel par pixel avec
  `tests/visual/baselines/` (`pnpm test:visual:update` pour régénérer) et contrôle
  qu’aucun élément ne déborde de sa zone de 260 à 440 px ;
- `tests/live/` : rendu d’une vraie session (`LIVE_SESSION=ses_… LIVE_DIRECTORY=/chemin
  pnpm test:live`), écrit dans `test-results/` qui n’est pas versionné.

Captures du README : `DOCS=1 pnpm vitest run tests/visual/docs.visual.test.ts`
(scénario fictif uniquement).

## Licence

MIT
