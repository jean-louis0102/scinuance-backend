CREATE OR REPLACE FUNCTION "public"."handle_config_history"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO public.ai_config_history (
    config_id,
    key,
    value,
    changed_by,
    created_at
  )
  VALUES (
    new.id,          -- L'ID de la config
    new.key,         -- Le nom de la clé (ex: 'system_prompt')
    new.value,       -- Le nouveau texte du prompt
    auth.uid(),      -- L'ID de l'utilisateur connecté (Admin)
    now()            -- La date et l'heure actuelle
  );
  RETURN new;
END;
$$;

CREATE OR REPLACE TRIGGER "on_config_update" AFTER UPDATE ON "public"."ai_config" FOR EACH ROW EXECUTE FUNCTION "public"."handle_config_history"();
