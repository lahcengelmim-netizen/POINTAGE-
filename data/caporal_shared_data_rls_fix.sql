-- =====================================================================
-- CORRECTION CIBLÉE — CONTRAINTE DE RÔLE SUR PROFILES & MIGRATION RLS (PHASE FINALE)
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
--
-- OBJECTIF :
--   * Mettre à jour la contrainte `profiles_role_check` pour accepter
--     exactement les quatre rôles : 'admin', 'caporal', 'caporal_contractuel', 'lecteur'.
--   * Préserver intégralement la clé primaire de profiles, ainsi que les clés
--     étrangères pointant vers auth.users(id) et companies(id).
--   * Ne modifier aucune donnée existante.
--   * Assurer que le rôle 'lecteur' n'a aucun droit d'écriture.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. REQUÊTES DE DIAGNOSTIC AVANT MIGRATION (À exécuter dans Supabase SQL Editor)
-- ---------------------------------------------------------------------
/*
-- A. Vérifier les contraintes actuelles sur public.profiles :
SELECT conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = 'public.profiles'::regclass;

-- B. Vérifier les rôles actuellement utilisés dans profiles :
SELECT DISTINCT role, COUNT(*) 
FROM public.profiles 
GROUP BY role;
*/

-- ---------------------------------------------------------------------
-- 2. MISE À JOUR CIBLÉE ET IDEMPOTENTE DE LA CONTRAINTE DE RÔLE
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    -- Supprimer l'ancienne contrainte check de rôle restrictive (ex: uniquement 'admin', 'caporal')
    ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
    
    -- Ajouter la nouvelle contrainte validant exactement les 4 rôles officiels
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_role_check
      CHECK (LOWER(BTRIM(role)) IN ('admin', 'caporal', 'caporal_contractuel', 'lecteur'));
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 3. SÉCURISATION ADDITIVE DES COLONNES NÉCESSAIRES SUR PROFILES
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS module_attribue TEXT DEFAULT 'recolte';
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS domaines_autorises JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS serres_autorisees JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS actif BOOLEAN DEFAULT TRUE;
  END IF;

  IF to_regclass('public.domaines') IS NOT NULL THEN
    ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS company_id TEXT REFERENCES public.companies(id);
    ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  IF to_regclass('public.serres') IS NOT NULL THEN
    ALTER TABLE public.serres ADD COLUMN IF NOT EXISTS domaine_id TEXT;
    ALTER TABLE public.serres ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  IF to_regclass('public.taches') IS NOT NULL THEN
    ALTER TABLE public.taches ADD COLUMN IF NOT EXISTS domaine_id TEXT;
    ALTER TABLE public.taches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  IF to_regclass('public.ouvriers') IS NOT NULL THEN
    ALTER TABLE public.ouvriers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ouvriers_company_id ON public.ouvriers(company_id);
CREATE INDEX IF NOT EXISTS idx_domaines_company_id ON public.domaines(company_id);
CREATE INDEX IF NOT EXISTS idx_serres_company_id ON public.serres(company_id);
CREATE INDEX IF NOT EXISTS idx_taches_company_id ON public.taches(company_id);
CREATE INDEX IF NOT EXISTS idx_profiles_company_id ON public.profiles(company_id);

-- ---------------------------------------------------------------------
-- 4. FONCTIONS HELPER RLS SÉCURISÉES (SECURITY DEFINER)
-- ---------------------------------------------------------------------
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

CREATE OR REPLACE FUNCTION public.is_admin()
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
      AND LOWER(BTRIM(p.role)) = 'admin'
      AND NULLIF(BTRIM(p.company_id), '') IS NOT NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_lecteur()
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
      AND LOWER(BTRIM(p.role)) = 'lecteur'
      AND NULLIF(BTRIM(p.company_id), '') IS NOT NULL
  );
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
        OR LOWER(BTRIM(COALESCE(p.module_attribue, ''))) = 'caporal_contractuel'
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
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND COALESCE(p.actif, TRUE) = TRUE
      AND NULLIF(BTRIM(p.company_id), '') IS NOT NULL
      AND LOWER(BTRIM(p.role)) = 'caporal'
  );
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
  SELECT public.is_admin() OR public.is_active_caporal_contractuel() OR public.is_caporal_classique();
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
      WHEN p_domaine_id IS NULL THEN TRUE
      WHEN NOT EXISTS (
        SELECT 1 FROM public.profiles p 
        WHERE p.id = auth.uid() 
          AND p.domaines_autorises IS NOT NULL 
          AND jsonb_array_length(p.domaines_autorises) > 0
      ) THEN TRUE
      ELSE EXISTS (
        SELECT 1 FROM public.profiles p 
        WHERE p.id = auth.uid() 
          AND p.domaines_autorises @> to_jsonb(p_domaine_id)
      )
    END;
$$;

-- ---------------------------------------------------------------------
-- 5. ACTIVATION RLS ET POLITIQUES RLS CIBLÉES
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.companies') IS NOT NULL THEN ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.profiles') IS NOT NULL THEN ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.ouvriers') IS NOT NULL THEN ALTER TABLE public.ouvriers ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.domaines') IS NOT NULL THEN ALTER TABLE public.domaines ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.serres') IS NOT NULL THEN ALTER TABLE public.serres ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.taches') IS NOT NULL THEN ALTER TABLE public.taches ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.pointages') IS NOT NULL THEN ALTER TABLE public.pointages ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.affectations') IS NOT NULL THEN ALTER TABLE public.affectations ENABLE ROW LEVEL SECURITY; END IF;
  IF to_regclass('public.recolte_entries') IS NOT NULL THEN ALTER TABLE public.recolte_entries ENABLE ROW LEVEL SECURITY; END IF;
