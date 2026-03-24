-- ============================================================
-- BLOC 1 — Trigger de mise à jour en temps réel
-- À chaque INSERT dans ai_usage_logs avec user_id non null,
-- incrémenter profiles.tokens_used_current_month.
-- ============================================================

CREATE OR REPLACE FUNCTION handle_new_usage_log()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    UPDATE profiles
    SET tokens_used_current_month = tokens_used_current_month + NEW.tokens_total
    WHERE id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_usage_log_insert
  AFTER INSERT ON ai_usage_logs
  FOR EACH ROW
  EXECUTE FUNCTION handle_new_usage_log();

-- ============================================================
-- BLOC 2 — Reset mensuel automatique via pg_cron
-- Le 1er de chaque mois à minuit UTC, remettre à 0.
-- ============================================================

SELECT cron.schedule(
  'reset-monthly-tokens',
  '0 0 1 * *',
  $$UPDATE profiles SET tokens_used_current_month = 0$$
);

-- ============================================================
-- BLOC 3 — Recalcul rétroactif du mois en cours
-- Corrige les compteurs immédiatement après la migration.
-- ============================================================

UPDATE profiles p
SET tokens_used_current_month = (
  SELECT COALESCE(SUM(tokens_total), 0)
  FROM ai_usage_logs
  WHERE user_id = p.id
    AND created_at >= date_trunc('month', now())
);
