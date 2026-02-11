


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE EXTENSION IF NOT EXISTS "pg_net" WITH SCHEMA "extensions";






COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_graphql" WITH SCHEMA "graphql";






CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE TYPE "public"."app_role" AS ENUM (
    'admin',
    'user'
);


ALTER TYPE "public"."app_role" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_detailed_user_stats"() RETURNS TABLE("user_id" "uuid", "total_queries" bigint, "standard_count" bigint, "expert_count" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    AS $$
  select 
    user_id,
    count(*) as total_queries,
    count(*) filter (where mode is distinct from 'expert') as standard_count,
    count(*) filter (where mode = 'expert') as expert_count
  from ai_usage_logs
  group by user_id;
$$;


ALTER FUNCTION "public"."get_detailed_user_stats"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_weekly_token_stats"() RETURNS TABLE("week_start" "date", "total_tokens" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    AS $$
  select 
    date_trunc('week', created_at)::date as week_start,
    sum(tokens_total) as total_tokens
  from ai_usage_logs
  group by week_start
  order by week_start asc
  limit 12; -- Affiche les 12 dernières semaines
$$;


ALTER FUNCTION "public"."get_weekly_token_stats"() OWNER TO "postgres";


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


ALTER FUNCTION "public"."handle_config_history"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_email_confirmation"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  -- Si l'email vient d'être confirmé, on met à jour le profil public
  IF (OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL) THEN
    UPDATE public.profiles
    SET email_confirmed_at = NEW.email_confirmed_at
    WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."handle_email_confirmation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_query_log"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  -- On ne fait quelque chose que si un nombre de tokens est fourni (> 0)
  IF new.tokens_used > 0 THEN
    
    -- A. Enregistrer dans le journal détaillé (Logs)
    INSERT INTO public.ai_usage_logs (user_id, tokens_total, action_type, model_used)
    VALUES (
      new.user_id, 
      new.tokens_used, 
      'query_history_exact', 
      'gpt-4o-exact'
    );

    -- B. Débiter le profil utilisateur (Mise à jour du quota)
    UPDATE public.profiles
    SET tokens_used_current_month = COALESCE(tokens_used_current_month, 0) + new.tokens_used
    WHERE id = new.user_id;
    
  END IF;

  RETURN new;
END;
$$;


ALTER FUNCTION "public"."handle_new_query_log"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO public.profiles (id, email, country, professional_role)
  VALUES (
    new.id,
    new.email,
    new.raw_user_meta_data->>'country',           -- Récupère le pays
    new.raw_user_meta_data->>'professional_role'  -- Récupère le rôle
  );
  RETURN new;
END;
$$;


ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."has_role"("_role" "public"."app_role") RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
    -- C'est ici que ça change : on convertit _role en text pour comparer
    AND ur.role = _role::text 
  );
$$;


ALTER FUNCTION "public"."has_role"("_role" "public"."app_role") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."switch_llm_provider"("target_provider" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  -- 1. Désactiver tout le monde (Avec la clause WHERE magique pour passer la sécurité)
  update llm_providers 
  set is_active = false
  where id is not null; -- <-- C'est cette ligne qui corrige l'erreur 21000 !

  -- 2. Activer la cible
  update llm_providers 
  set is_active = true 
  where provider_name = target_provider;
  
  if not found then
    raise exception 'Provider % introuvable', target_provider;
  end if;
end;
$$;


ALTER FUNCTION "public"."switch_llm_provider"("target_provider" "text") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."ai_config" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "key" "text" NOT NULL,
    "value" "text",
    "description" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."ai_config" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_config_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "config_id" "uuid" NOT NULL,
    "key" "text" NOT NULL,
    "value" "text" NOT NULL,
    "changed_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."ai_config_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."ai_usage_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "tokens_total" integer NOT NULL,
    "action_type" "text",
    "model_used" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "mode" "text" DEFAULT 'standard'::"text",
    "provider" "text"
);


ALTER TABLE "public"."ai_usage_logs" OWNER TO "postgres";


COMMENT ON COLUMN "public"."ai_usage_logs"."mode" IS 'Standard vs Expert Queries';



CREATE TABLE IF NOT EXISTS "public"."llm_providers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "provider_name" "text" NOT NULL,
    "model_id" "text" NOT NULL,
    "api_key" "text" NOT NULL,
    "is_active" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."llm_providers" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."model_pricing" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "model_id" "text" NOT NULL,
    "provider_name" "text" NOT NULL,
    "input_cost_per_1k" numeric,
    "output_cost_per_1k" numeric,
    "created_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."model_pricing" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_seen_at" timestamp with time zone,
    "country" "text",
    "professional_role" "text",
    "role" "text" DEFAULT 'user'::"text",
    "token_limit_monthly" integer DEFAULT 100000,
    "tokens_used_current_month" integer DEFAULT 0,
    "email_confirmed_at" timestamp with time zone
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."query_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "question" "text" NOT NULL,
    "keywords" "jsonb",
    "parameters" "jsonb",
    "results_count" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tokens_used" integer DEFAULT 0
);


