-- =====================================================================
-- MIGRATION ADDITIVE UNIFIÉE — SYNCHRONISATION MULTI-APPAREILS,
-- VISIBILITÉ PARTAGÉE ENTREPRISE & MODE LECTURE SEULE STRICT (LECTEUR)
-- =====================================================================
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Entreprise cible : cie_lahcen_pointeur
--
-- GARANTIES NON DESTRUCTIVES :
--   * Strictement additive et idempotente (IF NOT EXISTS / to_regclass).
--   * Aucun DROP TABLE, TRUNCATE ou DELETE de données métier.
--   * Aucune exécution automatique sur Supabase depuis le code applicatif.
--   * Syntaxe PostgreSQL valide (OR logique uniquement, jamais ||).
--   * Politiques RESTRICTIVE sur INSERT / UPDATE / DELETE pour garantir
--     qu'aucune politique PERMISSIVE existante ne permette au rôle 'lecteur'
--     d'écrire dans aucune table.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. CONTRAINTE DE RÔLES & COLONNES ADDITIVES SUR public.profiles
-- ---------------------------------------------------------------------
DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS module_attribue TEXT DEFAULT 'recolte';
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS domaines_autorises JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS serres_autorisees JSONB DEFAULT '[]'::jsonb;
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
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 2. ENRICHISSEMENT ADDITIF DES COLONNES DE SYNCHRONISATION (updated_at, company_id)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.companies') IS NOT NULL THEN
    ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  IF to_regclass('public.domaines') IS NOT NULL THEN
    ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS company_id TEXT;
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

  IF to_regclass('public.pointages') IS NOT NULL THEN
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS serre_id TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS serre_nom TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  IF to_regclass('public.affectations') IS NOT NULL THEN
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS domaine_id TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serre_id TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serre_nom TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serres_ids JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serres_noms JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  END IF;

  IF to_regclass('public.recolte_entries') IS NOT NULL THEN
    ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS type_operation TEXT DEFAULT 'RECOLTE';
    ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS domaine_id TEXT;
    ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
    ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS updated_by_id TEXT;
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 3. INDEX DE PERFORMANCE MULTI-APPAREILS (CONDITIONNELS)
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_profiles_company_id ON public.profiles(company_id);
  END IF;
  IF to_regclass('public.ouvriers') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_ouvriers_company_numero ON public.ouvriers(company_id, numero);
  END IF;
  IF to_regclass('public.domaines') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_domaines_company_id ON public.domaines(company_id);
  END IF;
  IF to_regclass('public.serres') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_serres_company_id ON public.serres(company_id);
  END IF;
  IF to_regclass('public.taches') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_taches_company_id ON public.taches(company_id);
  END IF;
  IF to_regclass('public.pointages') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_pointages_company_date ON public.pointages(company_id, date);
  END IF;
  IF to_regclass('public.affectations') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_affectations_company_date ON public.affectations(company_id, date);
  END IF;
  IF to_regclass('public.tache_serres') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_tache_serres_company_date ON public.tache_serres(company_id, date);
  END IF;
  IF to_regclass('public.tache_serre_configs') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_tache_serre_cfg_company_date ON public.tache_serre_configs(company_id, date);
  END IF;
  IF to_regclass('public.ouvrier_domaine_affectations') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_ouv_dom_aff_company_date ON public.ouvrier_domaine_affectations(company_id, date);
  END IF;
  IF to_regclass('public.recolte_entries') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_recolte_company_date ON public.recolte_entries(company_id, date);
    CREATE INDEX IF NOT EXISTS idx_recolte_updated ON public.recolte_entries(company_id, updated_at);
  END IF;
  IF to_regclass('public.gazoil_mouvements') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_gazoil_mvt_company_date ON public.gazoil_mouvements(company_id, date);
  END IF;
  IF to_regclass('public.heures_supplementaires') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_heures_supp_company_date ON public.heures_supplementaires(company_id, date);
  END IF;
  IF to_regclass('public.taches_supplementaires') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_taches_supp_company_date ON public.taches_supplementaires(company_id, date);
  END IF;
  IF to_regclass('public.stock_produits') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_stock_prod_company_nom ON public.stock_produits(company_id, nom);
  END IF;
  IF to_regclass('public.stock_mouvements') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_stock_mvt_company_date ON public.stock_mouvements(company_id, date);
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 4. FONCTIONS HELPER RLS SÉCURISÉES (SECURITY DEFINER + search_path)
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
        OR LOWER(BTRIM(COALESCE(p.module_attribue, ''))) = 'caporal_contractuel'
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
        OR LOWER(BTRIM(COALESCE(p.module_attribue, ''))) = 'contractuelles'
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

