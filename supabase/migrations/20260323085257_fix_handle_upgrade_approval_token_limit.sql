-- ============================================================
-- Fix : handle_upgrade_approval ne mettait pas à jour
-- token_limit_monthly lors de l'approbation d'un upgrade.
-- La fonction récupère désormais max_tokens depuis tier_quotas
-- et met à jour les deux colonnes simultanément.
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_upgrade_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_max_tokens bigint;
BEGIN
  IF NEW.status = 'approved' AND (OLD.status IS NULL OR OLD.status != 'approved') THEN

    -- Récupérer le quota du nouveau tier
    SELECT max_tokens INTO v_max_tokens
    FROM public.tier_quotas
    WHERE tier_id = NEW.requested_tier;

    -- Mettre à jour subscription_tier ET token_limit_monthly
    UPDATE public.profiles
    SET
      subscription_tier   = NEW.requested_tier,
      token_limit_monthly = COALESCE(v_max_tokens, token_limit_monthly)
    WHERE id = NEW.user_id;

  END IF;
  RETURN NEW;
END;
$$;
