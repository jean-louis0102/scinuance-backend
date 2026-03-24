import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts';
import { SearchFactory } from '../_shared/search-factory.ts'; // On importe le bouclier !

Deno.serve(async (req) => {
  // 1. Gestion CORS standardisée
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // 2. Lecture du body et Auth
    const body = await req.json();
    const { keywords, count = 10, startYear, endYear, mode } = body;
    const isGuest = body?.isGuest === true;

    // Connexion Labo / Live
    const supabaseUrl = Deno.env.get('REMOTE_SUPABASE_URL') ?? Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseKey = Deno.env.get('REMOTE_SUPABASE_SERVICE_ROLE_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    const supabaseAdmin = createClient(supabaseUrl, supabaseKey);

    // Vérification Auth (Sécurité Supabase Stricte)
    const authHeader = req.headers.get('Authorization');
    let userId: string | null = null;
    if (!isGuest) {
        if (!authHeader) throw new Error('No authorization header provided');
        const token = authHeader.replace('Bearer ', '');
        const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(token);
        if (authError || !user) throw new Error('Unauthorized');
        userId = user.id;
    }

    // 3. Nettoyage des paramètres
    
    // Validation
    if (!keywords || (Array.isArray(keywords) && keywords.length === 0)) {
      return new Response(
        JSON.stringify({ success: true, publications: [], total: 0 }), 
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Nettoyage de la requête
    const rawQuery = Array.isArray(keywords) ? keywords.join(' ') : keywords;
    const cleanQuery = rawQuery.replace(/[^\w\s\-\.\u00C0-\u017F]/gi, '').trim();

    console.log(`🔎 [search-papers] Requête: "${cleanQuery}" (Date: ${startYear || '*'}-${endYear || '*'})`);

    // Lecture de ai_config pour le tri configurable
    const { data: configData } = await supabaseAdmin.from('ai_config').select('key, value');
    const config = new Map(configData?.map((row: any) => [row.key, row.value]) || []);

    const isExpert = mode === 'expert';
    const validSortValues = ['citations', 'year', 'hybrid', 'relevance'];
    const rawSortBy = isExpert
      ? (config.get('expert_sort_by') || 'hybrid')
      : (config.get('standard_sort_by') || 'year');
    const sortBy = (validSortValues.includes(rawSortBy) ? rawSortBy : (isExpert ? 'hybrid' : 'relevance')) as 'citations' | 'year' | 'hybrid' | 'relevance';

    const citationWeight = isExpert ? (parseFloat(config.get('expert_citation_weight') || '0.6') || 0.6) : 0.6;
    const recencyWeight  = isExpert ? (parseFloat(config.get('expert_recency_weight')  || '0.4') || 0.4) : 0.4;

    console.log(`📊 [search-papers] mode=${mode || 'standard'} sortBy=${sortBy} citW=${citationWeight} recW=${recencyWeight}`);

    // ==========================================
    // 4. DÉLÉGATION À LA SEARCH FACTORY
    // ==========================================
    const result = await SearchFactory.searchPapers(
        cleanQuery,
        count,
        startYear,
        endYear,
        supabaseAdmin,
        userId,
        sortBy,
        citationWeight,
        recencyWeight,
        Array.isArray(keywords) ? keywords : [keywords]
    );

    // 5. Retour des données au Frontend
    return new Response(
      JSON.stringify({ 
        success: true,
        total: result.total,
        publications: result.publications,
        sourceUsed: result.sourceUsed, // On indique au frontend qui a vraiment répondu !
        query: cleanQuery
      }), 
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error: any) {
    console.error('❌ Erreur search-papers:', error.message);
    // On renvoie un status 200 pour que le frontend affiche le toast avec le message traduit
    return new Response(
      JSON.stringify({ success: false, error: error.message || 'Unknown error' }), 
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});