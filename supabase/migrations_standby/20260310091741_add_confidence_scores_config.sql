-- Migration: add_confidence_scores_config
-- Description: Ajout des variables et listes de référence pour le calcul du score de confiance multidimensionnel.

INSERT INTO public.ai_config (id, key, value, description, created_at, updated_at)
VALUES 
  (gen_random_uuid(), 'confidence_dynamic_growth_ratio', '1.2', 'Ratio minimum (ex: 1.2) pour considerer la dynamique de publication en croissance.', now(), now()),
  (gen_random_uuid(), 'confidence_dynamic_decline_ratio', '0.8', 'Ratio maximum (ex: 0.8) pour considerer la dynamique de publication en declin.', now(), now()),
  (gen_random_uuid(), 'confidence_geo_high_threshold', '10', 'Nombre minimum de pays pour une diversite geographique elevee.', now(), now()),
  (gen_random_uuid(), 'confidence_geo_medium_threshold', '5', 'Nombre minimum de pays pour une diversite geographique moyenne.', now(), now()),
  (gen_random_uuid(), 'trusted_institutions_list', '["Harvard", "CNRS", "Max Planck", "Oxford", "MIT", "Stanford", "Cambridge", "INSERM", "Johns Hopkins", "UCL"]', 'Liste (JSON Array) des institutions academiques reconnues pour le score de confiance.', now(), now()),
  (gen_random_uuid(), 'public_funders_list', '["NIH", "NSF", "European Commission", "Wellcome Trust", "CNRS", "ANR", "MRC", "DFG", "CIHR", "NHMRC"]', 'Liste (JSON Array) des organismes de financement publics ou independants reconnus.', now(), now());