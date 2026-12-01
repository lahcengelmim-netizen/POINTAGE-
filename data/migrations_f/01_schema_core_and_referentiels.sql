-- ============================================================================
-- 01_schema_core_and_referentiels.sql
-- PHASE F : SOCLE CORE, RÉFÉRENTIELS & TABLES TERRAIN (ADDITIF & IDEMPOTENT)
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE DES PRECHECKS)
-- SÉCURITÉ :
--   * Zéro DROP TABLE / TRUNCATE / DELETE de données métier.
--   * Index valides uniquement (aucun index inexistant sur ouvrier_domaine_affectations.date).
-- ============================================================================

BEGIN;

-- 1. Entreprises
CREATE TABLE IF NOT EXISTS public.companies (
  id TEXT PRIMARY KEY,
  nom TEXT NOT NULL,
  code TEXT NOT NULL,
  ville TEXT,
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS actif BOOLEAN DEFAULT TRUE;
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

INSERT INTO public.companies (id, nom, code, ville, actif)
VALUES ('cie_lahcen_pointeur', 'Exploitation Agricole Lahcen Pointeur', 'LAH', 'Guelmim', TRUE)
ON CONFLICT (id) DO NOTHING;

-- 2. Domaines
CREATE TABLE IF NOT EXISTS public.domaines (
  id TEXT PRIMARY KEY,
  company_id TEXT REFERENCES public.companies(id) ON DELETE RESTRICT,
  nom TEXT NOT NULL,
  ordre INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS company_id TEXT;
ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS ordre INTEGER DEFAULT 1;
ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.domaines ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_domaines_company_ordre
  ON public.domaines(company_id, ordre);

-- 3. Serres
CREATE TABLE IF NOT EXISTS public.serres (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  code TEXT,
  nom TEXT NOT NULL,
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  ordre INTEGER DEFAULT 1,
  domaine_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.serres ADD COLUMN IF NOT EXISTS domaine_id TEXT;
ALTER TABLE public.serres ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_serres_company_ordre
  ON public.serres(company_id, ordre);

-- 4. Ouvriers
CREATE TABLE IF NOT EXISTS public.ouvriers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  numero INTEGER NOT NULL,
  nom TEXT NOT NULL,
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  telephone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.ouvriers ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE public.ouvriers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_ouvriers_company_numero
  ON public.ouvriers(company_id, numero);
CREATE INDEX IF NOT EXISTS idx_ouvriers_company_updated
  ON public.ouvriers(company_id, updated_at);

-- 5. Tâches
CREATE TABLE IF NOT EXISTS public.taches (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  code TEXT,
  nom TEXT NOT NULL,
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  couleur TEXT,
  domaine_id TEXT,
  description TEXT,
  ouvriers_autorises JSONB DEFAULT '"tous"'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.taches ADD COLUMN IF NOT EXISTS domaine_id TEXT;
ALTER TABLE public.taches ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.taches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_taches_company_id
  ON public.taches(company_id);

-- 6. Pointages journaliers
CREATE TABLE IF NOT EXISTS public.pointages (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL REFERENCES public.ouvriers(id) ON DELETE RESTRICT,
  numero_ouvrier INTEGER NOT NULL,
  date TEXT NOT NULL,
  present BOOLEAN NOT NULL DEFAULT TRUE,
  tache_id TEXT,
  domaine_id TEXT,
  serre_id TEXT,
  serre_nom TEXT,
  heure TEXT,
  prix NUMERIC(10, 2),
  tarif_excep NUMERIC(10, 2),
  remuneration NUMERIC(10, 2),
  created_by_id TEXT,
  created_by_nom TEXT,
  created_by_role TEXT,
  source_role TEXT,
  timestamp BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS serre_id TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS serre_nom TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS domaine_id TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS prix NUMERIC(10, 2);
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS tarif_excep NUMERIC(10, 2);
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS remuneration NUMERIC(10, 2);
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS created_by_id TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS created_by_nom TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS created_by_role TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS source_role TEXT;
ALTER TABLE public.pointages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_pointages_company_date
  ON public.pointages(company_id, date);
CREATE INDEX IF NOT EXISTS idx_pointages_company_date_domaine
  ON public.pointages(company_id, date, domaine_id);

-- 7. Affectations tâches / multi-serres
CREATE TABLE IF NOT EXISTS public.affectations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL REFERENCES public.ouvriers(id) ON DELETE RESTRICT,
  numero_ouvrier INTEGER NOT NULL,
  tache_id TEXT NOT NULL,
  domaine_id TEXT,
  serre_id TEXT,
  serre_nom TEXT,
  serres_ids JSONB DEFAULT '[]'::jsonb,
  serres_noms JSONB DEFAULT '[]'::jsonb,
  prix NUMERIC(10, 2),
  tarif_excep NUMERIC(10, 2),
  remuneration NUMERIC(10, 2),
  created_by_id TEXT,
  created_by_nom TEXT,
  created_by_role TEXT,
  source_role TEXT,
  date TEXT NOT NULL,
  timestamp BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
ALTER TABLE public.affectations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_affectations_company_date
  ON public.affectations(company_id, date);
CREATE INDEX IF NOT EXISTS idx_affectations_company_date_domaine
  ON public.affectations(company_id, date, domaine_id);

-- 8. Liaisons Tâche <-> Serres (schéma principal + compatibilité configs)
CREATE TABLE IF NOT EXISTS public.tache_serres (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  date TEXT NOT NULL,
  tache_id TEXT NOT NULL REFERENCES public.taches(id) ON DELETE CASCADE,
  domaine_id TEXT NOT NULL,
  serre_id TEXT NOT NULL REFERENCES public.serres(id) ON DELETE CASCADE,
  serre_nom TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.tache_serres'::regclass
      AND conname = 'uq_tache_serres_company_date_tache_serre'
  ) THEN
    ALTER TABLE public.tache_serres
      ADD CONSTRAINT uq_tache_serres_company_date_tache_serre
      UNIQUE (company_id, date, tache_id, serre_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tache_serres_company_date
  ON public.tache_serres(company_id, date);

CREATE TABLE IF NOT EXISTS public.tache_serre_configs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  date TEXT NOT NULL,
  tache_id TEXT NOT NULL,
  domaine_id TEXT NOT NULL,
  serre_ids JSONB DEFAULT '[]'::jsonb,
  serre_noms JSONB DEFAULT '[]'::jsonb,
  updated_at BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tache_serre_cfg_company_date
  ON public.tache_serre_configs(company_id, date);

-- 9. Affectations multi-domaines permanentes (Caporal Contractuel)
-- IMPORTANT : Cette table n'a PAS de colonne `date` ; ne jamais créer d'index sur (company_id, date).
CREATE TABLE IF NOT EXISTS public.ouvrier_domaine_affectations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL REFERENCES public.ouvriers(id) ON DELETE CASCADE,
  numero_ouvrier INTEGER NOT NULL,
  domaine_id TEXT NOT NULL,
  serre_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  serre_noms JSONB NOT NULL DEFAULT '[]'::jsonb,
  tache_id TEXT,
  prix_convenu NUMERIC(10, 2),
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'excel_import')),
  created_by_id TEXT,
  created_by_nom TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_oda_company_ouvrier
  ON public.ouvrier_domaine_affectations(company_id, ouvrier_id);
CREATE INDEX IF NOT EXISTS idx_oda_company_domaine
  ON public.ouvrier_domaine_affectations(company_id, domaine_id);
CREATE INDEX IF NOT EXISTS idx_oda_company_updated
  ON public.ouvrier_domaine_affectations(company_id, updated_at);

COMMIT;