ALTER TABLE "public"."query_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."suggestions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "title" "text" NOT NULL,
    "description" "text" NOT NULL,
    "status" "text" DEFAULT 'new'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."suggestions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_preferences" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "default_publications" integer,
    "default_start_year" integer,
    "default_end_year" integer,
    "custom_prompt" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."user_preferences" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_roles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."user_roles" OWNER TO "postgres";


ALTER TABLE ONLY "public"."ai_config_history"
    ADD CONSTRAINT "ai_config_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_config"
    ADD CONSTRAINT "ai_config_key_key" UNIQUE ("key");



ALTER TABLE ONLY "public"."ai_config"
    ADD CONSTRAINT "ai_config_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_usage_logs"
    ADD CONSTRAINT "ai_usage_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."llm_providers"
    ADD CONSTRAINT "llm_providers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."model_pricing"
    ADD CONSTRAINT "model_pricing_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."query_history"
    ADD CONSTRAINT "query_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."suggestions"
    ADD CONSTRAINT "suggestions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_preferences"
    ADD CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_preferences"
    ADD CONSTRAINT "user_preferences_user_id_unique" UNIQUE ("user_id");



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_user_id_role_unique" UNIQUE ("user_id", "role");



CREATE INDEX "ai_config_history_changed_by_idx" ON "public"."ai_config_history" USING "btree" ("changed_by");



CREATE INDEX "ai_config_history_config_id_idx" ON "public"."ai_config_history" USING "btree" ("config_id");



CREATE INDEX "profiles_email_idx" ON "public"."profiles" USING "btree" ("email");



CREATE INDEX "query_history_created_at_idx" ON "public"."query_history" USING "btree" ("created_at" DESC);



CREATE INDEX "query_history_user_id_idx" ON "public"."query_history" USING "btree" ("user_id");



CREATE INDEX "suggestions_created_at_idx" ON "public"."suggestions" USING "btree" ("created_at");



CREATE INDEX "suggestions_user_id_idx" ON "public"."suggestions" USING "btree" ("user_id");



CREATE INDEX "user_preferences_user_id_idx" ON "public"."user_preferences" USING "btree" ("user_id");



CREATE INDEX "user_roles_user_id_idx" ON "public"."user_roles" USING "btree" ("user_id");



CREATE OR REPLACE TRIGGER "admin-notification-signup" AFTER INSERT ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "supabase_functions"."http_request"('https://wlrymgedvbxtbunujdpa.supabase.co/functions/v1/notify-admin', 'POST', '{"Content-type":"application/json","Authorization":"Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndscnltZ2VkdmJ4dGJ1bnVqZHBhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjY1MDU4NzEsImV4cCI6MjA4MjA4MTg3MX0.rz0A1q76K-twMhO9mURpyGnjQ8_x4167ZISnenBqimk"}', '{}', '5000');



CREATE OR REPLACE TRIGGER "on_config_update" AFTER UPDATE ON "public"."ai_config" FOR EACH ROW EXECUTE FUNCTION "public"."handle_config_history"();



CREATE OR REPLACE TRIGGER "on_query_history_insert" AFTER INSERT ON "public"."query_history" FOR EACH ROW EXECUTE FUNCTION "public"."handle_new_query_log"();



CREATE OR REPLACE TRIGGER "set_ai_config_updated_at" BEFORE UPDATE ON "public"."ai_config" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE OR REPLACE TRIGGER "trg_user_preferences_updated_at" BEFORE UPDATE ON "public"."user_preferences" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



ALTER TABLE ONLY "public"."ai_config_history"
    ADD CONSTRAINT "ai_config_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ai_config_history"
    ADD CONSTRAINT "ai_config_history_config_id_fkey" FOREIGN KEY ("config_id") REFERENCES "public"."ai_config"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."ai_usage_logs"
    ADD CONSTRAINT "ai_usage_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."suggestions"
    ADD CONSTRAINT "fk_suggestions_profiles" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."suggestions"
    ADD CONSTRAINT "suggestions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_preferences"
    ADD CONSTRAINT "user_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



CREATE POLICY "Admin read access" ON "public"."suggestions" FOR SELECT USING (true);



CREATE POLICY "Admins can see all queries" ON "public"."query_history" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Admins can view all logs" ON "public"."ai_usage_logs" FOR SELECT USING ((( SELECT "profiles"."role"
   FROM "public"."profiles"
  WHERE ("profiles"."id" = "auth"."uid"())) = 'admin'::"text"));