-- ---------------------------------------------------------------------
-- 5. VERROU RESTRICTIF UNIVERSEL CONTRE TOUTE ÉCRITURE PAR 'lecteur'
--    + RLS ACTIF SUR TOUTES LES TABLES EXISTANTES
-- ---------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'companies',
    'profiles',
    'domaines',
    'serres',
    'ouvriers',
    'taches',
    'pointages',
    'affectations',
    'tache_serres',
    'tache_serre_configs',
    'ouvrier_domaine_affectations',
    'recolte_entries',
    'gazoil_config',
    'gazoil_configs',
    'gazoil_mouvements',
    'heures_supplementaires',
    'taches_supplementaires',
    'stock_produits',
    'stock_mouvements',
    'contractuels_contrats',
    'contractuels_ouvriers',
    'contractuels_pointages',
    'contractuels_activites',
    'contractuels_validation_logs',
    'paiement_tariffs',
    'paiement_export_snapshots',
    'paiement_day_overrides'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);

      -- Politiques RESTRICTIVE : dans PostgreSQL, toutes les politiques RESTRICTIVE
      -- s'appliquent en AND avec les politiques PERMISSIVE existantes.
      -- Ainsi, aucune politique PERMISSIVE héritée ne peut autoriser 'lecteur' à écrire.
      EXECUTE format('DROP POLICY IF EXISTS "lecteur_block_insert" ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY "lecteur_block_insert" ON public.%I AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.is_not_lecteur())',
        tbl
      );

      EXECUTE format('DROP POLICY IF EXISTS "lecteur_block_update" ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY "lecteur_block_update" ON public.%I AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.is_not_lecteur()) WITH CHECK (public.is_not_lecteur())',
        tbl
      );

      EXECUTE format('DROP POLICY IF EXISTS "lecteur_block_delete" ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY "lecteur_block_delete" ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING (public.is_not_lecteur())',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 6. VISIBILITÉ PARTAGÉE MULTI-APPAREILS & LECTURE SEULE PAR TABLE
-- ---------------------------------------------------------------------
DO $$
BEGIN
  -- COMPANIES
  IF to_regclass('public.companies') IS NOT NULL THEN
    DROP POLICY IF EXISTS "companies_select_shared" ON public.companies;
    CREATE POLICY "companies_select_shared" ON public.companies
      FOR SELECT TO authenticated
      USING (public.is_company_member(id));

    DROP POLICY IF EXISTS "companies_upsert_admin" ON public.companies;
    CREATE POLICY "companies_upsert_admin" ON public.companies
      FOR INSERT TO authenticated
      WITH CHECK (public.is_company_member(id) AND public.is_admin());

    DROP POLICY IF EXISTS "companies_update_admin" ON public.companies;
    CREATE POLICY "companies_update_admin" ON public.companies
      FOR UPDATE TO authenticated
      USING (public.is_company_member(id) AND public.is_admin())
      WITH CHECK (public.is_company_member(id) AND public.is_admin());
  END IF;

  -- PROFILES
  IF to_regclass('public.profiles') IS NOT NULL THEN
    DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
    CREATE POLICY "profiles_select_own" ON public.profiles
      FOR SELECT TO authenticated
      USING (id = auth.uid());

    DROP POLICY IF EXISTS "profiles_select_company_shared" ON public.profiles;
    CREATE POLICY "profiles_select_company_shared" ON public.profiles
      FOR SELECT TO authenticated
      USING (
        public.is_company_member(company_id)
        AND (public.is_admin() OR public.is_lecteur())
      );

    DROP POLICY IF EXISTS "profiles_insert_admin" ON public.profiles;
    CREATE POLICY "profiles_insert_admin" ON public.profiles
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_admin()
        AND LOWER(BTRIM(role)) IN ('caporal', 'caporal_contractuel', 'caporal_contractuelles', 'lecteur')
      );

    DROP POLICY IF EXISTS "profiles_update_admin" ON public.profiles;
    CREATE POLICY "profiles_update_admin" ON public.profiles
      FOR UPDATE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());

    DROP POLICY IF EXISTS "profiles_delete_admin" ON public.profiles;
    CREATE POLICY "profiles_delete_admin" ON public.profiles
      FOR DELETE TO authenticated
      USING (
        public.is_company_member(company_id)
        AND public.is_admin()
        AND LOWER(BTRIM(role)) IN ('caporal', 'caporal_contractuel', 'caporal_contractuelles', 'lecteur')
      );
  END IF;

  -- DOMAINES (partagé par toute l'entreprise)
  IF to_regclass('public.domaines') IS NOT NULL THEN
    DROP POLICY IF EXISTS "domaines_select_shared" ON public.domaines;
    CREATE POLICY "domaines_select_shared" ON public.domaines
      FOR SELECT TO authenticated
      USING (
        public.is_active_user()
        AND (company_id IS NULL OR NULLIF(BTRIM(company_id), '') = public.get_my_company_id())
      );

    DROP POLICY IF EXISTS "domaines_write_admin" ON public.domaines;
    CREATE POLICY "domaines_write_admin" ON public.domaines
      FOR ALL TO authenticated
      USING (
        public.is_admin()
        AND (company_id IS NULL OR NULLIF(BTRIM(company_id), '') = public.get_my_company_id())
      )
      WITH CHECK (
        public.is_admin()
        AND (company_id IS NULL OR NULLIF(BTRIM(company_id), '') = public.get_my_company_id())
      );
  END IF;

  -- SERRES (partagé par toute l'entreprise)
  IF to_regclass('public.serres') IS NOT NULL THEN
    DROP POLICY IF EXISTS "serres_select_shared" ON public.serres;
    CREATE POLICY "serres_select_shared" ON public.serres
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "serres_write_admin" ON public.serres;
    CREATE POLICY "serres_write_admin" ON public.serres
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- OUVRIERS (partagé Admin, Caporaux, Lecteur)
  IF to_regclass('public.ouvriers') IS NOT NULL THEN
    DROP POLICY IF EXISTS "ouvriers_select_shared" ON public.ouvriers;
    CREATE POLICY "ouvriers_select_shared" ON public.ouvriers
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "ouvriers_insert_writer" ON public.ouvriers;
    CREATE POLICY "ouvriers_insert_writer" ON public.ouvriers
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_caporal_contractuel_or_admin()
      );

    DROP POLICY IF EXISTS "ouvriers_update_admin" ON public.ouvriers;
    CREATE POLICY "ouvriers_update_admin" ON public.ouvriers
      FOR UPDATE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_caporal_contractuel_or_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_caporal_contractuel_or_admin());

    DROP POLICY IF EXISTS "ouvriers_delete_admin" ON public.ouvriers;
    CREATE POLICY "ouvriers_delete_admin" ON public.ouvriers
      FOR DELETE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- TACHES (partagé par toute l'entreprise)
  IF to_regclass('public.taches') IS NOT NULL THEN
    DROP POLICY IF EXISTS "taches_select_shared" ON public.taches;
    CREATE POLICY "taches_select_shared" ON public.taches
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "taches_write_admin" ON public.taches;
    CREATE POLICY "taches_write_admin" ON public.taches
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- TACHE_SERRES (table principale côté supabaseSync)
  IF to_regclass('public.tache_serres') IS NOT NULL THEN
    DROP POLICY IF EXISTS "tache_serres_select_shared" ON public.tache_serres;
    CREATE POLICY "tache_serres_select_shared" ON public.tache_serres
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "tache_serres_write_admin" ON public.tache_serres;
    CREATE POLICY "tache_serres_write_admin" ON public.tache_serres
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- TACHE_SERRE_CONFIGS (compatibilité schéma alternatif)
  IF to_regclass('public.tache_serre_configs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "tache_serre_cfg_select_shared" ON public.tache_serre_configs;
    CREATE POLICY "tache_serre_cfg_select_shared" ON public.tache_serre_configs
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "tache_serre_cfg_write_admin" ON public.tache_serre_configs;
    CREATE POLICY "tache_serre_cfg_write_admin" ON public.tache_serre_configs
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- OUVRIER_DOMAINE_AFFECTATIONS
  IF to_regclass('public.ouvrier_domaine_affectations') IS NOT NULL THEN
    DROP POLICY IF EXISTS "ouv_dom_aff_select_shared" ON public.ouvrier_domaine_affectations;
    CREATE POLICY "ouv_dom_aff_select_shared" ON public.ouvrier_domaine_affectations
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "ouv_dom_aff_write_caporal" ON public.ouvrier_domaine_affectations;
    CREATE POLICY "ouv_dom_aff_write_caporal" ON public.ouvrier_domaine_affectations
      FOR ALL TO authenticated
      USING (
        public.is_company_member(company_id)
        AND public.is_caporal_contractuel_or_admin()
      )
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_caporal_contractuel_or_admin()
      );
  END IF;

  -- POINTAGES
  IF to_regclass('public.pointages') IS NOT NULL THEN
    DROP POLICY IF EXISTS "pointages_select_company" ON public.pointages;
    CREATE POLICY "pointages_select_company" ON public.pointages
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "pointages_insert_caporal" ON public.pointages;
    CREATE POLICY "pointages_insert_caporal" ON public.pointages
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_any_caporal_or_admin()
        AND public.is_domaine_authorized(domaine_id)
      );

    DROP POLICY IF EXISTS "pointages_update_caporal" ON public.pointages;
    CREATE POLICY "pointages_update_caporal" ON public.pointages
      FOR UPDATE TO authenticated
      USING (
        public.is_company_member(company_id)
        AND public.is_any_caporal_or_admin()
        AND public.is_domaine_authorized(domaine_id)
      )
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_any_caporal_or_admin()
        AND public.is_domaine_authorized(domaine_id)
      );

    DROP POLICY IF EXISTS "pointages_delete_admin" ON public.pointages;
    CREATE POLICY "pointages_delete_admin" ON public.pointages
      FOR DELETE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- AFFECTATIONS
  IF to_regclass('public.affectations') IS NOT NULL THEN
    DROP POLICY IF EXISTS "affectations_select_company" ON public.affectations;
    CREATE POLICY "affectations_select_company" ON public.affectations
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "affectations_insert_caporal" ON public.affectations;
    CREATE POLICY "affectations_insert_caporal" ON public.affectations
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_any_caporal_or_admin()
        AND public.is_domaine_authorized(domaine_id)
      );

    DROP POLICY IF EXISTS "affectations_update_caporal" ON public.affectations;
    CREATE POLICY "affectations_update_caporal" ON public.affectations
      FOR UPDATE TO authenticated
      USING (
        public.is_company_member(company_id)
        AND public.is_any_caporal_or_admin()
        AND public.is_domaine_authorized(domaine_id)
      )
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_any_caporal_or_admin()
        AND public.is_domaine_authorized(domaine_id)
      );

    DROP POLICY IF EXISTS "affectations_delete_admin" ON public.affectations;
    CREATE POLICY "affectations_delete_admin" ON public.affectations
      FOR DELETE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- RECOLTE_ENTRIES (visibilité partagée par toute l'entreprise sans filtre created_by_id)
  IF to_regclass('public.recolte_entries') IS NOT NULL THEN
    DROP POLICY IF EXISTS "recolte_select" ON public.recolte_entries;
    CREATE POLICY "recolte_select" ON public.recolte_entries
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "recolte_insert" ON public.recolte_entries;
    CREATE POLICY "recolte_insert" ON public.recolte_entries
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND (
          public.is_admin()
          OR (
            public.is_caporal_classique()
            AND COALESCE(import_source, '') <> 'photo_ocr'
          )
        )
      );

    DROP POLICY IF EXISTS "recolte_update" ON public.recolte_entries;
    CREATE POLICY "recolte_update" ON public.recolte_entries
      FOR UPDATE TO authenticated
      USING (
        public.is_company_member(company_id)
        AND (public.is_admin() OR public.is_caporal_classique())
      )
      WITH CHECK (
        public.is_company_member(company_id)
        AND (public.is_admin() OR public.is_caporal_classique())
      );

    DROP POLICY IF EXISTS "recolte_delete" ON public.recolte_entries;
    CREATE POLICY "recolte_delete" ON public.recolte_entries
      FOR DELETE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- GAZOIL_CONFIG & GAZOIL_CONFIGS
  IF to_regclass('public.gazoil_config') IS NOT NULL THEN
    DROP POLICY IF EXISTS "gazoil_config_select_shared" ON public.gazoil_config;
    CREATE POLICY "gazoil_config_select_shared" ON public.gazoil_config
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "gazoil_config_write_admin" ON public.gazoil_config;
    CREATE POLICY "gazoil_config_write_admin" ON public.gazoil_config
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  IF to_regclass('public.gazoil_configs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "gazoil_configs_select_shared" ON public.gazoil_configs;
    CREATE POLICY "gazoil_configs_select_shared" ON public.gazoil_configs
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "gazoil_configs_write_admin" ON public.gazoil_configs;
    CREATE POLICY "gazoil_configs_write_admin" ON public.gazoil_configs
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- GAZOIL_MOUVEMENTS
  IF to_regclass('public.gazoil_mouvements') IS NOT NULL THEN
    DROP POLICY IF EXISTS "gazoil_select" ON public.gazoil_mouvements;
    CREATE POLICY "gazoil_select" ON public.gazoil_mouvements
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "gazoil_write_admin" ON public.gazoil_mouvements;
    CREATE POLICY "gazoil_write_admin" ON public.gazoil_mouvements
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- HEURES_SUPPLEMENTAIRES
  IF to_regclass('public.heures_supplementaires') IS NOT NULL THEN
    DROP POLICY IF EXISTS "heures_supp_select" ON public.heures_supplementaires;
    CREATE POLICY "heures_supp_select" ON public.heures_supplementaires
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "heures_supp_write_admin" ON public.heures_supplementaires;
    CREATE POLICY "heures_supp_write_admin" ON public.heures_supplementaires
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- TACHES_SUPPLEMENTAIRES
  IF to_regclass('public.taches_supplementaires') IS NOT NULL THEN
    DROP POLICY IF EXISTS "taches_supp_select" ON public.taches_supplementaires;
    CREATE POLICY "taches_supp_select" ON public.taches_supplementaires
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "taches_supp_write_admin" ON public.taches_supplementaires;
    CREATE POLICY "taches_supp_write_admin" ON public.taches_supplementaires
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- STOCK_PRODUITS & STOCK_MOUVEMENTS
  IF to_regclass('public.stock_produits') IS NOT NULL THEN
    DROP POLICY IF EXISTS "stock_prod_select" ON public.stock_produits;
    CREATE POLICY "stock_prod_select" ON public.stock_produits
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "stock_prod_write_admin" ON public.stock_produits;
    CREATE POLICY "stock_prod_write_admin" ON public.stock_produits
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  IF to_regclass('public.stock_mouvements') IS NOT NULL THEN
    DROP POLICY IF EXISTS "stock_mvt_select" ON public.stock_mouvements;
    CREATE POLICY "stock_mvt_select" ON public.stock_mouvements
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "stock_mvt_write_admin" ON public.stock_mouvements;
    CREATE POLICY "stock_mvt_write_admin" ON public.stock_mouvements
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- CONTRACTUELS
  IF to_regclass('public.contractuels_contrats') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_contrats_select" ON public.contractuels_contrats;
    CREATE POLICY "contractuels_contrats_select" ON public.contractuels_contrats
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));
  END IF;

  IF to_regclass('public.contractuels_ouvriers') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_ouvriers_select" ON public.contractuels_ouvriers;
    CREATE POLICY "contractuels_ouvriers_select" ON public.contractuels_ouvriers
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));
  END IF;

  IF to_regclass('public.contractuels_pointages') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_pointages_select" ON public.contractuels_pointages;
    CREATE POLICY "contractuels_pointages_select" ON public.contractuels_pointages
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));
  END IF;

  IF to_regclass('public.contractuels_activites') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_activites_select" ON public.contractuels_activites;
    CREATE POLICY "contractuels_activites_select" ON public.contractuels_activites
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));
  END IF;

  IF to_regclass('public.contractuels_validation_logs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_logs_select" ON public.contractuels_validation_logs;
    CREATE POLICY "contractuels_logs_select" ON public.contractuels_validation_logs
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));
  END IF;

  -- PAIEMENT
  IF to_regclass('public.paiement_tariffs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "paiement_tariffs_select_shared" ON public.paiement_tariffs;
    CREATE POLICY "paiement_tariffs_select_shared" ON public.paiement_tariffs
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "paiement_tariffs_write_admin" ON public.paiement_tariffs;
    CREATE POLICY "paiement_tariffs_write_admin" ON public.paiement_tariffs
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  IF to_regclass('public.paiement_export_snapshots') IS NOT NULL THEN
    DROP POLICY IF EXISTS "paiement_snapshots_select_shared" ON public.paiement_export_snapshots;
    CREATE POLICY "paiement_snapshots_select_shared" ON public.paiement_export_snapshots
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "paiement_snapshots_write_admin" ON public.paiement_export_snapshots;
    CREATE POLICY "paiement_snapshots_write_admin" ON public.paiement_export_snapshots
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  IF to_regclass('public.paiement_day_overrides') IS NOT NULL THEN
    DROP POLICY IF EXISTS "paiement_overrides_select_shared" ON public.paiement_day_overrides;
    CREATE POLICY "paiement_overrides_select_shared" ON public.paiement_day_overrides
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "paiement_overrides_write_admin" ON public.paiement_day_overrides;
    CREATE POLICY "paiement_overrides_write_admin" ON public.paiement_day_overrides
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 7. PUBLICATION REALTIME ADDITIVE ET IDEMPOTENTE
-- ---------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  rt_tables TEXT[] := ARRAY[
    'domaines',
    'serres',
    'ouvriers',
    'taches',
    'pointages',
    'affectations',
    'tache_serres',
    'tache_serre_configs',
    'ouvrier_domaine_affectations',
    'recolte_entries',
    'gazoil_config',
    'gazoil_configs',
    'gazoil_mouvements',
    'heures_supplementaires',
    'taches_supplementaires',
    'stock_produits',
    'stock_mouvements',
    'contractuels_contrats',
    'contractuels_ouvriers',
    'contractuels_pointages',
    'contractuels_activites',
    'paiement_tariffs',
    'paiement_export_snapshots',
    'paiement_day_overrides'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY rt_tables LOOP
      IF to_regclass('public.' || tbl) IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL', tbl);
        IF NOT EXISTS (
          SELECT 1
          FROM pg_publication_tables
          WHERE pubname = 'supabase_realtime'
            AND schemaname = 'public'
            AND tablename = tbl
        ) THEN
          EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;

COMMIT;
