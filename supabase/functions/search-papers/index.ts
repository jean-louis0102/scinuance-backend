import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  // 1. Gestion CORS standardisée
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // 2. Vérification Auth (Sécurité Supabase)
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) throw new Error('No authorization header provided');

    // On vérifie que le token est valide
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser();
    if (authError || !user) throw new Error('Unauthorized');

    // 3. Récupération et Nettoyage des paramètres
    const { keywords, count = 10, startYear, endYear } = await req.json();
    
    // Validation
    if (!keywords || (Array.isArray(keywords) && keywords.length === 0)) {
      // Si vide, on renvoie un tableau vide proprement plutôt que de planter
      return new Response(
        JSON.stringify({ success: true, publications: [], total: 0 }), 
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Construction de la requête
    // On accepte soit un tableau de mots-clés (venant de process-question), soit une string
    const rawQuery = Array.isArray(keywords) ? keywords.join(' ') : keywords;
    
    // Nettoyage DOUX (On garde les accents pour le Français, mais on vire les caractères spéciaux dangereux)
    // \w attrape [a-zA-Z0-9_]. On ajoute \u00C0-\u017F pour les accents latins.
    const cleanQuery = rawQuery.replace(/[^\w\s\-\.\u00C0-\u017F]/gi, '').trim();

    console.log(`🔎 Recherche Semantic Scholar: "${cleanQuery}" (Date: ${startYear || '*'}-${endYear || '*'})`);

    // 4. Construction URL Semantic Scholar
    let yearFilter = '';
    if (startYear || endYear) {
      const start = startYear || '';
      const end = endYear || '';
      yearFilter = `&year=${start}-${end}`;
    }

    // Champs demandés (Optimisés)
    const fields = 'paperId,title,authors,year,abstract,citationCount,influentialCitationCount,publicationDate,externalIds,venue,fieldsOfStudy,s2FieldsOfStudy,tldr,isOpenAccess,openAccessPdf';
    const apiUrl = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(cleanQuery)}&limit=${count}${yearFilter}&fields=${fields}`;
    
    // Headers pour Semantic Scholar
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const s2ApiKey = Deno.env.get('SEMANTIC_SCHOLAR_API_KEY');
    if (s2ApiKey) headers['x-api-key'] = s2ApiKey;

    // 5. Appel API Externe
    const response = await fetch(apiUrl, { headers });

    if (!response.ok) {
      // Gestion fine des erreurs (Rate Limit, etc.)
      const errorText = await response.text();
      console.error(`Erreur SemanticScholar (${response.status}):`, errorText);
      
      // Si erreur 429 (Too Many Requests), on le dit clairement
      if (response.status === 429) {
        throw new Error("Trop de requêtes vers Semantic Scholar. Réessayez dans une minute.");
      }
      throw new Error(`Erreur API Recherche: ${response.status}`);
    }

    const data = await response.json();
    
    // 6. Transformation des données (Mapping)
    // On garde ta logique exacte car elle est adaptée à ton Frontend
    const publications = (data.data || []).map((paper: any) => {
      const citationCount = paper.citationCount || 0;
      const influentialCitationCount = paper.influentialCitationCount || 0;
      const influenceScore = citationCount > 0 ? (influentialCitationCount / citationCount) : 0;

      // Logique de récupération du résumé
      const tldr = paper.tldr?.text || null;
      const abstract = paper.abstract || null;
      
      // Organisation
      const organisation = paper.venue || paper.s2FieldsOfStudy?.[0]?.category || paper.fieldsOfStudy?.[0] || 'Unknown';

      return {
        title: paper.title || 'Untitled',
        abstract: abstract || 'No abstract available',
        tldr: tldr,
        year: paper.year || 0,
        authors: (paper.authors || []).map((a: any) => a.name).slice(0, 5),
        organisation: organisation,
        doi: paper.externalIds?.DOI || paper.paperId || '',
        link: paper.externalIds?.DOI 
          ? `https://doi.org/${paper.externalIds.DOI}`
          : `https://www.semanticscholar.org/paper/${paper.paperId}`,
        citationCount,
        influentialCitationCount,
        influenceScore: parseFloat(influenceScore.toFixed(2)),
        publicationDate: paper.publicationDate || '',
        isOpenAccess: paper.isOpenAccess || false,
        openAccessPdfUrl: paper.openAccessPdf?.url || null,
        pdfLink: paper.openAccessPdf?.url || null
      };
    });

    return new Response(
      JSON.stringify({ 
        success: true,
        total: data.total || 0,
        publications,
        query: cleanQuery
      }), 
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('❌ Erreur search-papers:', error);
    return new Response(
      JSON.stringify({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }), 
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});