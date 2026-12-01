-- ============================================================================
-- 02_profiles_rbac_and_helpers.sql
-- PHASE F : PROFILS, CONTRAINTE CHECK NON DESTRUCTIVE & HELPERS RBAC RLS
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE DES PRECHECKS)
-- CORRECTIFS APPLIQUÉS :
--   * Inclut les 5 rôles : admin, caporal, caporal_contractuel, caporal_contractuelles, lecteur.
--   * Aucun nom d'utilisateur codé en dur (zéro exception username).
--   * Fonctions SECURITY DEFINER avec SET search_path = public, pg_temp.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS module_attribue TEXT DEFAULT 'recolte';
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS domaines_autorises JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS serres_autorisees JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS telephone TEXT;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS actif BOOLEAN DEFAULT TRUE;

    FOR constraint_rec IN
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.profiles'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%role%'
    LOOP
      EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
    END LOOP;

    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_role_check
      CHECK (
        LOWER(BTRIM(role)) IN (
          'admin',
          'caporal',
          'caporal_contractuel',
          'caporal_contractuelles',
          'lecteur'
        )
      );

    CREATE INDEX IF NOT EXISTS idx_profiles_company_id
      ON public.profiles(company_id);
  END IF;
END $$;

-- Fonctions helper RLS centralisées et strictes (exclusivement basées sur public.profiles)
CREATE OR REPLACE FUNCTION public.get_my_company_id()
RETURNS TEXT
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NULLIF(BTRIM(p.company_id), '')
  FROM public.profiles p
  WHERE p.id = auth.uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS TEXT
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT LOWER(BTRIM(p.role))
  FROM public.profiles p
  WHERE p.id = auth.uid()
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND COALESCE(p.actif, TRUE) = TRUE
      AND NULLIF(BTRIM(p.company_id), '') IS NOT NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_not_lecteur()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_active_user()
    AND COALESCE(public.get_my_role(), '') <> 'lecteur';
$$;

CREATE OR REPLACE FUNCTION public.is_company_member(target_company_id TEXT)
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_active_user()
    AND NULLIF(BTRIM(target_company_id), '') = public.get_my_company_id();
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_active_user()
    AND public.get_my_role() = 'admin';
$$;

CREATE OR REPLACE FUNCTION public.is_lecteur()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_active_user()
    AND public.get_my_role() = 'lecteur';
$$;

CREATE OR REPLACE FUNCTION public.is_active_caporal_contractuel()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND COALESCE(p.actif, TRUE) = TRUE
      AND NULLIF(BTRIM(p.company_id), '') IS NOT NULL
      AND (
        LOWER(BTRIM(p.role)) = 'caporal_contractuel'
        OR (
          LOWER(BTRIM(p.role)) = 'caporal'
          AND LOWER(BTRIM(COALESCE(p.module_attribue, ''))) = 'caporal_contractuel'
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_caporal_contractuelles_legacy()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND COALESCE(p.actif, TRUE) = TRUE
      AND NULLIF(BTRIM(p.company_id), '') IS NOT NULL
      AND (
        LOWER(BTRIM(p.role)) = 'caporal_contractuelles'
        OR (
          LOWER(BTRIM(p.role)) = 'caporal'
          AND LOWER(BTRIM(COALESCE(p.module_attribue, ''))) = 'contractuelles'
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_caporal_classique()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_active_user()
    AND public.get_my_role() = 'caporal'
    AND NOT public.is_active_caporal_contractuel()
    AND NOT public.is_caporal_contractuelles_legacy();
$$;

CREATE OR REPLACE FUNCTION public.is_caporal_contractuel_or_admin()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_admin() OR public.is_active_caporal_contractuel();
$$;

CREATE OR REPLACE FUNCTION public.is_any_caporal_or_admin()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_admin()
    OR public.is_active_caporal_contractuel()
    OR public.is_caporal_classique();
$$;

CREATE OR REPLACE FUNCTION public.is_contractuels_writer()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_admin() OR public.is_caporal_contractuelles_legacy();
$$;

CREATE OR REPLACE FUNCTION public.is_active_company_admin(target_company_id TEXT)
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT public.is_company_member(target_company_id) AND public.is_admin();
$$;

CREATE OR REPLACE FUNCTION public.is_domaine_authorized(p_domaine_id TEXT)
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    CASE
      WHEN public.is_admin() OR public.is_lecteur() THEN TRUE
      WHEN p_domaine_id IS NULL OR BTRIM(p_domaine_id) = '' THEN TRUE
      WHEN NOT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.domaines_autorises IS NOT NULL
          AND jsonb_array_length(p.domaines_autorises) > 0
      ) THEN TRUE
      ELSE EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.domaines_autorises @> to_jsonb(p_domaine_id)
      )
    END;
$$;

REVOKE ALL ON FUNCTION public.get_my_company_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_not_lecteur() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_company_member(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_lecteur() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_caporal_contractuel() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_caporal_contractuelles_legacy() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_caporal_classique() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_caporal_contractuel_or_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_any_caporal_or_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_contractuels_writer() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_active_company_admin(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_domaine_authorized(TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_my_company_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_not_lecteur() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_company_member(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_lecteur() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_caporal_contractuel() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_caporal_contractuelles_legacy() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_caporal_classique() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_caporal_contractuel_or_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_any_caporal_or_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_contractuels_writer() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_company_admin(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_domaine_authorized(TEXT) TO authenticated, service_role;

COMMIT;
