# Ordre d'exécution manuelle du Pack Migration Supabase (`data/migrations_f/`)

**Statut actuel :** `GÉNÉRÉ SEULEMENT` — **Aucun fichier SQL de ce dossier n'a été exécuté automatiquement sur la base Supabase `kqlksjvtwcwovfgxijab`.**

## Règles préalables obligatoires
1. Ne lancer les scripts qu'après vérification d'une sauvegarde complète récente (`backup_f1_supabase_cie_lahcen_pointeur_*.json` ou `pg_dump`).
2. Toujours exécuter d'abord `00_prechecks_readonly.sql` dans Supabase SQL Editor et archiver ses résultats.
3. Tous les scripts `01` à `06` sont additifs, idempotents (`IF NOT EXISTS`, `CREATE OR REPLACE`) et exempts de tout `DROP TABLE`, `TRUNCATE` ou `DELETE` sur les données métier.

## Ordre exact d'exécution

1. `00_prechecks_readonly.sql` *(lecture seule — obligatoire avant toute écriture)*
2. `01_schema_core_and_referentiels.sql` *(tables socles `companies`, `domaines`, `serres`, `ouvriers`, `taches`, `pointages`, `affectations`, `tache_serres`, `tache_serre_configs`, `ouvrier_domaine_affectations` + index corrigés)*
3. `02_profiles_rbac_and_helpers.sql` *(colonnes `profiles`, contrainte `profiles_role_check` sur les 5 rôles, fonctions RLS `SECURITY DEFINER` sans exception codée en dur)*
4. `03_recolte_photo_import_and_rpcs.sql` *(`recolte_entries`, `recolte_photo_import_batches`, RPC `commit_recolte_photo_import` et `void_recolte_photo_batches_if_empty`)*
5. `04_supplementaires_gazoil_and_stock.sql` *(`heures_supplementaires` V2, `taches_supplementaires`, `gazoil_config`, `gazoil_configs`, `gazoil_mouvements`, `stock_produits`, `stock_mouvements` avec `stock_quantite_check` et déblocage FK `created_by_id`)*
6. `05_contractuels_and_paiement.sql` *(`contractuels_*`, `paiement_tariffs`, `paiement_export_snapshots`, `paiement_day_overrides`)*
7. `06_rls_shared_company_and_lecteur_readonly.sql` *(RLS activé, politiques partagées entreprise par rôle, verrou `RESTRICTIVE` lecteur avec `OR` PostgreSQL valide, publication `supabase_realtime`)*
8. `07_postchecks_and_rollback.sql` *(audit lecture seule post-exécution + plan de retour arrière non destructif)*
9. `08_fix_pointages_sync_and_snapshots_status.sql` *(additif/idempotent : colonnes `pointages` & `affectations`, index multi-domaines, colonne `status` `BROUILLON`/`VALIDÉE` et verrou d'immuabilité sur `paiement_export_snapshots`)*

