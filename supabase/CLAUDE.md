# CLAUDE.md — Scinuance Backend

Ce fichier définit le contexte, les règles et le workflow pour toute intervention
de Claude Code sur ce projet. À lire intégralement avant toute action.

---

## 1. Profil du projet

Application **Scinuance AI** — architecture hybride, sécurisée, en miroir.

- **Frontend** : No-Code via Lovable + GitHub + Vercel (hors périmètre Claude Code)
- **Backend** : Supabase (Edge Functions TypeScript) + Mirror Architecture Labo/Live
- **Repo backend** : `scinuance-backend`

---

## 2. Environnements Supabase

| Environnement | Nom projet         | Project ID               | Usage            |
|---------------|--------------------|--------------------------|------------------|
| **Labo**      | Scinuance-Labo     | `lawbohchctcdidfadhak`   | Test / Preprod   |
| **Live**      | scinuance-ai       | `wlrymgedvbxtbunujdpa`   | Production       |

---

## 3. Edge Functions

Les 7 fonctions déployées :

- `chat-with-publications`
- `get-publication-stats`
- `health-check`
- `notify-admin`
- `process-question`
- `refine-question`
- `search-papers`

Toutes sont déployées avec `--no-verify-jwt` (voir règle d'or).

---

## 4. Structure du projet

```
scinuance-backend/
├── supabase/
│   ├── functions/
│   │   ├── _shared/
│   │   │   ├── adapters/
│   │   │   │   ├── anthropic-adapter.ts
│   │   │   │   ├── gemini-adapter.ts
│   │   │   │   ├── openai-adapter.ts
│   │   │   │   └── universal-adapter.ts
│   │   │   ├── cors.ts
│   │   │   ├── llm-factory.ts  ← POINT D'ENTRÉE OBLIGATOIRE pour tout appel LLM
│   │   │   └── search-factory.ts
│   │   ├── chat-with-publications/index.ts
│   │   ├── get-publication-stats/index.ts
│   │   ├── health-check/index.ts
│   │   ├── notify-admin/index.ts
│   │   ├── process-question/index.ts
│   │   ├── refine-question/index.ts
│   │   ├── search-papers/index.ts
│   │   └── snippets/           ← archives, ne pas déployer
│   ├── migrations/             ← migrations actives
│   ├── migrations_standby/     ← migrations en attente, ne pas pousser sans vérification
│   └── database.types.ts
├── deploy-live.sh
├── ma_structure_prod.sql       ← référence schéma, ne pas modifier
└── CLAUDE.md
```

---

## 5. Workflow obligatoire (dans cet ordre strict)

### Étape 1 — Développement local
```bash
# Modifier le code dans supabase/functions/<nom_fonction>/index.ts
# Créer une migration si changement de schéma BDD :
npx supabase migration new <nom_descriptif>
# → crée le fichier dans supabase/migrations/
```

### Étape 2 — Test local (OBLIGATOIRE avant tout déploiement)
```bash
supabase functions serve
# Tester via curl ou script de test
# Ne pas passer à l'étape suivante si erreur
```

### Étape 3 — Déploiement Labo (preprod)
```bash
supabase link --project-ref lawbohchctcdidfadhak
supabase db push
supabase functions deploy <nom_fonction> --no-verify-jwt
```

### Étape 4 — Validation manuelle
→ L'utilisateur valide sur scinuance-v2.vercel.app
→ Claude Code attend confirmation explicite avant toute action sur le Live

### Étape 5 — Déploiement Live (⚠️ CONFIRMATION OBLIGATOIRE)
```bash
# NE JAMAIS exécuter sans avoir reçu un "go prod" explicite de l'utilisateur
./deploy-live.sh
```

---

## 6. Règles d'or (non négociables)

### Back — Local First
Interdiction de déployer sans validation locale préalable via `functions serve`.
Toujours tester en local avant de pousser sur le Labo.

### Architecture en Miroir
Labo et Live sont des projets Supabase séparés et indépendants.
Toute modification de schéma BDD **doit** passer par un fichier de migration SQL.
Jamais de modification directe dans le dashboard Supabase.

### No-Verify-JWT
Toutes les Edge Functions sont déployées avec `--no-verify-jwt`.
L'authentification est gérée dans le code via `auth.getUser()`.

### Typage strict
Les variables numériques doivent être castées (`parseInt`, `parseFloat`) avant envoi
pour éviter les erreurs 500 silencieuses.

### Résolution des conflits de migration
En cas d'erreur de version lors d'un `db push` :
```bash
supabase migration repair --status reverted <ID_MIGRATION>
```

---

## 7. Règles critiques de non-régression

### A) Interdiction de dégrader
Ne **jamais** supprimer ou commenter une fonction existante (logs, FinOps, synthèse)
pour résoudre un bug. Trouver une autre approche.

### B) Audit obligatoire après chaque modification
Après chaque correction ou modification de code, produire **systématiquement** :

```
✅ Ce qui a été réparé
⚠️  Ce qui a été modifié / optimisé
❌ Ce qui a été retiré
```

### C) Respect de la LLMFactory
Toute logique d'appel LLM **doit** passer par `supabase/functions/_shared/llm-factory.ts`.
Ne jamais appeler un provider LLM (Anthropic, Gemini, OpenAI) directement.
La LLMFactory gère le Smart Failover et le traçage des tokens.

---

## 8. Ce que Claude Code peut faire sans demander confirmation

- ✅ Créer des fichiers de migration (`npx supabase migration new`)
- ✅ Lancer `supabase functions serve` pour tester en local
- ✅ Produire le rapport ✅/⚠️/❌ après chaque modification
- ✅ Lire, analyser et modifier les fichiers TypeScript des fonctions
- ✅ Déployer sur le **Labo** après validation locale

## 9. Ce qui nécessite une confirmation explicite de l'utilisateur

- ⛔ Exécuter `./deploy-live.sh` → attendre "go prod"
- ⛔ Modifier `llm-factory.ts` → expliquer l'impact avant d'agir
- ⛔ Supprimer un fichier de migration existant
- ⛔ Modifier les variables d'environnement ou secrets

---

## 10. Commandes de référence rapide

```bash
# Lier un projet
supabase link --project-ref <PROJECT_ID>

# Nouvelle migration
npx supabase migration new <nom>

# Test local
supabase functions serve

# Push BDD vers Labo
supabase db push

# Déployer une fonction sur Labo
supabase functions deploy <nom> --no-verify-jwt

# Déployer toutes les fonctions sur Live (confirmation requise)
./supabase/deploy-live.sh

# Réparer l'historique des migrations
supabase migration repair --status reverted <ID>
```

---

## 11. Règles supplémentaires

### Interdiction de modifier ai_config via migration SQL
Ne **jamais** créer de migration SQL contenant un `UPDATE ai_config` — les valeurs de prompts sont gérées exclusivement via l'Admin UI Scinuance.

### Chemin local du repo
Le chemin local de ce repo est `~/Documents/Scinuance/Systeme-Information/scinuance-backend/`.

### Règle 8 — Synchronisation des prompts après déploiement Live
Après tout déploiement Live, synchroniser manuellement les prompts modifiés en Labo vers Live via l'Admin UI Live. Un déploiement n'est pas complet sans cette étape.