CREATE POLICY "Admins can view all profiles" ON "public"."profiles" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Allow insert for authenticated users" ON "public"."query_history" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Allow select own history" ON "public"."query_history" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Enable all access for admins" ON "public"."ai_config" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Enable all access for admins on history" ON "public"."ai_config_history" TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."user_roles"
  WHERE (("user_roles"."user_id" = "auth"."uid"()) AND ("user_roles"."role" = 'admin'::"text")))));



CREATE POLICY "Enable read access for admin dashboard" ON "public"."ai_usage_logs" FOR SELECT USING (true);



CREATE POLICY "Enable read access for all users" ON "public"."model_pricing" FOR SELECT USING (true);



CREATE POLICY "Lecture publique" ON "public"."model_pricing" FOR SELECT USING (true);



CREATE POLICY "Public Read Access" ON "public"."ai_config" FOR SELECT USING (true);



CREATE POLICY "Public insert access" ON "public"."suggestions" FOR INSERT WITH CHECK (true);



CREATE POLICY "Users can insert own history" ON "public"."query_history" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can insert queries" ON "public"."query_history" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can insert their own logs" ON "public"."ai_usage_logs" FOR INSERT TO "authenticated" WITH CHECK (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can read own history" ON "public"."query_history" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can read own roles" ON "public"."user_roles" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "Users can see own profile" ON "public"."profiles" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "id"));



CREATE POLICY "Users can see their own queries" ON "public"."query_history" FOR SELECT TO "authenticated" USING (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."ai_config" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_config_history" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."ai_usage_logs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "insert own query history" ON "public"."query_history" FOR INSERT TO "authenticated" WITH CHECK (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."model_pricing" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."query_history" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "read own roles" ON "public"."user_roles" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



CREATE POLICY "select own query history" ON "public"."query_history" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));



ALTER TABLE "public"."suggestions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."user_roles" ENABLE ROW LEVEL SECURITY;




ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";









GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";

























































































































































GRANT ALL ON FUNCTION "public"."get_detailed_user_stats"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_detailed_user_stats"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_detailed_user_stats"() TO "service_role";



GRANT ALL ON FUNCTION "public"."get_weekly_token_stats"() TO "anon";
GRANT ALL ON FUNCTION "public"."get_weekly_token_stats"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_weekly_token_stats"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_config_history"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_config_history"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_config_history"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_email_confirmation"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_email_confirmation"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_email_confirmation"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_new_query_log"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_new_query_log"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_new_query_log"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";



GRANT ALL ON FUNCTION "public"."has_role"("_role" "public"."app_role") TO "anon";
GRANT ALL ON FUNCTION "public"."has_role"("_role" "public"."app_role") TO "authenticated";
GRANT ALL ON FUNCTION "public"."has_role"("_role" "public"."app_role") TO "service_role";



GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."switch_llm_provider"("target_provider" "text") TO "anon";
GRANT ALL ON FUNCTION "public"."switch_llm_provider"("target_provider" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."switch_llm_provider"("target_provider" "text") TO "service_role";


















GRANT ALL ON TABLE "public"."ai_config" TO "anon";
GRANT ALL ON TABLE "public"."ai_config" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_config" TO "service_role";



GRANT ALL ON TABLE "public"."ai_config_history" TO "anon";
GRANT ALL ON TABLE "public"."ai_config_history" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_config_history" TO "service_role";



GRANT ALL ON TABLE "public"."ai_usage_logs" TO "anon";
GRANT ALL ON TABLE "public"."ai_usage_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_usage_logs" TO "service_role";



GRANT ALL ON TABLE "public"."llm_providers" TO "anon";
GRANT ALL ON TABLE "public"."llm_providers" TO "authenticated";
GRANT ALL ON TABLE "public"."llm_providers" TO "service_role";



GRANT ALL ON TABLE "public"."model_pricing" TO "anon";
GRANT ALL ON TABLE "public"."model_pricing" TO "authenticated";
GRANT ALL ON TABLE "public"."model_pricing" TO "service_role";



GRANT ALL ON TABLE "public"."profiles" TO "anon";
GRANT ALL ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";



GRANT ALL ON TABLE "public"."query_history" TO "anon";
GRANT ALL ON TABLE "public"."query_history" TO "authenticated";
GRANT ALL ON TABLE "public"."query_history" TO "service_role";



GRANT ALL ON TABLE "public"."suggestions" TO "anon";
GRANT ALL ON TABLE "public"."suggestions" TO "authenticated";
GRANT ALL ON TABLE "public"."suggestions" TO "service_role";



GRANT ALL ON TABLE "public"."user_preferences" TO "anon";
GRANT ALL ON TABLE "public"."user_preferences" TO "authenticated";
GRANT ALL ON TABLE "public"."user_preferences" TO "service_role";



GRANT ALL ON TABLE "public"."user_roles" TO "anon";
GRANT ALL ON TABLE "public"."user_roles" TO "authenticated";
GRANT ALL ON TABLE "public"."user_roles" TO "service_role";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";































