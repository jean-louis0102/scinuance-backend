#!/bin/bash

echo "🚀 DÉBUT DU DÉPLOIEMENT VERS LA PRODUCTION (wlrymged...)"
echo "--------------------------------------------------------"

# 1. Synchronisation de la Base de données
echo "🔗 1/3 Liaison avec le projet de Production..."
npx supabase link --project-ref wlrymgedvbxtbunujdpa

echo "📦 2/3 Poussée des nouvelles tables/colonnes vers la Prod..."
# Le flag --include-all permet d'ignorer les conflits d'historique 
# et de ne pousser que ce qui est nouveau localement.
npx supabase db push --include-all --yes

# 2. Déploiement des Edge Functions
echo "⚡ 3/3 Déploiement du code Backend..."
npx supabase functions deploy chat-with-publications --project-ref wlrymgedvbxtbunujdpa --no-verify-jwt
npx supabase functions deploy get-publication-stats --project-ref wlrymgedvbxtbunujdpa --no-verify-jwt
npx supabase functions deploy notify-admin --project-ref wlrymgedvbxtbunujdpa --no-verify-jwt
npx supabase functions deploy process-question --project-ref wlrymgedvbxtbunujdpa --no-verify-jwt
npx supabase functions deploy refine-question --project-ref wlrymgedvbxtbunujdpa --no-verify-jwt
npx supabase functions deploy search-papers --project-ref wlrymgedvbxtbunujdpa --no-verify-jwt

echo "--------------------------------------------------------"
echo "✅ DÉPLOIEMENT BACKEND PROD TERMINÉ AVEC SUCCÈS !"