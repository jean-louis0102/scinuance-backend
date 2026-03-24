-- ============================================================
-- Formalisation du trigger on_upgrade_approved en migration.
-- Ce trigger existait sur le Labo (créé manuellement).
-- La fonction handle_upgrade_approval est déjà migrée.
-- ============================================================

CREATE OR REPLACE TRIGGER on_upgrade_approved
  AFTER UPDATE ON public.upgrade_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_upgrade_approval();
