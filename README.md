# OpenCode Trajectoire

Visibilité et observabilité des actions de l’IA dans OpenCode, dans l’esprit de Langfuse
et du harness DeepSeek, avec le style du panneau Contexte et d’[opencode-quota](../opencode-quota).

- **Plugin serveur** (`src/`) : écoute le bus d’événements OpenCode V2 et construit pour chaque
  session une trajectoire — étapes du modèle, appels d’outils, réflexion, permissions, skills,
  sous-agents, compactions, nouvels essais — avec durées, tokens, coût et erreurs.
  Aucune requête au modèle, rien n’est ajouté au contexte. Les traces sont gardées dans
  `~/.local/share/opencode-trajectoire/traces/` (ou `$OPENCODE_TRAJECTOIRE_DIR`), avec des aperçus
  tronqués à 140 caractères.
- **Panneau Rune** (`rune/opencode-trajectoire`) : bouton **Trace** à côté de Contexte dans
  l’en-tête de session, et panneau latéral **Trajectoire** :
  - résumé (durée, étapes, outils, erreurs, tokens, coût) ;
  - barre de composition du temps par catégorie (palette partagée avec Contexte) ;
  - chronologie en cascade façon Langfuse, groupée par étape ; un clic déplie le détail,
    l’erreur et les tokens ;
  - liste des sous-agents.

## Installation locale

```sh
pnpm install && pnpm build
node scripts/install-local.mjs            # --profile <dossier Rune> --config <opencode.jsonc>
```

Redémarrez OpenCode et Rune, puis activez « OpenCode Trajectoire ».

## Développement

`pnpm verify` lance Biome, TypeScript, Vitest et le build.
