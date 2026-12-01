-- ============================================================================
-- 00_prechecks_readonly.sql
-- PHASE F : VÉRIFICATION PRÉ-MIGRATION STRICTEMENT EN LECTURE SEULE
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (À exécuter manuellement dans Supabase SQL Editor)
-- RÈGLE  : AUCUNE MODIFICATION, AUCUN INSERT/UPDATE/DELETE/DDL
-- ============================================================================

-- 1. Inventaire des tables attendues dans public
WITH expected_tables(table_name) AS (
  VALUES
    ('companies'),
    ('profiles'),
    ('domaines'),
    ('serres'),
    ('ouvriers'),
    ('taches'),
    ('pointages'),
    ('affectations'),
    ('tache_serres'),
    ('tache_serre_configs'),
    ('ouvrier_domaine_affectations'),
    ('recolte_entries'),
    ('recolte_photo_import_batches'),
    ('gazoil_config'),
    ('gazoil_configs'),
    ('gazoil_mouvements'),
    ('heures_supplementaires'),
    ('taches_supplementaires'),
    ('stock_produits'),
    ('stock_mouvements'),
    ('contractuels_contrats'),
    ('contractuels_ouvriers'),
    ('contractuels_pointages'),
    ('contractuels_activites'),
    ('contractuels_validation_logs'),
    ('paiement_tariffs'),
    ('paiement_export_snapshots'),
    ('paiement_day_overrides')
)
SELECT
  e.table_name,
  (t.tablename IS NOT NULL) AS exists_in_public,
  COALESCE(c.relrowsecurity, FALSE) AS rls_enabled
FROM expected_tables e
LEFT JOIN pg_tables t
  ON t.schemaname = 'public' AND t.tablename = e.table_name
LEFT JOIN pg_class c
  ON c.relname = e.table_name
  AND c.relnamespace = 'public'::regnamespace
ORDER BY e.table_name;

-- 2. Vérification des colonnes critiques (types et présence)
SELECT
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN (
    'profiles',
    'ouvrier_domaine_affectations',
    'affectations',
    'pointages',
    'recolte_entries',
    'heures_supplementaires',
    'taches_supplementaires',
    'stock_mouvements',
    'contractuels_pointages',
    'paiement_day_overrides'
  )
ORDER BY table_name, ordinal_position;

-- 3. Contraintes CHECK / FK / UNIQUE existantes sur profiles et stock_mouvements
SELECT
  cl.relname AS table_name,
  co.conname AS constraint_name,
  co.contype AS constraint_type,
  pg_get_constraintdef(co.oid) AS definition
FROM pg_constraint co
JOIN pg_class cl ON cl.oid = co.conrelid
WHERE cl.relnamespace = 'public'::regnamespace
  AND cl.relname IN ('profiles', 'stock_mouvements', 'recolte_entries', 'ouvrier_domaine_affectations')
ORDER BY cl.relname, co.contype, co.conname;

-- 4. Valeurs réelles des rôles et statuts dans public.profiles
SELECT
  COALESCE(company_id, '<NULL>') AS company_id,
  COALESCE(role, '<NULL>') AS role,
  COALESCE(module_attribue, '<NULL>') AS module_attribue,
  COALESCE(actif, TRUE) AS actif,
  COUNT(*) AS profiles_count
FROM public.profiles
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4;

-- 5. Fonctions helper RLS déjà existantes
SELECT
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS args,
  p.prosecdef AS is_security_definer,
  p.provolatile AS volatility
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'get_my_company_id',
    'get_my_role',
    'get_user_company_id',
    'is_active_user',
    'is_not_lecteur',
    'is_company_member',
    'is_admin',
    'is_lecteur',
    'is_active_caporal_contractuel',
    'is_caporal_contractuelles_legacy',
    'is_caporal_classique',
    'is_caporal_contractuel_or_admin',
    'is_any_caporal_or_admin',
    'is_active_company_admin',
    'commit_recolte_photo_import',
    'void_recolte_photo_batches_if_empty'
  )
ORDER BY p.proname;

-- 6. Inspection complète des policies RLS existantes
SELECT
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual AS using_expr,
  with_check AS with_check_expr
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- 7. Détection des lignes orphelines avec company_id NULL ou vide
SELECT 'domaines' AS table_name, COUNT(*) AS null_company_rows FROM public.domaines WHERE company_id IS NULL OR BTRIM(company_id) = ''
UNION ALL
SELECT 'serres', COUNT(*) FROM public.serres WHERE company_id IS NULL OR BTRIM(company_id) = ''
UNION ALL
SELECT 'ouvriers', COUNT(*) FROM public.ouvriers WHERE company_id IS NULL OR BTRIM(company_id) = ''
UNION ALL
SELECT 'taches', COUNT(*) FROM public.taches WHERE company_id IS NULL OR BTRIM(company_id) = ''
UNION ALL
SELECT 'pointages', COUNT(*) FROM public.pointages WHERE company_id IS NULL OR BTRIM(company_id) = ''
UNION ALL
SELECT 'affectations', COUNT(*) FROM public.affectations WHERE company_id IS NULL OR BTRIM(company_id) = ''
UNION ALL
SELECT 'recolte_entries', COUNT(*) FROM public.recolte_entries WHERE company_id IS NULL OR BTRIM(company_id) = '';

-- 8. Vérification des tables publiées dans supabase_realtime
SELECT schemaname, tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
ORDER BY tablename;
