-- =====================================================================
-- MIGRATION ADDITIVE & SÉCURISÉE — RÔLE CAPORAL CONTRACTUEL
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
--
-- RÈGLES STRICTES :
-- - 100 % ADDITIVE ET IDEMPOTENTE (IF NOT EXISTS / CREATE OR REPLACE)
-- - NE SUPPRIME AUCUNE DONNÉE HISTORIQUE, AUCUNE TABLE, AUCUNE COLONNE
-- - AUCUN TRUNCATE / DROP TABLE / DELETE DE DONNÉES
-- - À EXÉCUTER MANUELLEMENT DANS L'ÉDITEUR SQL SUPABASE APRÈS REVUE
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. EXTENSION SÉCURISÉE DES RÔLES SUR public.profiles
--    Ajoute 'caporal_contractuel' sans toucher aux comptes existants
-- ---------------------------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS module_attribue TEXT DEFAULT 'recolte';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS domaines_autorises JSONB DEFAULT '[]'::jsonb;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS serres_autorisees JSONB DEFAULT '[]'::jsonb;

DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
  END LOOP;
END $$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('admin', 'caporal', 'caporal_contractuelles', 'caporal_contractuel', 'lecteur'));

-- ---------------------------------------------------------------------
-- 2. NOUVELLE TABLE : public.ouvrier_domaine_affectations
--    Affectations multi-domaines permanentes ou issues d'import Excel
--    Note : la suppression d'une affectation ici ne supprime JAMAIS les pointages historiques
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ouvrier_domaine_affectations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id),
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

CREATE OR REPLACE FUNCTION public.set_caporal_contractuel_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_oda_updated_at ON public.ouvrier_domaine_affectations;
CREATE TRIGGER trg_oda_updated_at
  BEFORE UPDATE ON public.ouvrier_domaine_affectations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_caporal_contractuel_updated_at();

-- ---------------------------------------------------------------------
-- 3. COLONNES ADDITIVES SUR public.ouvriers, public.pointages & public.affectations
-- ---------------------------------------------------------------------
ALTER TABLE IF EXISTS public.ouvriers
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.pointages
  ADD COLUMN IF NOT EXISTS domaine_id TEXT,
  ADD COLUMN IF NOT EXISTS serre_id TEXT,
  ADD COLUMN IF NOT EXISTS serre_nom TEXT,
  ADD COLUMN IF NOT EXISTS prix NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS tarif_excep NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS remuneration NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS created_by_id TEXT,
  ADD COLUMN IF NOT EXISTS created_by_nom TEXT,
  ADD COLUMN IF NOT EXISTS created_by_role TEXT,
  ADD COLUMN IF NOT EXISTS source_role TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.affectations
  ADD COLUMN IF NOT EXISTS domaine_id TEXT,
  ADD COLUMN IF NOT EXISTS serre_id TEXT,
  ADD COLUMN IF NOT EXISTS serre_nom TEXT,
  ADD COLUMN IF NOT EXISTS serres_ids JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS serres_noms JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS prix NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS tarif_excep NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS remuneration NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS created_by_id TEXT,
  ADD COLUMN IF NOT EXISTS created_by_nom TEXT,
  ADD COLUMN IF NOT EXISTS created_by_role TEXT,
  ADD COLUMN IF NOT EXISTS source_role TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- ---------------------------------------------------------------------
-- 4. SUPPORT DU POINTAGE MULTI-DOMAINES LE MÊME JOUR
--    Autorise un même ouvrier sur D2 et D3 le même jour sans autoriser deux pointages
--    sur le même domaine le même jour. Aucune donnée existante n'est supprimée.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'uq_pointages_company_date_ouvrier'
  ) THEN
    DROP INDEX IF EXISTS public.uq_pointages_company_date_ouvrier;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'uq_pointages_company_date_ouvrier_domaine'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.pointages
    GROUP BY company_id, date, ouvrier_id, COALESCE(domaine_id, 'dom_d2')
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX uq_pointages_company_date_ouvrier_domaine
      ON public.pointages(company_id, date, ouvrier_id, COALESCE(domaine_id, 'dom_d2'));
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'uq_affectations_company_date_ouvrier_tache'
  ) THEN
    DROP INDEX IF EXISTS public.uq_affectations_company_date_ouvrier_tache;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'uq_affectations_company_date_ouvrier_tache_domaine'
  ) AND NOT EXISTS (
    SELECT 1
    FROM public.affectations
    GROUP BY company_id, date, ouvrier_id, tache_id, COALESCE(domaine_id, 'dom_d2')
    HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX uq_affectations_company_date_ouvrier_tache_domaine
      ON public.affectations(company_id, date, ouvrier_id, tache_id, COALESCE(domaine_id, 'dom_d2'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pointages_company_date_domaine
  ON public.pointages(company_id, date, domaine_id);

CREATE INDEX IF NOT EXISTS idx_affectations_company_date_domaine
  ON public.affectations(company_id, date, domaine_id);

-- ---------------------------------------------------------------------
-- 5. FONCTIONS HELPER RLS (SECURITY DEFINER & SEARCH_PATH VERROUILLÉ)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_company_id()
RETURNS TEXT
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT company_id FROM public.profiles WHERE id = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin' AND actif = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND actif = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_caporal_contractuel()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'caporal_contractuel'
      AND actif = true
  );
$$;

CREATE OR REPLACE FUNCTION public.is_caporal_contractuel_or_admin()
RETURNS BOOLEAN
STABLE
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'caporal_contractuel')
      AND actif = true
  );
