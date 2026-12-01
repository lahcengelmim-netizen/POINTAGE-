-- ============================================================================
-- 05_contractuels_and_paiement.sql
-- PHASE F : MODULE CONTRACTUELLES V2 & MODULE EXPORT PAIEMENT EXCEL
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE DES PRECHECKS)
-- ============================================================================

BEGIN;

-- 1. Contrats Contractuels
CREATE TABLE IF NOT EXISTS public.contractuels_contrats (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  code TEXT,
  designation TEXT NOT NULL,
  prix_unitaire NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (prix_unitaire >= 0),
  unite TEXT NOT NULL DEFAULT 'JOUR',
  mode_remuneration TEXT NOT NULL DEFAULT 'JOUR'
    CHECK (mode_remuneration IN ('JOUR', 'TACHE', 'UNITE', 'HEURE')),
  domaine_id TEXT,
  description TEXT,
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contractuels_contrats_company
  ON public.contractuels_contrats(company_id, actif);

-- 2. Ouvriers Contractuels
CREATE TABLE IF NOT EXISTS public.contractuels_ouvriers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  nom TEXT NOT NULL,
  prenom TEXT DEFAULT '',
  nom_complet TEXT NOT NULL,
  matricule TEXT NOT NULL,
  domaine_id TEXT NOT NULL DEFAULT 'dom_d2',
  serre_id TEXT,
  mode_remuneration TEXT NOT NULL DEFAULT 'JOUR'
    CHECK (mode_remuneration IN ('JOUR', 'TACHE', 'UNITE', 'HEURE')),
  prix_convenu NUMERIC(10, 2) NOT NULL DEFAULT 120.00 CHECK (prix_convenu >= 0),
  unite TEXT NOT NULL DEFAULT 'JOUR',
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  telephone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contractuels_ouvriers_company
  ON public.contractuels_ouvriers(company_id, actif);

-- 3. Pointages Contractuels (multi-serres + workflow validation V2)
CREATE TABLE IF NOT EXISTS public.contractuels_pointages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL,
  matricule TEXT DEFAULT '',
  nom_complet TEXT NOT NULL,
  date TEXT NOT NULL,
  present BOOLEAN NOT NULL DEFAULT TRUE,
  domaine_id TEXT NOT NULL DEFAULT 'dom_d2',
  serre_id TEXT,
  serres_ids JSONB DEFAULT '[]'::jsonb,
  serres_noms JSONB DEFAULT '[]'::jsonb,
  serres_texte TEXT,
  taches_ids JSONB DEFAULT '[]'::jsonb,
  taches_noms JSONB DEFAULT '[]'::jsonb,
  taches_texte TEXT,
  heure_debut TEXT,
  heure_fin TEXT,
  duree_heures NUMERIC(6, 2),
  tarif_initial NUMERIC(10, 2) DEFAULT 0,
  montant_propose NUMERIC(10, 2) DEFAULT 0,
  montant_valide NUMERIC(10, 2),
  tarif_modifie BOOLEAN DEFAULT FALSE,
  motif_modification TEXT,
  statut_validation TEXT NOT NULL DEFAULT 'BROUILLON'
    CHECK (statut_validation IN ('BROUILLON', 'SOUMIS', 'VALIDE', 'REFUSE')),
  submitted_by_id TEXT,
  submitted_by_nom TEXT,
  submitted_at TIMESTAMPTZ,
  validated_by_id TEXT,
  validated_by_nom TEXT,
  validated_at TIMESTAMPTZ,
  motif_refus TEXT,
  historique_validations JSONB DEFAULT '[]'::jsonb,
  montant_total_jour NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (montant_total_jour >= 0),
  created_by_id TEXT,
  created_by_nom TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS serres_ids JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS serres_noms JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS serres_texte TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS taches_ids JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS taches_noms JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS taches_texte TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS heure_debut TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS heure_fin TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS duree_heures NUMERIC(6, 2);
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS tarif_initial NUMERIC(10, 2) DEFAULT 0;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS montant_propose NUMERIC(10, 2) DEFAULT 0;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS montant_valide NUMERIC(10, 2);
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS tarif_modifie BOOLEAN DEFAULT FALSE;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS motif_modification TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS statut_validation TEXT DEFAULT 'BROUILLON';
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS submitted_by_id TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS submitted_by_nom TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS validated_by_id TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS validated_by_nom TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS motif_refus TEXT;
ALTER TABLE public.contractuels_pointages ADD COLUMN IF NOT EXISTS historique_validations JSONB DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_contractuels_ptg_validation
  ON public.contractuels_pointages(company_id, date, statut_validation);

-- 4. Activités Contractuels
CREATE TABLE IF NOT EXISTS public.contractuels_activites (
  id TEXT PRIMARY KEY,
  pointage_id TEXT REFERENCES public.contractuels_pointages(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL,
  nom_complet TEXT NOT NULL,
  matricule TEXT DEFAULT '',
  date TEXT NOT NULL,
  contrat_id TEXT,
  contrat_nom TEXT,
  tache_id TEXT NOT NULL,
  tache_nom TEXT NOT NULL,
  domaine_id TEXT NOT NULL DEFAULT 'dom_d2',
  serre_id TEXT NOT NULL,
  serre_nom TEXT NOT NULL,
  serres_ids JSONB DEFAULT '[]'::jsonb,
  serres_noms JSONB DEFAULT '[]'::jsonb,
  serres_texte TEXT,
  heure_debut TEXT,
  heure_fin TEXT,
  duree_heures NUMERIC(6, 2),
  tarif_initial NUMERIC(10, 2),
  montant_propose NUMERIC(10, 2),
  montant_valide NUMERIC(10, 2),
  statut_validation TEXT DEFAULT 'BROUILLON',
  mode_remuneration TEXT NOT NULL DEFAULT 'JOUR',
  quantite NUMERIC(10, 2) NOT NULL DEFAULT 1.00,
  unite TEXT NOT NULL DEFAULT 'JOUR',
  prix_unitaire NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
  montant_total NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (montant_total >= 0),
  observation TEXT,
  created_by_id TEXT,
  created_by_nom TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contractuels_activites_date
  ON public.contractuels_activites(company_id, date);

-- 5. Journal d'audit des validations Contractuels
CREATE TABLE IF NOT EXISTS public.contractuels_validation_logs (
  id TEXT PRIMARY KEY,
  pointage_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL,
  date TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('CREATION', 'MODIFICATION', 'SOUMISSION', 'VALIDATION', 'REFUS')),
  auteur_id TEXT NOT NULL,
  auteur_nom TEXT NOT NULL,
  auteur_role TEXT NOT NULL,
  statut_avant TEXT,
  statut_apres TEXT NOT NULL,
  present BOOLEAN NOT NULL,
  tarif_initial NUMERIC(10, 2),
  montant_propose NUMERIC(10, 2),
  montant_valide NUMERIC(10, 2),
  tarif_modifie BOOLEAN DEFAULT FALSE,
  taches_noms JSONB DEFAULT '[]'::jsonb,
  serres_noms JSONB DEFAULT '[]'::jsonb,
  heure_debut TEXT,
  heure_fin TEXT,
  duree_heures NUMERIC(6, 2),
  motif TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contractuels_logs_pointage
  ON public.contractuels_validation_logs(company_id, pointage_id, date);

-- 6. Tarifs Paiement Admin
CREATE TABLE IF NOT EXISTS public.paiement_tariffs (
  company_id TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT,
  recolte_cerise_coeff NUMERIC(12, 5) NOT NULL DEFAULT 3.8,
  recolte_ronde_tarif NUMERIC(12, 5) NOT NULL DEFAULT 1.1875,
  ttt_d2_heure NUMERIC(12, 5) NOT NULL DEFAULT 15,
  ttt_d3_heure NUMERIC(12, 5) NOT NULL DEFAULT 16,
  travail_normal_jour NUMERIC(12, 5) NOT NULL DEFAULT 95,
  stationnaire_jour NUMERIC(12, 5) NOT NULL DEFAULT 100,
  gardien_jour NUMERIC(12, 5) NOT NULL DEFAULT 100,
  ebourgeonnage_d5_jour NUMERIC(12, 5) NOT NULL DEFAULT 150,
  chariot_tarif_ref NUMERIC(12, 5) NOT NULL DEFAULT 95,
  chariot_quantite_ref NUMERIC(12, 5) NOT NULL DEFAULT 400,
  transfert_caisse_tarif_ref NUMERIC(12, 5) NOT NULL DEFAULT 95,
  transfert_caisse_quantite_ref NUMERIC(12, 5) NOT NULL DEFAULT 400,
  custom_task_tariffs JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_id TEXT,
  updated_by_nom TEXT
);

ALTER TABLE public.paiement_tariffs ADD COLUMN IF NOT EXISTS chariot_tarif_ref NUMERIC(12, 5) DEFAULT 95;
ALTER TABLE public.paiement_tariffs ADD COLUMN IF NOT EXISTS chariot_quantite_ref NUMERIC(12, 5) DEFAULT 400;
ALTER TABLE public.paiement_tariffs ADD COLUMN IF NOT EXISTS transfert_caisse_tarif_ref NUMERIC(12, 5) DEFAULT 95;
ALTER TABLE public.paiement_tariffs ADD COLUMN IF NOT EXISTS transfert_caisse_quantite_ref NUMERIC(12, 5) DEFAULT 400;

-- 7. Snapshots figés d'exports Paiement (non-rétroactifs, immuables)
CREATE TABLE IF NOT EXISTS public.paiement_export_snapshots (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  date_iso TEXT NOT NULL,
  domaine_filter TEXT NOT NULL DEFAULT 'ALL',
  filename TEXT NOT NULL,
  tariffs_snapshot JSONB NOT NULL,
  tariff_version INTEGER NOT NULL DEFAULT 1,
  rows JSONB NOT NULL,
  total_by_worker JSONB NOT NULL,
  grand_total_dh NUMERIC(12, 5) NOT NULL DEFAULT 0,
  total_ouvriers_distincts INTEGER NOT NULL DEFAULT 0,
  exported_by_id TEXT NOT NULL,
  exported_by_nom TEXT NOT NULL,
  exported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_paiement_snapshots_company_date
  ON public.paiement_export_snapshots(company_id, date_iso DESC, exported_at DESC);

-- 8. Surcharges journalières Paiement (heures, variétés & validations manuelles)
CREATE TABLE IF NOT EXISTS public.paiement_day_overrides (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  date_iso TEXT NOT NULL,
  override_type TEXT NOT NULL CHECK (override_type IN ('hours', 'variety')),
  row_key TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_id TEXT,
  updated_by_nom TEXT
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.paiement_day_overrides'::regclass
      AND conname = 'uq_paiement_day_overrides_key'
  ) THEN
    ALTER TABLE public.paiement_day_overrides
      ADD CONSTRAINT uq_paiement_day_overrides_key
      UNIQUE (company_id, date_iso, override_type, row_key);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_paiement_day_overrides_lookup
  ON public.paiement_day_overrides(company_id, date_iso, override_type);

COMMIT;
