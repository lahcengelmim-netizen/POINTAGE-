-- ============================================================================
-- 04_supplementaires_gazoil_and_stock.sql
-- PHASE F : HEURES SUPP, TÂCHES SUPP, GAZOIL & STOCK PRO
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE DES PRECHECKS)
-- CORRECTIFS APPLIQUÉS :
--   * Support complet mode_calcul / quart_heure sur heures_supplementaires (duree_heures nullable/flex).
--   * Table gazoil_config (et compatibilité gazoil_configs) alignée avec supabaseSync.
--   * Contrainte stock_mouvements_quantite_check : INITIAL >= 0, ENTREE/SORTIE/CORRECTION > 0.
--   * Déblocage FK created_by_id sur stock_mouvements (nullable TEXT), tout en gardant produit_id & company_id.
-- ============================================================================

BEGIN;

-- 1. Heures supplémentaires (Admin Only V2)
CREATE TABLE IF NOT EXISTS public.heures_supplementaires (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT NOT NULL REFERENCES public.ouvriers(id) ON DELETE RESTRICT,
  numero_ouvrier INTEGER NOT NULL,
  date TEXT NOT NULL,
  tache_id TEXT,
  nom_tache TEXT,
  heure_debut TEXT,
  heure_fin TEXT,
  duree_heures NUMERIC(10, 2) NOT NULL DEFAULT 0,
  mode_calcul VARCHAR(50) DEFAULT 'heure',
  tarif_unitaire NUMERIC(10, 2),
  nb_unites NUMERIC(10, 2),
  remuneration NUMERIC(10, 2),
  montant_total NUMERIC(10, 2),
  domaine_id TEXT,
  serre_id TEXT,
  observation TEXT,
  created_by_id TEXT,
  created_by_nom TEXT,
  created_by_role TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_id TEXT,
  updated_by_nom TEXT
);

ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS nom_tache TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS heure_debut TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS heure_fin TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS duree_heures NUMERIC(10, 2);
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS mode_calcul VARCHAR(50) DEFAULT 'heure';
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS tarif_unitaire NUMERIC(10, 2);
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS nb_unites NUMERIC(10, 2);
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS remuneration NUMERIC(10, 2);
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS montant_total NUMERIC(10, 2);
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS domaine_id TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS serre_id TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS observation TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS created_by_role TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS updated_by_id TEXT;
ALTER TABLE public.heures_supplementaires ADD COLUMN IF NOT EXISTS updated_by_nom TEXT;

CREATE INDEX IF NOT EXISTS idx_heures_supp_company_date
  ON public.heures_supplementaires(company_id, date);
CREATE INDEX IF NOT EXISTS idx_heures_supp_mode_calcul
  ON public.heures_supplementaires(company_id, mode_calcul);

-- 2. Tâches supplémentaires (Admin Only V2)
CREATE TABLE IF NOT EXISTS public.taches_supplementaires (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  ouvrier_id TEXT,
  numero_ouvrier INTEGER NOT NULL,
  date TEXT NOT NULL,
  tache_id TEXT,
  nom_tache TEXT NOT NULL,
  description TEXT,
  quantite NUMERIC(10, 2) NOT NULL CHECK (quantite > 0),
  unite TEXT NOT NULL,
  domaine_id TEXT,
  serre_id TEXT,
  observation TEXT,
  created_by_id TEXT,
  created_by_nom TEXT,
  created_by_role TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_id TEXT,
  updated_by_nom TEXT
);

ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS domaine_id TEXT;
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS serre_id TEXT;
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS observation TEXT;
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS created_by_role TEXT;
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS updated_by_id TEXT;
ALTER TABLE public.taches_supplementaires ADD COLUMN IF NOT EXISTS updated_by_nom TEXT;

CREATE INDEX IF NOT EXISTS idx_taches_supp_company_date
  ON public.taches_supplementaires(company_id, date);