$$;

-- ---------------------------------------------------------------------
-- 6. POLITIQUES RLS STRICTES PAR ENTREPRISE & PAR RÔLE
--    - Caporal Contractuel : accès lecture/écriture limité à :
--      * ouvrier_domaine_affectations (CRUD entreprise)
--      * ouvriers (SELECT + INSERT entreprise uniquement, pas DELETE)
--      * taches (SELECT + INSERT entreprise uniquement, pas DELETE)
--      * pointages & affectations (SELECT + INSERT + UPDATE entreprise, DELETE réservé Admin)
--      * tache_serres (SELECT + INSERT/UPDATE/DELETE entreprise pour cohérence multi-serres)
--    - Aucun droit ajouté sur stock_*, gazoil_*, recolte_entries,
--      heures_supplementaires, taches_supplementaires, contractuels_*, profiles, companies
-- ---------------------------------------------------------------------

-- A. public.ouvrier_domaine_affectations
ALTER TABLE public.ouvrier_domaine_affectations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "oda_select_company" ON public.ouvrier_domaine_affectations;
CREATE POLICY "oda_select_company" ON public.ouvrier_domaine_affectations
  FOR SELECT TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_active_user());

DROP POLICY IF EXISTS "oda_insert_company" ON public.ouvrier_domaine_affectations;
CREATE POLICY "oda_insert_company" ON public.ouvrier_domaine_affectations
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "oda_update_company" ON public.ouvrier_domaine_affectations;
CREATE POLICY "oda_update_company" ON public.ouvrier_domaine_affectations
  FOR UPDATE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin())
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "oda_delete_company" ON public.ouvrier_domaine_affectations;
CREATE POLICY "oda_delete_company" ON public.ouvrier_domaine_affectations
  FOR DELETE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

-- B. public.ouvriers (suppression des politiques génériques historiques trop permissives si présentes)
ALTER TABLE public.ouvriers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view data of their company" ON public.ouvriers;
DROP POLICY IF EXISTS "Users can insert data of their company" ON public.ouvriers;
DROP POLICY IF EXISTS "Users can update data of their company" ON public.ouvriers;
DROP POLICY IF EXISTS "Users can delete data of their company" ON public.ouvriers;

DROP POLICY IF EXISTS "ouvriers_select_company" ON public.ouvriers;
CREATE POLICY "ouvriers_select_company" ON public.ouvriers
  FOR SELECT TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_active_user());

DROP POLICY IF EXISTS "ouvriers_insert_company" ON public.ouvriers;
CREATE POLICY "ouvriers_insert_company" ON public.ouvriers
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "ouvriers_update_admin" ON public.ouvriers;
CREATE POLICY "ouvriers_update_admin" ON public.ouvriers
  FOR UPDATE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_admin())
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_admin());

DROP POLICY IF EXISTS "ouvriers_delete_admin" ON public.ouvriers;
CREATE POLICY "ouvriers_delete_admin" ON public.ouvriers
  FOR DELETE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_admin());

-- C. public.taches
ALTER TABLE public.taches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view data of their company" ON public.taches;
DROP POLICY IF EXISTS "Users can insert data of their company" ON public.taches;
DROP POLICY IF EXISTS "Users can update data of their company" ON public.taches;
DROP POLICY IF EXISTS "Users can delete data of their company" ON public.taches;

DROP POLICY IF EXISTS "taches_select_company" ON public.taches;
CREATE POLICY "taches_select_company" ON public.taches
  FOR SELECT TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_active_user());

DROP POLICY IF EXISTS "taches_insert_company" ON public.taches;
CREATE POLICY "taches_insert_company" ON public.taches
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "taches_update_admin" ON public.taches;
CREATE POLICY "taches_update_admin" ON public.taches
  FOR UPDATE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_admin())
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_admin());