END $$;

-- Suppression chirurgicale uniquement des politiques RLS de notre périmètre
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_company_admin" ON public.profiles;
DROP POLICY IF EXISTS "profiles_insert_admin" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update_admin" ON public.profiles;
DROP POLICY IF EXISTS "profiles_delete_admin" ON public.profiles;

DROP POLICY IF EXISTS "pointages_select_company" ON public.pointages;
DROP POLICY IF EXISTS "pointages_insert_caporal" ON public.pointages;
DROP POLICY IF EXISTS "pointages_update_caporal" ON public.pointages;
DROP POLICY IF EXISTS "pointages_delete_admin" ON public.pointages;

DROP POLICY IF EXISTS "affectations_select_company" ON public.affectations;
DROP POLICY IF EXISTS "affectations_insert_caporal" ON public.affectations;
DROP POLICY IF EXISTS "affectations_update_caporal" ON public.affectations;
DROP POLICY IF EXISTS "affectations_delete_admin" ON public.affectations;

DROP POLICY IF EXISTS "recolte_select" ON public.recolte_entries;
DROP POLICY IF EXISTS "recolte_insert" ON public.recolte_entries;
DROP POLICY IF EXISTS "recolte_update" ON public.recolte_entries;
DROP POLICY IF EXISTS "recolte_delete" ON public.recolte_entries;

-- Politiques RLS finales garantissant zéro écriture pour 'lecteur'
CREATE POLICY "profiles_select_own" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = auth.uid());

CREATE POLICY "profiles_select_company_admin" ON public.profiles
  FOR SELECT TO authenticated
  USING (NULLIF(BTRIM(company_id), '') = public.get_my_company_id() AND public.is_admin());

CREATE POLICY "profiles_insert_admin" ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_admin()
    AND LOWER(BTRIM(role)) IN ('caporal', 'caporal_contractuel', 'lecteur')
  );

CREATE POLICY "profiles_update_admin" ON public.profiles
  FOR UPDATE TO authenticated
  USING (NULLIF(BTRIM(company_id), '') = public.get_my_company_id() AND public.is_admin())
  WITH CHECK (NULLIF(BTRIM(company_id), '') = public.get_my_company_id() AND public.is_admin());

CREATE POLICY "profiles_delete_admin" ON public.profiles
  FOR DELETE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_admin()
    AND LOWER(BTRIM(role)) IN ('caporal', 'caporal_contractuel', 'lecteur')
  );

-- Pointages (Lecteur : SELECT uniquement ; Caporaux : SELECT, INSERT, UPDATE ; Admin : CRUD)
CREATE POLICY "pointages_select_company" ON public.pointages
  FOR SELECT TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_active_user()
  );

CREATE POLICY "pointages_insert_caporal" ON public.pointages
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

CREATE POLICY "pointages_update_caporal" ON public.pointages
  FOR UPDATE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  )
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

CREATE POLICY "pointages_delete_admin" ON public.pointages
  FOR DELETE TO authenticated
  USING (NULLIF(BTRIM(company_id), '') = public.get_my_company_id() AND public.is_admin());

-- Affectations (Lecteur : SELECT uniquement)
CREATE POLICY "affectations_select_company" ON public.affectations
  FOR SELECT TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_active_user()
  );

CREATE POLICY "affectations_insert_caporal" ON public.affectations
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

CREATE POLICY "affectations_update_caporal" ON public.affectations
  FOR UPDATE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  )
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

CREATE POLICY "affectations_delete_admin" ON public.affectations
  FOR DELETE TO authenticated
  USING (NULLIF(BTRIM(company_id), '') = public.get_my_company_id() AND public.is_admin());

-- Récolte (Lecteur : SELECT uniquement ; Caporal : Saisie normale ; Admin : Saisie + Import Photo exclusif)
CREATE POLICY "recolte_select" ON public.recolte_entries
  FOR SELECT TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_active_user()
  );

CREATE POLICY "recolte_insert" ON public.recolte_entries
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_active_user()
    AND (
      public.is_admin() 
      OR (public.is_caporal_classique() AND (import_source IS NULL OR import_source <> 'photo_ocr'))
    )
  );

CREATE POLICY "recolte_update" ON public.recolte_entries
  FOR UPDATE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_active_user()
    AND (public.is_admin() OR public.is_caporal_classique())
  )
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_active_user()
    AND (public.is_admin() OR public.is_caporal_classique())
  );

CREATE POLICY "recolte_delete" ON public.recolte_entries
  FOR DELETE TO authenticated
  USING (NULLIF(BTRIM(company_id), '') = public.get_my_company_id() AND public.is_admin());

-- ---------------------------------------------------------------------
-- 6. REQUÊTES DE CONTRÔLE APRÈS MIGRATION (À exécuter dans Supabase SQL Editor)
-- ---------------------------------------------------------------------
/*
-- A. Vérifier la nouvelle contrainte profiles_role_check :
SELECT conname, pg_get_constraintdef(oid) 
FROM pg_constraint 
WHERE conrelid = 'public.profiles'::regclass 
  AND conname = 'profiles_role_check';

-- B. Vérifier la préservation des clés étrangères (PK, FK auth.users, FK companies) :
SELECT conname, contype, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'public.profiles'::regclass;
*/

COMMIT;
