# OpenCode Trajectoire

Visibilité et observabilité des actions de l’IA dans OpenCode, dans l’esprit de Langfuse
et du harness DeepSeek, avec le style du panneau Contexte et d’[opencode-quota](../opencode-quota).

- **Plugin serveur** (`src/`) : écoute le bus d’événements OpenCode V2 et construit pour chaque
  session une trajectoire — étapes du modèle, appels d’outils, réflexion, permissions, skills,
  sous-agents, compactions, nouvels essais — avec durées, tokens, coût et erreurs.
  Aucune requête au modèle, rien n’est ajouté au contexte. Les traces sont gardées dans
  `~/.local/share/opencode-trajectoire/traces/` (ou `$OPENCODE_TRAJECTOIRE_DIR`), avec des aperçus
  tronqués à 140 caractères.
- **Panneau Rune** (`rune/opencode-trajectoire`) : bouton **Trace** dans l’en-tête de session et
  panneau **Trajectoire**, inspiré de la vue Trajectory de DeepSeek Harness :
  - registre groupé par **tour** (titre = demande de l’utilisateur), séparateurs **Requête #n**
    (modèle, tokens, durée), colonne de rôle en toutes lettres (UTILISATEUR, RÉFLEXION, OUTIL,
    PERMISSION, SOUS-AGENT, RÉPONSE) ;
  - sous-agents imbriqués sous l’appel qui les lance, dépliables pour voir leurs propres actions ;
  - **vue d’ensemble** cliquable (un bloc par action, largeur égale ou durées réelles) ;
  - **inspecteur** sous l’action choisie : statut, tour, début, durée, tokens, coût, erreur,
    entrée et sortie, avec navigation Précédent / Suivant ;
  - filtres Tout / Outils / Erreurs / Sous-agents, repli des tours ;
  - accessibilité : statut toujours écrit (✓ Réussi, ✕ Erreur…), chaque élément interactif a
    un libellé et est focusable, texte de 10 px minimum, invites et réponses non tronquées.

## Installation locale

```sh
pnpm install && pnpm build
node scripts/install-local.mjs --reload /chemin/du/projet   # --profile, --config
```

Le script recharge le service OpenCode pour les dossiers passés à `--reload` (le dossier courant
par défaut) : redémarrer Rune seul ne recharge pas les plugins serveur. Activez ensuite
« OpenCode Trajectoire » dans Rune.

Vérification sur le service réel : `LIVE_SESSION=ses_… LIVE_DIRECTORY=/chemin pnpm test:live`
appelle le vrai RPC et rend la vraie trajectoire dans `test-results/live/`.

## Développement

`pnpm verify` lance Biome, TypeScript, Vitest et le build. Tous les tests sont déterministes
(horloge fixe, scénario d’événements figé dans `tests/fixtures/scenario.ts`) :

- `tests/trajectory.test.ts` : le réducteur d’événements ;
- `tests/plugin.test.ts` : le plugin serveur avec un faux contexte OpenCode (bus, hook d’outil,
  RPC, persistance et rechargement) ;
- `tests/rune-panel.test.ts` : le vrai `init.js` Rune chargé avec des services simulés
  (bouton d’en-tête, panneau, cascade, dépliage, rafraîchissement, états vide et RPC en panne)
  et des instantanés de l’arbre d’interface en sombre/clair, 440/340 px ;
- `tests/visual/` : rendu de l’arbre en HTML dans Chromium headless et comparaison pixel par
  pixel avec `tests/visual/baselines/` (`pnpm test:visual:update` pour régénérer ; ignoré si
  aucun Chromium headless n’est trouvé, sinon `TRAJECTOIRE_CHROMIUM=/chemin`). Les rendus et
  diffs sont écrits dans `test-results/visual/`.