DROP POLICY IF EXISTS "taches_delete_admin" ON public.taches;
CREATE POLICY "taches_delete_admin" ON public.taches
  FOR DELETE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_admin());

-- D. public.pointages (INSERT/UPDATE autorisés pour Admin et Caporal Contractuel ; DELETE réservé Admin)
ALTER TABLE public.pointages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view data of their company" ON public.pointages;
DROP POLICY IF EXISTS "Users can insert data of their company" ON public.pointages;
DROP POLICY IF EXISTS "Users can update data of their company" ON public.pointages;
DROP POLICY IF EXISTS "Users can delete data of their company" ON public.pointages;
DROP POLICY IF EXISTS "Users access pointages by company" ON public.pointages;

DROP POLICY IF EXISTS "pointages_select_company" ON public.pointages;
CREATE POLICY "pointages_select_company" ON public.pointages
  FOR SELECT TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_active_user());

DROP POLICY IF EXISTS "pointages_insert" ON public.pointages;
CREATE POLICY "pointages_insert" ON public.pointages
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "pointages_update" ON public.pointages;
CREATE POLICY "pointages_update" ON public.pointages
  FOR UPDATE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin())
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "pointages_delete_admin" ON public.pointages;
CREATE POLICY "pointages_delete_admin" ON public.pointages
  FOR DELETE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_admin());

-- E. public.affectations (INSERT/UPDATE autorisés pour Admin et Caporal Contractuel ; DELETE réservé Admin)
ALTER TABLE public.affectations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view data of their company" ON public.affectations;
DROP POLICY IF EXISTS "Users can insert data of their company" ON public.affectations;
DROP POLICY IF EXISTS "Users can update data of their company" ON public.affectations;
DROP POLICY IF EXISTS "Users can delete data of their company" ON public.affectations;

DROP POLICY IF EXISTS "affectations_select_company" ON public.affectations;
CREATE POLICY "affectations_select_company" ON public.affectations
  FOR SELECT TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_active_user());

DROP POLICY IF EXISTS "affectations_insert" ON public.affectations;
CREATE POLICY "affectations_insert" ON public.affectations
  FOR INSERT TO authenticated
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "affectations_update" ON public.affectations;
CREATE POLICY "affectations_update" ON public.affectations
  FOR UPDATE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin())
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

DROP POLICY IF EXISTS "affectations_delete_admin" ON public.affectations;
CREATE POLICY "affectations_delete_admin" ON public.affectations
  FOR DELETE TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_admin());

-- F. public.tache_serres
ALTER TABLE IF EXISTS public.tache_serres ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users access tache_serres by company" ON public.tache_serres;

DROP POLICY IF EXISTS "tache_serres_select_company" ON public.tache_serres;
CREATE POLICY "tache_serres_select_company" ON public.tache_serres
  FOR SELECT TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_active_user());

DROP POLICY IF EXISTS "tache_serres_write_cap_contractuel_admin" ON public.tache_serres;
CREATE POLICY "tache_serres_write_cap_contractuel_admin" ON public.tache_serres
  FOR ALL TO authenticated
  USING (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin())
  WITH CHECK (company_id = public.get_my_company_id() AND public.is_caporal_contractuel_or_admin());

-- G. public.profiles : autoriser Admin à créer/supprimer aussi les profils 'caporal_contractuel'
DROP POLICY IF EXISTS "profiles_insert" ON public.profiles;
CREATE POLICY "profiles_insert" ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    company_id = public.get_my_company_id()
    AND public.is_admin()
    AND role IN ('caporal', 'caporal_contractuelles', 'caporal_contractuel', 'lecteur')
  );

DROP POLICY IF EXISTS "profiles_delete" ON public.profiles;
CREATE POLICY "profiles_delete" ON public.profiles
  FOR DELETE TO authenticated
  USING (
    company_id = public.get_my_company_id()
    AND public.is_admin()
    AND role IN ('caporal', 'caporal_contractuelles', 'caporal_contractuel', 'lecteur')
  );

-- ---------------------------------------------------------------------
-- 7. ACTIVATION REALTIME IDEMPOTENTE POUR ouvrier_domaine_affectations
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = 'ouvrier_domaine_affectations'
     )
  THEN
    EXECUTE 'ALTER TABLE public.ouvrier_domaine_affectations REPLICA IDENTITY FULL';
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'ouvrier_domaine_affectations'
    ) THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.ouvrier_domaine_affectations';
    END IF;
  END IF;
END $$;

COMMIT;