-- 3. Gazoil Config (table principale + alias compatibilité gazoil_configs) & Mouvements
CREATE TABLE IF NOT EXISTS public.gazoil_config (
  company_id TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT,
  stock_initial NUMERIC(12, 2) NOT NULL DEFAULT 0,
  initial_set BOOLEAN NOT NULL DEFAULT FALSE,
  seuil_alerte NUMERIC(12, 2) NOT NULL DEFAULT 20,
  commande_active JSONB,
  notified_below_threshold BOOLEAN NOT NULL DEFAULT FALSE,
  prix_unitaire NUMERIC(12, 2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_id TEXT,
  updated_by_nom TEXT
);

ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS stock_initial NUMERIC(12, 2) DEFAULT 0;
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS initial_set BOOLEAN DEFAULT FALSE;
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS seuil_alerte NUMERIC(12, 2) DEFAULT 20;
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS commande_active JSONB;
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS notified_below_threshold BOOLEAN DEFAULT FALSE;
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS prix_unitaire NUMERIC(12, 2);
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS updated_by_id TEXT;
ALTER TABLE public.gazoil_config ADD COLUMN IF NOT EXISTS updated_by_nom TEXT;

CREATE TABLE IF NOT EXISTS public.gazoil_configs (
  company_id TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT,
  stock_initial NUMERIC(12, 2) NOT NULL DEFAULT 0,
  initial_set BOOLEAN NOT NULL DEFAULT FALSE,
  seuil_alerte NUMERIC(12, 2) NOT NULL DEFAULT 20,
  commande_active JSONB,
  notified_below_threshold BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.gazoil_mouvements (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  quantite NUMERIC(12, 2) NOT NULL,
  date TEXT NOT NULL,
  engin_ou_tache TEXT,
  remarque TEXT,
  commentaire TEXT,
  timestamp BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.gazoil_mouvements ADD COLUMN IF NOT EXISTS engin_ou_tache TEXT;
ALTER TABLE public.gazoil_mouvements ADD COLUMN IF NOT EXISTS remarque TEXT;
ALTER TABLE public.gazoil_mouvements ADD COLUMN IF NOT EXISTS commentaire TEXT;
ALTER TABLE public.gazoil_mouvements ADD COLUMN IF NOT EXISTS timestamp BIGINT;
ALTER TABLE public.gazoil_mouvements ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_gazoil_mvt_company_date
  ON public.gazoil_mouvements(company_id, date DESC);

-- 4. Stock Pro : Produits & Mouvements
CREATE TABLE IF NOT EXISTS public.stock_produits (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  nom TEXT NOT NULL,
  unite TEXT NOT NULL,
  seuil_minimum NUMERIC(12, 2) DEFAULT 0,
  actif BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(company_id, nom, unite)
);

CREATE INDEX IF NOT EXISTS idx_stock_prod_company_nom
  ON public.stock_produits(company_id, nom);

CREATE TABLE IF NOT EXISTS public.stock_mouvements (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  produit_id TEXT NOT NULL REFERENCES public.stock_produits(id) ON DELETE RESTRICT,
  produit_nom TEXT NOT NULL,
  unite TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('INITIAL', 'ENTREE', 'SORTIE', 'CORRECTION')),
  quantite NUMERIC(12, 2) NOT NULL,
  date TEXT NOT NULL,
  domaine_id TEXT,
  serre_id TEXT,
  tiers TEXT,
  reference_document TEXT,
  motif TEXT,
  observation TEXT,
  created_by_id TEXT,
  created_by_nom TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF to_regclass('public.stock_mouvements') IS NOT NULL THEN
    -- Suppression ciblée d'une éventuelle FK bloquante sur created_by_id uniquement
    ALTER TABLE public.stock_mouvements DROP CONSTRAINT IF EXISTS stock_mouvements_created_by_id_fkey;
    ALTER TABLE public.stock_mouvements ALTER COLUMN created_by_id DROP NOT NULL;

    -- Autoriser quantite = 0 uniquement pour type = 'INITIAL', strictement > 0 sinon
    ALTER TABLE public.stock_mouvements DROP CONSTRAINT IF EXISTS stock_mouvements_quantite_check;
    ALTER TABLE public.stock_mouvements DROP CONSTRAINT IF EXISTS stock_movements_quantite_check;
    ALTER TABLE public.stock_mouvements
      ADD CONSTRAINT stock_mouvements_quantite_check
      CHECK ((type = 'INITIAL' AND quantite >= 0) OR (type <> 'INITIAL' AND quantite > 0));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_stock_mvt_company_date
  ON public.stock_mouvements(company_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_mouvements_calc
  ON public.stock_mouvements(company_id, produit_id, type);

COMMIT;
