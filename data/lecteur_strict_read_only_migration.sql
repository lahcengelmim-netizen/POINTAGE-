-- =====================================================================
-- MIGRATION SQL — MODE LECTURE SEULE STRICT POUR LE RÔLE LECTEUR
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
--
-- OBJECTIF :
--   * Garantir que le rôle 'lecteur' dispose d'un accès de consultation (SELECT)
--     complet sur l'ensemble des tables et modules de son entreprise ('cie_lahcen_pointeur').
--   * Interdire formellement toute opération d'écriture (INSERT, UPDATE, DELETE)
--     pour le rôle 'lecteur' au niveau de Supabase RLS.
--   * Préserver intégralement les privilèges des autres rôles (admin, caporal, caporal_contractuel).
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. FONCTION HELPER POUR VÉRIFIER QUE L'UTILISATEUR N'EST PAS UN LECTEUR
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_not_lecteur()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(public.get_my_role(), '') <> 'lecteur';
$$;

-- ---------------------------------------------------------------------
-- 2. RENFORCEMENT DES POLITIQUES RLS (LECTEUR = SELECT SEULEMENT)
-- ---------------------------------------------------------------------

-- OUVRIERS : Lecture pour tous les actifs, écriture interdite au lecteur
DROP POLICY IF EXISTS "ouvriers_insert_writer" ON public.ouvriers;
CREATE POLICY "ouvriers_insert_writer" ON public.ouvriers
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_caporal_contractuel_or_admin()
  );

-- POINTAGES : Lecture pour tous, écriture interdite au lecteur
DROP POLICY IF EXISTS "pointages_insert_caporal" ON public.pointages;
CREATE POLICY "pointages_insert_caporal" ON public.pointages
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

DROP POLICY IF EXISTS "pointages_update_caporal" ON public.pointages;
CREATE POLICY "pointages_update_caporal" ON public.pointages
  FOR UPDATE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  )
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

-- AFFECTATIONS : Lecture pour tous, écriture interdite au lecteur
DROP POLICY IF EXISTS "affectations_insert_caporal" ON public.affectations;
CREATE POLICY "affectations_insert_caporal" ON public.affectations
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

DROP POLICY IF EXISTS "affectations_update_caporal" ON public.affectations;
CREATE POLICY "affectations_update_caporal" ON public.affectations
  FOR UPDATE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  )
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_any_caporal_or_admin()
    AND public.is_domaine_authorized(domaine_id)
  );

-- RÉCOLTE : Lecture pour tous, écriture interdite au lecteur
DROP POLICY IF EXISTS "recolte_insert" ON public.recolte_entries;
CREATE POLICY "recolte_insert" ON public.recolte_entries
  FOR INSERT TO authenticated
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_active_user()
    AND (
      public.is_admin() 
      OR (public.is_caporal_classique() AND (import_source IS NULL OR import_source <> 'photo_ocr'))
    )
  );

DROP POLICY IF EXISTS "recolte_update" ON public.recolte_entries;
CREATE POLICY "recolte_update" ON public.recolte_entries
  FOR UPDATE TO authenticated
  USING (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_active_user()
    AND (public.is_admin() || public.is_caporal_classique())
  )
  WITH CHECK (
    NULLIF(BTRIM(company_id), '') = public.get_my_company_id()
    AND public.is_not_lecteur()
    AND public.is_active_user()
    AND (public.is_admin() || public.is_caporal_classique())
  );

COMMIT;
