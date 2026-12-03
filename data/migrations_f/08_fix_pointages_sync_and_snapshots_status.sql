-- ============================================================================
-- 08_fix_pointages_sync_and_snapshots_status.sql
-- MISSION CORRECTIVE POINTAGE MATIN / SYNCHRONISATION / WHATSAPP / PAIEMENT
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Supabase    : kqlksjvtwcwovfgxijab
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS VALIDATION ADMINISTRATEUR)
-- SÉCURITÉ :
--   * 100 % additif et idempotent (IF NOT EXISTS / CREATE OR REPLACE).
--   * Zéro DROP TABLE, zéro TRUNCATE, zéro DELETE de données métier.
-- ============================================================================

BEGIN;

-- 1. Alignement additif de public.pointages avec les 20 colonnes normalisées par le client
DO $$
BEGIN
  IF to_regclass('public.pointages') IS NOT NULL THEN
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS tache_id TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS domaine_id TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS serre_id TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS serre_nom TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS heure TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS timestamp BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS prix NUMERIC(10, 2);
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS tarif_excep NUMERIC(10, 2);
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS remuneration NUMERIC(10, 2);
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS created_by_id TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS created_by_nom TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS created_by_role TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS source_role TEXT;
    ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_pointages_company_date_ouvrier_domaine
      ON public.pointages(company_id, date, ouvrier_id, domaine_id);
  END IF;
END $$;

-- 2. Alignement additif de public.affectations avec les 20 colonnes normalisées par le client
DO $$
BEGIN
  IF to_regclass('public.affectations') IS NOT NULL THEN
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS domaine_id TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serre_id TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serre_nom TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serres_ids JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS serres_noms JSONB DEFAULT '[]'::jsonb;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS prix NUMERIC(10, 2);
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS tarif_excep NUMERIC(10, 2);
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS remuneration NUMERIC(10, 2);
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS created_by_id TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS created_by_nom TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS created_by_role TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS source_role TEXT;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS timestamp BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_affectations_company_date_ouvrier_domaine
      ON public.affectations(company_id, date, ouvrier_id, domaine_id);
  END IF;
END $$;

-- 3. Ajout du statut BROUILLON / VALIDÉE sur public.paiement_export_snapshots
--    Les exports historiques sans statut héritent automatiquement du statut immuable 'VALIDÉE'.
DO $$
BEGIN
  IF to_regclass('public.paiement_export_snapshots') IS NOT NULL THEN
    ALTER TABLE public.paiement_export_snapshots
      ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'VALIDÉE';

    UPDATE public.paiement_export_snapshots
    SET status = 'VALIDÉE'
    WHERE status IS NULL OR BTRIM(status) = '';

    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.paiement_export_snapshots'::regclass
        AND conname = 'chk_paiement_snapshots_status'
    ) THEN
      ALTER TABLE public.paiement_export_snapshots
        ADD CONSTRAINT chk_paiement_snapshots_status
        CHECK (status IN ('BROUILLON', 'VALIDÉE'));
    END IF;

    CREATE INDEX IF NOT EXISTS idx_paiement_snapshots_company_date_status
      ON public.paiement_export_snapshots(company_id, date_iso DESC, status, exported_at DESC);
  END IF;
END $$;

-- 4. Garde d'immuabilité stricte côté PostgreSQL pour tout snapshot de paiement VALIDÉE
CREATE OR REPLACE FUNCTION public.prevent_mutation_of_validated_paiement_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'VALIDÉE' THEN
    RAISE EXCEPTION 'Un snapshot de paiement VALIDÉE (%) est strictement immuable.', OLD.id;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.paiement_export_snapshots') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_trigger
      WHERE tgrelid = 'public.paiement_export_snapshots'::regclass
        AND tgname = 'trg_paiement_snapshots_immutable_validee'
    ) THEN
      CREATE TRIGGER trg_paiement_snapshots_immutable_validee
        BEFORE UPDATE OR DELETE ON public.paiement_export_snapshots
        FOR EACH ROW
        EXECUTE FUNCTION public.prevent_mutation_of_validated_paiement_snapshot();
    END IF;
  END IF;
END $$;

-- 5. Rafraîchir le cache schéma PostgREST après application manuelle
NOTIFY pgrst, 'reload schema';

COMMIT;
