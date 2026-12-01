-- ============================================================================
-- 06_rls_shared_company_and_lecteur_readonly.sql
-- PHASE F : ACTIVATION RLS, VISIBILITÉ PARTAGÉE ENTREPRISE, REALTIME & LECTEUR
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE DES PRECHECKS)
-- CORRECTIFS APPLIQUÉS :
--   * Syntaxe PostgreSQL 100 % conforme (OR logique uniquement, jamais ||).
--   * Zéro exception par username codé en dur.
--   * Verrou RESTRICTIVE sur INSERT / UPDATE / DELETE pour 'lecteur' sur toutes les tables.
--   * Visibilité SELECT partagée au sein de company_id = get_my_company_id().
--   * Activation idempotente de supabase_realtime + REPLICA IDENTITY FULL.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. VERROU RESTRICTIF UNIVERSEL LECTEUR + ENABLE RLS SUR LES 28 TABLES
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
    'recolte_photo_import_batches',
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
-- 2. POLITIQUES RLS PARTAGÉES PAR ENTREPRISE & STRICTES PAR RÔLE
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

  -- DOMAINES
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

  -- SERRES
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

  -- OUVRIERS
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

  -- TACHES
  IF to_regclass('public.taches') IS NOT NULL THEN
    DROP POLICY IF EXISTS "taches_select_shared" ON public.taches;
    CREATE POLICY "taches_select_shared" ON public.taches
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "taches_insert_writer" ON public.taches;
    CREATE POLICY "taches_insert_writer" ON public.taches
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_caporal_contractuel_or_admin()
      );

    DROP POLICY IF EXISTS "taches_update_admin" ON public.taches;
    CREATE POLICY "taches_update_admin" ON public.taches
      FOR UPDATE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());

    DROP POLICY IF EXISTS "taches_delete_admin" ON public.taches;
    CREATE POLICY "taches_delete_admin" ON public.taches
      FOR DELETE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- TACHE_SERRES & TACHE_SERRE_CONFIGS
  IF to_regclass('public.tache_serres') IS NOT NULL THEN
    DROP POLICY IF EXISTS "tache_serres_select_shared" ON public.tache_serres;
    CREATE POLICY "tache_serres_select_shared" ON public.tache_serres
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "tache_serres_write_admin" ON public.tache_serres;
    CREATE POLICY "tache_serres_write_admin" ON public.tache_serres
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_caporal_contractuel_or_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_caporal_contractuel_or_admin());
  END IF;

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
    DROP POLICY IF EXISTS "oda_select_company" ON public.ouvrier_domaine_affectations;
    DROP POLICY IF EXISTS "ouv_dom_aff_select_shared" ON public.ouvrier_domaine_affectations;
    CREATE POLICY "ouv_dom_aff_select_shared" ON public.ouvrier_domaine_affectations
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "ouv_dom_aff_write_caporal" ON public.ouvrier_domaine_affectations;
    CREATE POLICY "ouv_dom_aff_write_caporal" ON public.ouvrier_domaine_affectations
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_caporal_contractuel_or_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_caporal_contractuel_or_admin());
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

  -- RECOLTE_ENTRIES (visibilité partagée sans filtre created_by_id, OR logique strict)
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
            AND COALESCE(import_source, 'manual') <> 'photo_ocr'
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

    DROP POLICY IF EXISTS "recolte_entries_photo_admin_only_insert" ON public.recolte_entries;
    CREATE POLICY "recolte_entries_photo_admin_only_insert" ON public.recolte_entries
      AS RESTRICTIVE FOR INSERT TO authenticated
      WITH CHECK (
        (
          COALESCE(import_source, 'manual') <> 'photo_ocr'
          AND import_batch_id IS NULL
          AND photo_content_signature IS NULL
          AND photo_raw_hash IS NULL
        )
        OR (public.is_company_member(company_id) AND public.is_admin())
      );

    DROP POLICY IF EXISTS "recolte_entries_photo_admin_only_update" ON public.recolte_entries;
    CREATE POLICY "recolte_entries_photo_admin_only_update" ON public.recolte_entries
      AS RESTRICTIVE FOR UPDATE TO authenticated
      USING (
        (
          COALESCE(import_source, 'manual') <> 'photo_ocr'
          AND import_batch_id IS NULL
          AND photo_content_signature IS NULL
          AND photo_raw_hash IS NULL
        )
        OR (public.is_company_member(company_id) AND public.is_admin())
      )
      WITH CHECK (
        (
          COALESCE(import_source, 'manual') <> 'photo_ocr'
          AND import_batch_id IS NULL
          AND photo_content_signature IS NULL
          AND photo_raw_hash IS NULL
        )
        OR (public.is_company_member(company_id) AND public.is_admin())
      );

    DROP POLICY IF EXISTS "recolte_entries_photo_admin_only_delete" ON public.recolte_entries;
    CREATE POLICY "recolte_entries_photo_admin_only_delete" ON public.recolte_entries
      AS RESTRICTIVE FOR DELETE TO authenticated
      USING (
        (
          COALESCE(import_source, 'manual') <> 'photo_ocr'
          AND import_batch_id IS NULL
          AND photo_content_signature IS NULL
          AND photo_raw_hash IS NULL
        )
        OR (public.is_company_member(company_id) AND public.is_admin())
      );
  END IF;

  -- RECOLTE_PHOTO_IMPORT_BATCHES (Admin entreprise uniquement)
  IF to_regclass('public.recolte_photo_import_batches') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Admin reads own company photo import batches" ON public.recolte_photo_import_batches;
    CREATE POLICY "Admin reads own company photo import batches" ON public.recolte_photo_import_batches
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin());

    DROP POLICY IF EXISTS "Admin inserts own company photo import batches" ON public.recolte_photo_import_batches;
    CREATE POLICY "Admin inserts own company photo import batches" ON public.recolte_photo_import_batches
      FOR INSERT TO authenticated
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());

    DROP POLICY IF EXISTS "Admin updates own company photo import batches" ON public.recolte_photo_import_batches;
    CREATE POLICY "Admin updates own company photo import batches" ON public.recolte_photo_import_batches
      FOR UPDATE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  -- GAZOIL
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

  -- SUPPLÉMENTAIRES (Admin + Lecteur en lecture, Admin en écriture)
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

  -- STOCK PRO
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

  -- CONTRACTUELLES (SELECT partagé entreprise, écritures Admin / Caporal Contractuelles)
  IF to_regclass('public.contractuels_contrats') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_contrats_select" ON public.contractuels_contrats;
    CREATE POLICY "contractuels_contrats_select" ON public.contractuels_contrats
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "contractuels_contrats_write" ON public.contractuels_contrats;
    CREATE POLICY "contractuels_contrats_write" ON public.contractuels_contrats
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_contractuels_writer())
      WITH CHECK (public.is_company_member(company_id) AND public.is_contractuels_writer());
  END IF;

  IF to_regclass('public.contractuels_ouvriers') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_ouvriers_select" ON public.contractuels_ouvriers;
    CREATE POLICY "contractuels_ouvriers_select" ON public.contractuels_ouvriers
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "contractuels_ouvriers_write" ON public.contractuels_ouvriers;
    CREATE POLICY "contractuels_ouvriers_write" ON public.contractuels_ouvriers
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_contractuels_writer())
      WITH CHECK (public.is_company_member(company_id) AND public.is_contractuels_writer());
  END IF;

  IF to_regclass('public.contractuels_pointages') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_pointages_select" ON public.contractuels_pointages;
    CREATE POLICY "contractuels_pointages_select" ON public.contractuels_pointages
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "contractuels_pointages_write" ON public.contractuels_pointages;
    CREATE POLICY "contractuels_pointages_write" ON public.contractuels_pointages
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_contractuels_writer())
      WITH CHECK (public.is_company_member(company_id) AND public.is_contractuels_writer());
  END IF;

  IF to_regclass('public.contractuels_activites') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_activites_select" ON public.contractuels_activites;
    CREATE POLICY "contractuels_activites_select" ON public.contractuels_activites
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "contractuels_activites_write" ON public.contractuels_activites;
    CREATE POLICY "contractuels_activites_write" ON public.contractuels_activites
      FOR ALL TO authenticated
      USING (public.is_company_member(company_id) AND public.is_contractuels_writer())
      WITH CHECK (public.is_company_member(company_id) AND public.is_contractuels_writer());
  END IF;

  IF to_regclass('public.contractuels_validation_logs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "contractuels_logs_select" ON public.contractuels_validation_logs;
    CREATE POLICY "contractuels_logs_select" ON public.contractuels_validation_logs
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id));

    DROP POLICY IF EXISTS "contractuels_logs_insert" ON public.contractuels_validation_logs;
    CREATE POLICY "contractuels_logs_insert" ON public.contractuels_validation_logs
      FOR INSERT TO authenticated
      WITH CHECK (
        public.is_company_member(company_id)
        AND public.is_contractuels_writer()
        AND (
          public.is_admin()
          OR action IN ('CREATION', 'MODIFICATION', 'SOUMISSION')
        )
      );
  END IF;

  -- PAIEMENT & TARIFS (lecture Admin/Lecteur, écriture Admin, snapshots immuables sans DELETE client)
  IF to_regclass('public.paiement_tariffs') IS NOT NULL THEN
    DROP POLICY IF EXISTS "paiement_tariffs_select_shared" ON public.paiement_tariffs;
    CREATE POLICY "paiement_tariffs_select_shared" ON public.paiement_tariffs
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "paiement_tariffs_insert_admin" ON public.paiement_tariffs;
    CREATE POLICY "paiement_tariffs_insert_admin" ON public.paiement_tariffs
      FOR INSERT TO authenticated
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());

    DROP POLICY IF EXISTS "paiement_tariffs_update_admin" ON public.paiement_tariffs;
    CREATE POLICY "paiement_tariffs_update_admin" ON public.paiement_tariffs
      FOR UPDATE TO authenticated
      USING (public.is_company_member(company_id) AND public.is_admin())
      WITH CHECK (public.is_company_member(company_id) AND public.is_admin());
  END IF;

  IF to_regclass('public.paiement_export_snapshots') IS NOT NULL THEN
    DROP POLICY IF EXISTS "paiement_snapshots_select_shared" ON public.paiement_export_snapshots;
    CREATE POLICY "paiement_snapshots_select_shared" ON public.paiement_export_snapshots
      FOR SELECT TO authenticated
      USING (public.is_company_member(company_id) AND (public.is_admin() OR public.is_lecteur()));

    DROP POLICY IF EXISTS "paiement_snapshots_insert_admin" ON public.paiement_export_snapshots;
    CREATE POLICY "paiement_snapshots_insert_admin" ON public.paiement_export_snapshots
      FOR INSERT TO authenticated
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
-- 3. PUBLICATION REALTIME ADDITIVE & IDEMPOTENTE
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
