-- Migration: add_domain_classifier_trigger
-- Adds automatic scientific domain classification to query_history

-- Step 1: Add domain column if not exists
ALTER TABLE public.query_history
  ADD COLUMN IF NOT EXISTS domain text;

-- Step 2: Classification function (ASJC-aligned nomenclature)
CREATE OR REPLACE FUNCTION classify_scientific_domain(keywords jsonb)
RETURNS text AS $$
DECLARE
  kw_text text;
BEGIN
  kw_text := lower(keywords::text);

  IF kw_text ~* 'neuron|synapse|dopamine|serotonin|melatonin|circadian|brain|neuroplasticity|alzheimer|parkinson|neurodegeneration|cortex|hippocampus|axon' THEN
    RETURN 'Neuroscience';
  ELSIF kw_text ~* 'cancer|tumor|diabetes|obesity|cardiovascular|blood|immune|vaccine|infection|virus|bacteria|antibiotic|surgery|clinical|disease|disorder|syndrome|patient|therapy|treatment' THEN
    RETURN 'Medicine';
  ELSIF kw_text ~* 'stress|anxiety|depression|behavior|trauma|adhd|autism|burnout|emotion|motivation|mental|psychiatric|cognition|personality|psychotherapy' THEN
    RETURN 'Psychology';
  ELSIF kw_text ~* 'diet|fasting|nutrition|protein|glucose|probiotic|omega|vitamin|fiber|calorie|microbiome|gut|food|nutrient|eating' THEN
    RETURN 'Nutrition';
  ELSIF kw_text ~* 'hormone|insulin|cortisol|testosterone|estrogen|thyroid|endocrine|receptor|pharmacokinetic|bioavailability|drug|medication|dose|clinical trial|therapeutic|pharmaceutical' THEN
    RETURN 'Pharmacology';
  ELSIF kw_text ~* 'gene|dna|rna|protein|mutation|genome|crispr|cell|molecular|chromosome|enzyme|amino acid|peptide|transcription|ribosome' THEN
    RETURN 'Biochemistry';
  ELSIF kw_text ~* 'microorganism|microbiology|fungus|pathogen|antibiotic resistance|microbiota|ecology|evolution|species|biodiversity|taxonomy|organism|population genetics' THEN
    RETURN 'Biology';
  ELSIF kw_text ~* 'co2|climate|pollution|pesticide|neonicotinoid|ecosystem|microplastic|ocean|soil|carbon|emission|atmosphere|deforestation|greenhouse|biodiversity loss' THEN
    RETURN 'Environmental Science';
  ELSIF kw_text ~* 'quantum|photon|gravity|relativity|thermodynamic|plasma|semiconductor|laser|superconductor|particle|dark matter|gravitational wave|cosmology|astrophysics' THEN
    RETURN 'Physics';
  ELSIF kw_text ~* 'reaction|molecule|compound|synthesis|catalyst|polymer|ion|bond|spectroscopy|oxidation|acid|base|solvent' THEN
    RETURN 'Chemistry';
  ELSIF kw_text ~* 'machine learning|artificial intelligence|neural network|deep learning|algorithm|data science|computer vision|nlp|robotics|cybersecurity|software' THEN
    RETURN 'Computer Science';
  ELSIF kw_text ~* 'electric vehicle|renewable|solar|wind energy|battery|hydrogen|nuclear|energy transition|material|alloy|composite|nanotechnology|semiconductor fabrication' THEN
    RETURN 'Engineering';
  ELSIF kw_text ~* 'statistics|model|probability|regression|simulation|theorem|calculus|algebra|differential' THEN
    RETURN 'Mathematics';
  ELSIF kw_text ~* 'economy|market|gdp|inflation|trade|finance|investment|poverty|inequality|labor|monetary' THEN
    RETURN 'Economics';
  ELSIF kw_text ~* 'society|social|culture|education|political|governance|law|policy|demography|urbanization|migration' THEN
    RETURN 'Social Sciences';
  ELSE
    RETURN 'other';
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- Step 3: Trigger function
CREATE OR REPLACE FUNCTION trigger_classify_domain()
RETURNS trigger AS $$
BEGIN
  IF NEW.keywords IS NOT NULL AND jsonb_array_length(NEW.keywords) > 0 THEN
    NEW.domain := classify_scientific_domain(NEW.keywords);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Step 4: Attach trigger to query_history
DROP TRIGGER IF EXISTS set_domain_on_insert ON query_history;
CREATE TRIGGER set_domain_on_insert
  BEFORE INSERT ON query_history
  FOR EACH ROW
  EXECUTE FUNCTION trigger_classify_domain();
