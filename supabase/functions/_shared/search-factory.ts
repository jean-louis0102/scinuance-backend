const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class SearchFactory {
  /**
   * Reconstruit un résumé lisible à partir de l'index inversé d'OpenAlex
   */
  private static reconstructAbstract(invertedIndex: Record<string, number[]> | null): string | null {
    if (!invertedIndex) return null;
    let maxPos = 0;
    for (const positions of Object.values(invertedIndex)) {
      for (const pos of positions) {
        if (pos > maxPos) maxPos = pos;
      }
    }
    const words = new Array(maxPos + 1).fill('');
    for (const [word, positions] of Object.entries(invertedIndex)) {
      for (const pos of positions) {
        words[pos] = word;
      }
    }
    return words.join(' ').replace(/\s+/g, ' ').trim();
  }

  /**
   * NOUVEAU : Méthode dédiée aux statistiques avec exécution parallèle S2 & OpenAlex
   */
  static async getCoverageStats(query: string, startYear: number, endYear: number, userId: string | null, supabase: any) {
    const s2Url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(query)}&limit=100&year=${startYear}-${endYear}&fields=paperId,year`;
    const mailto = Deno.env.get('ADMIN_EMAIL') || 'admin@scinuance.com';
    const baseOaUrl = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&filter=publication_year:${startYear}-${endYear}&mailto=${mailto}`;

    console.log(`🔍 [SearchFactory] Lancement parallèle S2 (Base) et OpenAlex (Géo/Institutions)...`);
    const startTime = Date.now();

    // Lancement parallèle pour ne pas bloquer l'UX
    const results = await Promise.allSettled([
      fetch(s2Url, { headers: { 'x-api-key': Deno.env.get('SEMANTIC_SCHOLAR_API_KEY') || '' } }),
      fetch(`${baseOaUrl}&group_by=authorships.institutions.country_code`),
      fetch(`${baseOaUrl}&group_by=authorships.institutions.id`),
      fetch(`${baseOaUrl}&group_by=publication_year`),
      fetch(`${baseOaUrl}&group_by=awards.funder_id`)// 💰 NOUVEAU : Les financeurs
    ]);

    const s2Res = results[0].status === 'fulfilled' ? results[0].value : null;
    const oaCountriesRes = results[1].status === 'fulfilled' ? results[1].value : null;
    const oaInstRes = results[2].status === 'fulfilled' ? results[2].value : null;
    const oaYearsRes = results[3].status === 'fulfilled' ? results[3].value : null;
    const oaFundersRes = results[4].status === 'fulfilled' ? results[4].value : null; // NOUVEAU

    let finalTotal = 0;
    let finalYears: any[] = [];
    let finalCountries = null;
    let finalInstitutions = null;
    let finalFunders = null; // NOUVEAU
    let primarySource = 'semantic-scholar';

    // --- 1. GESTION DES LOGS ADMIN (Renseigne le Dashboard en temps réel) ---
    const s2Status = (s2Res && s2Res.ok) ? 'success' : 'error';
    const s2ErrorMsg = (s2Res && !s2Res.ok) ? `ERR_API_SEARCH_${s2Res.status}` : (s2Res ? null : 'ERR_NETWORK_FAILURE');
    await supabase.from('source_usage_logs').insert({
        user_id: userId, source_name: 'semantic-scholar', action_type: 'get_stats',
        response_time_ms: Date.now() - startTime, status: s2Status, error_message: s2ErrorMsg
    });

    const oaStatus = (oaCountriesRes && oaCountriesRes.ok) ? 'success' : 'error';
    await supabase.from('source_usage_logs').insert({
        user_id: userId, source_name: 'openalex', action_type: 'get_stats',
        response_time_ms: Date.now() - startTime, status: oaStatus, error_message: oaStatus === 'error' ? 'ERR_OA_UNAVAILABLE' : null
    });

    // --- 2. TRAITEMENT DES DONNÉES (Fusion S2 & OpenAlex) ---
    // On pré-calcule les VRAIES années via OpenAlex (car S2 ne lit que le top 100)
    let oaTrueYears: any[] | null = null;
    let oaTrueTotal = 0;
    if (oaYearsRes && oaYearsRes.ok) {
        const oaYearsData = await oaYearsRes.json();
        oaTrueTotal = oaYearsData.meta?.count || 0;
        const oaYearDict = Object.fromEntries((oaYearsData.group_by || []).map((g: any) => [g.key, g.count]));
        oaTrueYears = [];
        for (let y = startYear; y <= endYear; y++) {
            oaTrueYears.push({ year: y, count: oaYearDict[y.toString()] || 0 });
        }
    }

    if (s2Res && s2Res.ok) {
      const s2Data = await s2Res.json();
      finalTotal = s2Data.total || 0; // On garde le total de S2 comme référence

      // CORRECTION : On force l'utilisation des vraies années agrégées par OpenAlex
      if (oaTrueYears) {
          finalYears = oaTrueYears;
      } else {
          // Fallback extrême : si OA a planté sur les années, on compte le top 100 de S2
          const yearStats: { [key: string]: number } = {};
          (s2Data.data || []).forEach((p: any) => { if (p.year) yearStats[p.year] = (yearStats[p.year] || 0) + 1; });
          for (let y = startYear; y <= endYear; y++) {
            finalYears.push({ year: y, count: yearStats[y.toString()] || 0 });
          }
      }
    } 
    // FALLBACK : Si S2 est down, OpenAlex prend tout en charge
    else if (oaTrueYears) {
      console.warn(`⚠️ [SearchFactory] S2 indisponible, OpenAlex prend le relais pour les volumes.`);
      primarySource = 'openalex';
      finalTotal = oaTrueTotal;
      finalYears = oaTrueYears;
    } else {
      throw new Error("ERR_SOURCES_UNAVAILABLE");
    }

    // --- 3. TRAITEMENT OPENALEX (Géo et Institutions systématiques) ---
    if (oaCountriesRes && oaCountriesRes.ok) {
      const oaCountriesData = await oaCountriesRes.json();
      finalCountries = (oaCountriesData.group_by || [])
        .filter((g: any) => g.key !== "unknown" && g.key != null)
        .slice(0, 10)
        .map((g: any) => ({ 
            country: g.key.replace('https://openalex.org/countries/', ''), 
            count: g.count 
        }));
    }

    if (oaInstRes && oaInstRes.ok) {
      const oaInstData = await oaInstRes.json();
      finalInstitutions = (oaInstData.group_by || [])
        .filter((g: any) => g.key !== "unknown" && g.key != null)
        .slice(0, 10)
        .map((g: any) => ({ 
            institution: g.key_display_name, // CORRECTION ICI : On récupère le nom d'affichage
            count: g.count 
        }));
    }

    // 💰 Formatage du Top 10 Financeurs avec Résolution des Noms (Contournement du bug OpenAlex)
    if (oaFundersRes && oaFundersRes.ok) {
      const oaFundersData = await oaFundersRes.json();
      const rawFunders = (oaFundersData.group_by || [])
        .filter((g: any) => g.key !== "unknown" && g.key != null)
        .slice(0, 10);

      if (rawFunders.length > 0) {
          // 1. On extrait les IDs purs (ex: "F4320321001")
          const funderIds = rawFunders.map((g: any) => g.key.replace('https://openalex.org/', ''));
          const fundersUrl = `https://api.openalex.org/funders?filter=openalex:${funderIds.join('|')}`;
          
          try {
              // 2. Appel réseau ultra-rapide pour traduire les IDs
              const namesRes = await fetch(fundersUrl);
              const namesData = await namesRes.json();
              
              // 3. Création du dictionnaire { "F4320321001": "National Science Foundation" }
              const nameMap: Record<string, string> = {};
              if (namesData.results) {
                  namesData.results.forEach((f: any) => {
                      const id = f.id.replace('https://openalex.org/', '');
                      nameMap[id] = f.display_name;
                  });
              }

              // 4. Mapping final propre
              finalFunders = rawFunders.map((g: any) => {
                  const cleanId = g.key.replace('https://openalex.org/', '');
                  return {
                      funder: nameMap[cleanId] || cleanId, // Fallback sur l'ID pur si le nom n'est pas trouvé
                      count: g.count
                  };
              });
          } catch (e) {
              // Fallback d'urgence en cas de crash du resolver
              finalFunders = rawFunders.map((g: any) => ({ 
                  funder: g.key.replace('https://openalex.org/', ''), 
                  count: g.count 
              }));
          }
      } else {
          finalFunders = [];
      }
    }

    return {
      totalPublications: finalTotal,
      yearDistribution: finalYears,
      countryDistribution: finalCountries,
      topInstitutions: finalInstitutions,
      topFunders: finalFunders, // 💰 NOUVELLE DONNÉE !
      source: primarySource
    };
  }

  /**
   * Moteur de recherche d'articles détaillés avec Smart Failover (S2 -> OpenAlex)
   */
  static async searchPapers(
    query: string,
    limit: number,
    startYear: number | null,
    endYear: number | null,
    supabase: any,
    userId: string | null,
    sortBy: 'citations' | 'year' | 'hybrid' | 'relevance' = 'relevance',
    citationWeight: number = 0.6,
    recencyWeight: number = 0.4,
    keywords?: string[]
  ) {
    let s2ErrorCode = null;
    let s2ResponseTime = 0;
    const startTimeS2 = Date.now();

    try {
      let yearFilter = '';
      if (startYear || endYear) {
        yearFilter = `&year=${startYear || ''}-${endYear || ''}`;
      }
      const fields = 'paperId,title,authors,year,abstract,citationCount,influentialCitationCount,publicationDate,externalIds,venue,journal,publicationVenue,fieldsOfStudy,s2FieldsOfStudy,tldr,isOpenAccess,openAccessPdf';
      const sortParam = sortBy === 'citations' ? '&sort=citationCount:desc' : '';

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const s2ApiKey = Deno.env.get('SEMANTIC_SCHOLAR_API_KEY');
      if (s2ApiKey) headers['x-api-key'] = s2ApiKey;

      // --- SONDAGE : Sélection automatique de la meilleure query ---
      const terms = keywords ?? query.split(/\s+/).filter(t => t.length > 0);
      let bestQuery = terms.slice(0, 2).join(' ') || query;
      try {
        const rawVariants = [
          terms.slice(0, 2).join(' '),
          terms.slice(0, 3).join(' '),
          terms.join(' '),
        ];
        const uniqueVariants = [...new Set(rawVariants)].filter(v => v.length > 0);

        const probeResults = await Promise.allSettled(
          uniqueVariants.map(v =>
            fetch(
              `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(v)}&limit=1&fields=paperId`,
              { headers }
            ).then(r => r.ok ? r.json() : Promise.reject(r.status))
          )
        );

        const probeData: Array<{ variant: string; total: number }> = [];
        for (let i = 0; i < uniqueVariants.length; i++) {
          const r = probeResults[i];
          if (r.status === 'fulfilled') {
            probeData.push({ variant: uniqueVariants[i], total: r.value?.total ?? 0 });
          }
        }

        const above200 = probeData.filter(d => d.total > 200);
        if (above200.length > 0) {
          const chosen = above200[0]; // la plus courte dépassant le seuil → maximise le volume
          bestQuery = chosen.variant;
          console.log(`[search-factory] Query sélectionnée: "${bestQuery}" (total S2: ${chosen.total})`);
        } else if (probeData.length > 0) {
          const chosen = probeData.reduce((a, b) => b.total > a.total ? b : a);
          bestQuery = chosen.variant;
          console.log(`[search-factory] Query sélectionnée: "${bestQuery}" (total S2: ${chosen.total})`);
        } else {
          console.warn('[search-factory] Sondage sans résultats, fallback slice(0,2)');
        }
      } catch (_) {
        console.warn('[search-factory] Sondage échoué, fallback slice(0,2)');
      }

      const apiUrl = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(bestQuery)}&limit=${limit}${yearFilter}${sortParam}&fields=${fields}`;

      console.log(`🔍 [SearchFactory] Tentative Semantic Scholar...`);
      const response = await fetch(apiUrl, { headers });
      s2ResponseTime = Date.now() - startTimeS2;

      if (!response.ok) {
        if (response.status === 429) throw new Error("ERR_S2_RATE_LIMIT");
        throw new Error(`ERR_API_SEARCH_${response.status}`);
      }

      const data = await response.json();
      
      await supabase.from('source_usage_logs').insert({
        user_id: userId, source_name: 'semantic-scholar', action_type: 'search',
        response_time_ms: s2ResponseTime, status: 'success', error_message: null
      });

      const publications = (data.data || []).map((paper: any) => {
        const citationCount = paper.citationCount || 0;
        const influentialCitationCount = paper.influentialCitationCount || 0;
        const influenceScore = citationCount > 0 ? (influentialCitationCount / citationCount) : 0;
        return {
          title: paper.title || 'Untitled',
          abstract: paper.abstract || 'No abstract available',
          tldr: paper.tldr?.text || null,
          year: paper.year || 0,
          authors: (paper.authors || []).map((a: any) => a.name).slice(0, 5),
          organisation: paper.venue || paper.s2FieldsOfStudy?.[0]?.category || paper.fieldsOfStudy?.[0] || 'Unknown',
          doi: paper.externalIds?.DOI || paper.paperId || '',
          link: paper.externalIds?.DOI ? `https://doi.org/${paper.externalIds.DOI}` : `https://www.semanticscholar.org/paper/${paper.paperId}`,
          citationCount, influentialCitationCount, influenceScore: parseFloat(influenceScore.toFixed(2)),
          publicationDate: paper.publicationDate || '', isOpenAccess: paper.isOpenAccess || false,
          openAccessPdfUrl: paper.openAccessPdf?.url || null, pdfLink: paper.openAccessPdf?.url || null,
          source: 'semantic-scholar',
          
          // --- NOUVELLES DONNÉES DE REVUE TRANSMISES AU FRONTEND ---
          venue: paper.venue || null,
          journal: paper.journal || null,
          publicationVenue: paper.publicationVenue || null
        };
      });

      let sortedPublications = publications;
      if (sortBy === 'year') {
        sortedPublications = [...publications].sort((a: any, b: any) => (b.year ?? 0) - (a.year ?? 0));
      } else if (sortBy === 'hybrid') {
        const maxCitations = Math.max(...publications.map((p: any) => p.citationCount), 0);
        const years = publications.map((p: any) => p.year).filter((y: number) => y > 0);
        const minYear = years.length > 0 ? Math.min(...years) : 0;
        const maxYear = years.length > 0 ? Math.max(...years) : 0;
        if (maxCitations === 0 || maxYear === minYear) {
          sortedPublications = [...publications].sort((a: any, b: any) => b.year - a.year);
          console.log(`[SearchFactory] Hybrid fallback → year (maxCit=${maxCitations}, range=${minYear}-${maxYear})`);
        } else {
          sortedPublications = [...publications].sort((a: any, b: any) => {
            const scoreA = (a.citationCount / maxCitations) * citationWeight
                         + ((a.year - minYear) / (maxYear - minYear)) * recencyWeight;
            const scoreB = (b.citationCount / maxCitations) * citationWeight
                         + ((b.year - minYear) / (maxYear - minYear)) * recencyWeight;
            return scoreB - scoreA;
          });
        }
      }
      // sortBy === 'citations' : déjà trié par S2 via &sort=citationCount:desc
      // sortBy === 'relevance' : S2 relevance order - no sort needed

      return { publications: sortedPublications, total: data.total || 0, sourceUsed: 'semantic-scholar' };

    } catch (error: any) {
      s2ErrorCode = error.message.startsWith("ERR_") ? error.message : "ERR_NETWORK_FAILURE";
      console.warn(`⚠️ [SearchFactory] Échec S2 (${s2ErrorCode}). Bascule vers OpenAlex...`);
      
      await supabase.from('source_usage_logs').insert({
        user_id: userId, source_name: 'semantic-scholar', action_type: 'search',
        response_time_ms: s2ResponseTime || (Date.now() - startTimeS2), status: 'error', error_message: s2ErrorCode
      });
    }

    const startTimeOA = Date.now();
    try {
      console.log(`🛡️ [SearchFactory] Tentative OpenAlex...`);
      let oaQuery = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${limit}&mailto=info@scinuance.com`;
      
      if (startYear || endYear) {
        oaQuery += `&filter=publication_year:${startYear || '1900'}-${endYear || new Date().getFullYear()}`;
      }

      const oaResponse = await fetch(oaQuery);
      const oaResponseTime = Date.now() - startTimeOA;

      if (!oaResponse.ok) throw new Error("ERR_OPENALEX_UNAVAILABLE");
      
      const oaData = await oaResponse.json();

      await supabase.from('source_usage_logs').insert({
        user_id: userId, source_name: 'openalex', action_type: 'search',
        response_time_ms: oaResponseTime, status: 'success', error_message: null
      });

      const publications = (oaData.results || []).map((work: any) => {
        const abstract = this.reconstructAbstract(work.abstract_inverted_index);
        const authors = (work.authorships || []).map((a: any) => a.author?.display_name).slice(0, 5);
        const doiStr = work.doi ? work.doi.replace('https://doi.org/', '') : '';
        
        return {
          title: work.title || 'Untitled',
          abstract: abstract || 'No abstract available',
          tldr: null, 
          year: work.publication_year || 0,
          authors: authors,
          organisation: work.primary_location?.source?.display_name || work.concepts?.[0]?.display_name || 'Unknown',
          doi: doiStr || work.id,
          link: work.doi || work.id,
          citationCount: work.cited_by_count || 0,
          influentialCitationCount: Math.round((work.cited_by_count || 0) * 0.1), 
          influenceScore: work.cited_by_count > 0 ? 0.1 : 0,
          publicationDate: work.publication_date || '',
          isOpenAccess: work.open_access?.is_oa || false,
          openAccessPdfUrl: work.open_access?.oa_url || null,
          pdfLink: work.open_access?.oa_url || null,
          source: 'openalex' 
        };
      });

      return { publications, total: oaData.meta?.count || 0, sourceUsed: 'openalex' };

    } catch (oaError: any) {
      console.error("❌ [SearchFactory] Crash total (S2 + OpenAlex)");
      
      await supabase.from('source_usage_logs').insert({
        user_id: userId, source_name: 'openalex', action_type: 'search',
        response_time_ms: Date.now() - startTimeOA, status: 'error', error_message: oaError.message
      });

      throw new Error(s2ErrorCode || "ERR_SOURCES_UNAVAILABLE");
    }
  }
}