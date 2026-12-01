-- ============================================================================
-- 07_postchecks_and_rollback.sql
-- PHASE F : VÉRIFICATIONS POST-MIGRATION & NOTES DE RETOUR ARRIÈRE SÛR
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE)
-- ============================================================================

-- 1. Vérifier que les 28 tables existent et ont RLS activé
WITH expected_tables(table_name) AS (
  VALUES
    ('companies'), ('profiles'), ('domaines'), ('serres'), ('ouvriers'),
    ('taches'), ('pointages'), ('affectations'), ('tache_serres'),
    ('tache_serre_configs'), ('ouvrier_domaine_affectations'),
    ('recolte_entries'), ('recolte_photo_import_batches'),
    ('gazoil_config'), ('gazoil_configs'), ('gazoil_mouvements'),
    ('heures_supplementaires'), ('taches_supplementaires'),
    ('stock_produits'), ('stock_mouvements'),
    ('contractuels_contrats'), ('contractuels_ouvriers'),
    ('contractuels_pointages'), ('contractuels_activites'),
    ('contractuels_validation_logs'),
    ('paiement_tariffs'), ('paiement_export_snapshots'), ('paiement_day_overrides')
)
SELECT
  e.table_name,
  (t.tablename IS NOT NULL) AS exists_in_public,
  COALESCE(c.relrowsecurity, FALSE) AS rls_enabled
FROM expected_tables e
LEFT JOIN pg_tables t ON t.schemaname = 'public' AND t.tablename = e.table_name
LEFT JOIN pg_class c ON c.relname = e.table_name AND c.relnamespace = 'public'::regnamespace
ORDER BY e.table_name;

-- 2. Vérifier l'absence de filtre username codé en dur dans les policies et RPC
SELECT tablename, policyname
FROM pg_policies
WHERE schemaname = 'public'
  AND (COALESCE(qual, '') ILIKE '%tariq%' OR COALESCE(with_check, '') ILIKE '%tariq%');

SELECT proname
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND pg_get_functiondef(p.oid) ILIKE '%tariq%';

-- 3. Vérifier la présence des politiques RESTRICTIVE lecteur sur toutes les tables
SELECT tablename, COUNT(*) AS restrictive_lecteur_policies
FROM pg_policies
WHERE schemaname = 'public'
  AND permissive = 'RESTRICTIVE'
  AND policyname IN ('lecteur_block_insert', 'lecteur_block_update', 'lecteur_block_delete')
GROUP BY tablename
ORDER BY tablename;

-- 4. Vérifier la présence des 2 RPC Photo OCR
SELECT proname, pg_get_function_identity_arguments(oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND proname IN ('commit_recolte_photo_import', 'void_recolte_photo_batches_if_empty')
ORDER BY proname;

-- ============================================================================
-- PLAN DE RETOUR ARRIÈRE NON DESTRUCTIF (EN CAS D'INCIDENT POST-EXÉCUTION)
-- ============================================================================
-- * NE JAMAIS EXÉCUTER DE DROP TABLE / TRUNCATE / DELETE.
-- * En cas de blocage sur une nouvelle politique RLS :
--   1) Restaurer temporairement la politique précédente à partir des exports
--      pg_policies collectés lors de l'étape 00_prechecks_readonly.sql.
--   2) Vérifier le profil (company_id, role, actif) de l'utilisateur concerné.
-- * Toutes les tables/colonnes ajoutées (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS)
--   sont 100 % rétro-compatibles avec les versions antérieures de l'application.
