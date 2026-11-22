-- =====================================================================
-- MIGRATION ADDITIVE ANTI-DOUBLON IMPORT CARNET PHOTO (ADMIN UNIQUEMENT)
-- LAHCEN POINTEUR / AGRIPOINTEUR
--
-- RÈGLES STRICTES :
-- - 100 % ADDITIVE ET NON DESTRUCTIVE (IF NOT EXISTS / CREATE OR REPLACE)
-- - NE SUPPRIME AUCUNE DONNÉE HISTORIQUE, AUCUNE TABLE, AUCUNE COLONNE
-- - AUCUN TRUNCATE / DELETE / DROP TABLE
-- - À EXÉCUTER MANUELLEMENT DANS L'ÉDITEUR SQL SUPABASE QUAND SOUHAITÉ
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. COLONNES ADDITIVES DE TRAÇABILITÉ SUR public.recolte_entries
-- ---------------------------------------------------------------------

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS type_operation TEXT DEFAULT 'RECOLTE';

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS domaine_id TEXT;

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS updated_by_id TEXT;

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS import_source TEXT DEFAULT 'manual';

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS import_batch_id TEXT;

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS photo_content_signature TEXT;

ALTER TABLE public.recolte_entries
  ADD COLUMN IF NOT EXISTS photo_raw_hash TEXT;

ALTER TABLE IF EXISTS public.serres
  ADD COLUMN IF NOT EXISTS domaine_id TEXT;

-- Harmonisation additive du type de public.recolte_entries.caisses (INTEGER -> NUMERIC(10, 2))
-- Nécessaire pour préserver sans arrondi silencieux les demi-caisses/décimales supportées par l'UI et l'OCR (ex: 12.5),
-- et 100 % compatible avec toutes les données historiques entières (conversion sans perte int -> numeric(10,2)).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'recolte_entries'
      AND column_name = 'caisses'
      AND data_type IN ('integer', 'smallint', 'bigint')
  ) THEN
    ALTER TABLE public.recolte_entries
      ALTER COLUMN caisses TYPE NUMERIC(10, 2)
      USING caisses::numeric(10, 2);
  END IF;
END $$;

-- Index partiel unique par cellule sur une même signature métier d'import photo
CREATE UNIQUE INDEX IF NOT EXISTS uq_recolte_entries_photo_sig_cell
  ON public.recolte_entries (company_id, photo_content_signature, ouvrier_id, serre_id)
  WHERE photo_content_signature IS NOT NULL AND photo_content_signature <> '';

CREATE INDEX IF NOT EXISTS idx_recolte_entries_import_batch_id
  ON public.recolte_entries (company_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_recolte_entries_photo_raw_hash
  ON public.recolte_entries (company_id, photo_raw_hash)
  WHERE photo_raw_hash IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. JOURNAL ATOMIQUE DES LOTS D'IMPORT CARNET PHOTO
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.recolte_photo_import_batches (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id),
  content_signature TEXT NOT NULL,
  raw_files_hash TEXT,
  date TEXT NOT NULL,
  domaine_id TEXT,
  type_operation TEXT NOT NULL DEFAULT 'RECOLTE',
  total_caisses NUMERIC(10, 2) NOT NULL DEFAULT 0,
  workers_count INTEGER NOT NULL DEFAULT 0,
  entries_count INTEGER NOT NULL DEFAULT 0,
  entry_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  imported_by_id TEXT,
  imported_by_nom TEXT,
  status TEXT NOT NULL DEFAULT 'COMMITTED' CHECK (status IN ('COMMITTED', 'VOIDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at TIMESTAMPTZ
);

-- Unicité atomique principale : une seule fois la même signature métier active par entreprise
CREATE UNIQUE INDEX IF NOT EXISTS uq_recolte_photo_batches_company_content_sig
  ON public.recolte_photo_import_batches (company_id, content_signature)
  WHERE status = 'COMMITTED';

-- Unicité atomique complémentaire : un même ensemble de fichiers photo bruts actif par entreprise
CREATE UNIQUE INDEX IF NOT EXISTS uq_recolte_photo_batches_company_raw_hash
  ON public.recolte_photo_import_batches (company_id, raw_files_hash)
  WHERE status = 'COMMITTED' AND raw_files_hash IS NOT NULL AND raw_files_hash <> '';

-- ---------------------------------------------------------------------
-- 3. SÉCURITÉ RLS STRICTE : ADMIN ACTIF DE L'ENTREPRISE UNIQUEMENT
-- ---------------------------------------------------------------------

ALTER TABLE public.recolte_photo_import_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin reads own company photo import batches" ON public.recolte_photo_import_batches;
CREATE POLICY "Admin reads own company photo import batches"
  ON public.recolte_photo_import_batches
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_photo_import_batches.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  );

DROP POLICY IF EXISTS "Admin inserts own company photo import batches" ON public.recolte_photo_import_batches;
CREATE POLICY "Admin inserts own company photo import batches"
  ON public.recolte_photo_import_batches
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_photo_import_batches.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  );

DROP POLICY IF EXISTS "Admin updates own company photo import batches" ON public.recolte_photo_import_batches;
CREATE POLICY "Admin updates own company photo import batches"
  ON public.recolte_photo_import_batches
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_photo_import_batches.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_photo_import_batches.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  );

-- Politiques RLS RESTRICTIVES additives sur public.recolte_entries :
-- Empêche tout rôle non-Admin (Caporal, Lecteur, Tariq/Contractuelles) d'insérer, modifier ou supprimer directement
-- une ligne issue d'un import carnet photo via PostgREST, sans perturber les saisies manuelles.
DROP POLICY IF EXISTS "recolte_entries_photo_admin_only_insert" ON public.recolte_entries;
CREATE POLICY "recolte_entries_photo_admin_only_insert"
  ON public.recolte_entries
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      COALESCE(import_source, 'manual') <> 'photo_ocr'
      AND import_batch_id IS NULL
      AND photo_content_signature IS NULL
      AND photo_raw_hash IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_entries.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  );

DROP POLICY IF EXISTS "recolte_entries_photo_admin_only_update" ON public.recolte_entries;
CREATE POLICY "recolte_entries_photo_admin_only_update"
  ON public.recolte_entries
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (
    (
      COALESCE(import_source, 'manual') <> 'photo_ocr'
      AND import_batch_id IS NULL
      AND photo_content_signature IS NULL
      AND photo_raw_hash IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_entries.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  )
  WITH CHECK (
    (
      COALESCE(import_source, 'manual') <> 'photo_ocr'
      AND import_batch_id IS NULL
      AND photo_content_signature IS NULL
      AND photo_raw_hash IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_entries.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  );

DROP POLICY IF EXISTS "recolte_entries_photo_admin_only_delete" ON public.recolte_entries;
CREATE POLICY "recolte_entries_photo_admin_only_delete"
  ON public.recolte_entries
  AS RESTRICTIVE
  FOR DELETE
  TO authenticated
  USING (
    (
      COALESCE(import_source, 'manual') <> 'photo_ocr'
      AND import_batch_id IS NULL
      AND photo_content_signature IS NULL
      AND photo_raw_hash IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.company_id = recolte_entries.company_id
        AND p.role = 'admin'
        AND COALESCE(p.actif, TRUE) = TRUE
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(p.username, ''))) <> 'tariq'
        AND pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(p)->>'module_attribue', '')))
            NOT IN ('contractuelles', 'contractuels')
    )
  );

-- ---------------------------------------------------------------------
-- 4. TRANSACTION ATOMIQUE POSTGRESQL RÉSISTANTE AUX IMPORTS SIMULTANÉS
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.commit_recolte_photo_import(
  p_batch_id TEXT,
  p_company_id TEXT,
  p_content_signature TEXT,
  p_raw_files_hash TEXT,
  p_date TEXT,
  p_domaine_id TEXT,
  p_type_operation TEXT,
  p_total_caisses NUMERIC,
  p_workers_count INTEGER,
  p_admin_id TEXT,
  p_admin_nom TEXT,
  p_entries JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID;
  v_jwt_role TEXT;
  v_parsed_admin_uuid UUID;
  v_admin_profile RECORD;
  v_verified_admin_uuid UUID;
  v_verified_admin_id TEXT;
  v_verified_admin_nom TEXT;
  v_clean_company_id TEXT := TRIM(COALESCE(p_company_id, ''));
  v_clean_batch_id TEXT := TRIM(COALESCE(p_batch_id, ''));
  v_clean_sig TEXT := TRIM(COALESCE(p_content_signature, ''));
  v_clean_raw_hash TEXT := NULLIF(TRIM(COALESCE(p_raw_files_hash, '')), '');
  v_clean_date_txt TEXT := LEFT(TRIM(COALESCE(p_date, '')), 10);
  v_clean_date DATE;
  v_clean_domaine_id TEXT := NULLIF(TRIM(COALESCE(p_domaine_id, '')), '');
  v_clean_op_type TEXT := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_type_operation, '')), ''), 'RECOLTE'));
  v_expected_count INTEGER;
  v_item JSONB;
  v_item_id TEXT;
  v_raw_item_date TEXT;
  v_item_date_txt TEXT;
  v_item_date DATE;
  v_item_ouvrier_id TEXT;
  v_item_serre_id TEXT;
  v_raw_item_domaine TEXT;
  v_item_domaine_id TEXT;
  v_raw_item_op TEXT;
  v_item_op_type TEXT;
  v_raw_item_sig TEXT;
  v_raw_item_batch_id TEXT;
  v_item_caisses NUMERIC;
  v_caisses_col_type TEXT;
  v_caisses_is_integer BOOLEAN := FALSE;
  v_cell_key TEXT;
  v_worker_rec RECORD;
  v_serre_rec RECORD;
  v_domaine_ok BOOLEAN;
  v_seen_ids TEXT[] := ARRAY[]::TEXT[];
  v_seen_cells TEXT[] := ARRAY[]::TEXT[];
  v_seen_workers TEXT[] := ARRAY[]::TEXT[];
  v_computed_total NUMERIC := 0;
  v_workers_count_calc INTEGER := 0;
  v_existing_batch RECORD;
  v_existing_entry RECORD;
  v_sig_short TEXT;
  v_raw_short TEXT;
  v_entry_ids JSONB := '[]'::jsonb;
  v_inserted_count INTEGER := 0;
  v_row_count INTEGER := 0;
  v_present_count INTEGER := 0;
BEGIN
  -- -------------------------------------------------------------------
  -- ÉTAPE 1 : CONTRÔLE D'IDENTITÉ ET PRIVILÈGES ADMIN (AVANT TOUT VERROU/LECTURE)
  -- Ne jamais faire confiance à p_admin_id comme preuve d'identité.
  -- -------------------------------------------------------------------
  IF v_clean_company_id = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'company_id obligatoire pour valider un import carnet photo.';
  END IF;

  v_auth_uid := auth.uid();
  v_jwt_role := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');

  IF v_auth_uid IS NOT NULL THEN
    -- Appel sous session JWT (authenticated) : auth.uid() fait foi exclusivement
    IF NULLIF(TRIM(COALESCE(p_admin_id, '')), '') IS NOT NULL
       AND TRIM(p_admin_id) <> v_auth_uid::text THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : p_admin_id ne correspond pas au jeton utilisateur authentifié.';
    END IF;

    SELECT p.*
      INTO v_admin_profile
    FROM public.profiles p
    WHERE p.id = v_auth_uid;

    IF NOT FOUND
       OR v_admin_profile.role <> 'admin'
       OR COALESCE(v_admin_profile.actif, TRUE) = FALSE
       OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_admin_profile.username, ''))) = 'tariq'
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(v_admin_profile)->>'module_attribue', ''))) IN ('contractuelles', 'contractuels') THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : seul un Administrateur actif de cette entreprise peut enregistrer un import photo.';
    END IF;
  ELSE
    -- Appel backend privilégié (SERVICE_ROLE_KEY uniquement)
    IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
       AND v_jwt_role <> 'service_role' THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : rôle PostgreSQL ou jeton Administrateur non autorisé.';
    END IF;

    IF COALESCE(TRIM(p_admin_id), '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : identifiant Administrateur réel (UUID) requis même sous service_role.';
    END IF;

    v_parsed_admin_uuid := TRIM(p_admin_id)::uuid;

    SELECT p.*
      INTO v_admin_profile
    FROM public.profiles p
    WHERE p.id = v_parsed_admin_uuid;

    IF NOT FOUND
       OR v_admin_profile.role <> 'admin'
       OR COALESCE(v_admin_profile.actif, TRUE) = FALSE
       OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_admin_profile.username, ''))) = 'tariq'
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(v_admin_profile)->>'module_attribue', ''))) IN ('contractuelles', 'contractuels') THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : le profil Administrateur vérifié est introuvable, inactif, restreint ou hors entreprise.';
    END IF;
  END IF;

  v_verified_admin_uuid := v_admin_profile.id;
  v_verified_admin_id := v_admin_profile.id::text;
  v_verified_admin_nom := COALESCE(NULLIF(TRIM(COALESCE(v_admin_profile.nom, '')), ''), 'Administrateur');

  -- -------------------------------------------------------------------
  -- ÉTAPE 2 : VALIDATION STRICTE DU LOT ET DE CHAQUE ENTRÉE (ZÉRO ÉCRITURE PARTIELLE)
  -- -------------------------------------------------------------------
  IF v_clean_batch_id = '' OR LENGTH(v_clean_sig) < 16 THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'INVALID_BATCH_PARAMS',
      'error', 'Paramètres de lot ou signature métier invalides.'
    );
  END IF;

  IF v_clean_date_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'INVALID_DATE',
      'error', 'Date de récolte invalide (format YYYY-MM-DD attendu).'
    );
  END IF;

  BEGIN
    v_clean_date := v_clean_date_txt::date;
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'INVALID_DATE',
      'error', 'Date calendaire de récolte invalide.'
    );
  END;

  IF v_clean_op_type NOT IN ('RECOLTE', 'CHARGEMENT', 'DECHARGEMENT') THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'INVALID_OPERATION_TYPE',
      'error', 'Type d''opération de récolte invalide.'
    );
  END IF;

  IF v_clean_domaine_id IS NOT NULL THEN
    IF to_regclass('public.domaines') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM public.domaines d
         WHERE d.company_id IS NULL OR d.company_id = v_clean_company_id
       ) THEN
      SELECT EXISTS (
        SELECT 1 FROM public.domaines d
        WHERE d.id = v_clean_domaine_id
          AND (d.company_id IS NULL OR d.company_id = v_clean_company_id)
      ) INTO v_domaine_ok;

      IF NOT COALESCE(v_domaine_ok, FALSE) THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'INVALID_DOMAINE',
          'error', format('Domaine "%s" introuvable ou hors entreprise.', v_clean_domaine_id)
        );
      END IF;
    ELSIF v_clean_domaine_id NOT IN ('dom_d1', 'dom_d2', 'dom_d3', 'dom_d4', 'dom_d5') THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'INVALID_DOMAINE',
        'error', format('Domaine "%s" inconnu.', v_clean_domaine_id)
      );
    END IF;
  END IF;

  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'EMPTY_ENTRIES',
      'error', 'Le lot d''import photo doit contenir au moins une entrée valide.'
    );
  END IF;

  SELECT c.data_type INTO v_caisses_col_type
  FROM information_schema.columns c
  WHERE c.table_schema = 'public'
    AND c.table_name = 'recolte_entries'
    AND c.column_name = 'caisses'
  LIMIT 1;
  v_caisses_is_integer := COALESCE(v_caisses_col_type, '') IN ('integer', 'smallint', 'bigint');

  v_expected_count := jsonb_array_length(p_entries);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'INVALID_ENTRY_SHAPE',
        'error', 'Structure d''entrée invalide dans le lot photo.'
      );
    END IF;

    v_item_id := NULLIF(TRIM(COALESCE(v_item->>'id', '')), '');
    IF v_item_id IS NULL THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'MISSING_ENTRY_ID',
        'error', 'Identifiant d''entrée manquant dans le lot.'
      );
    END IF;

    IF v_item_id = ANY(v_seen_ids) THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'DUPLICATE_ENTRY_ID_IN_PAYLOAD',
        'error', format('Identifiant d''entrée en double dans le lot (%s).', v_item_id)
      );
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_item_id);

    -- Cohérence stricte date : chaque entrée doit porter exactement la date du lot (p_date)
    v_raw_item_date := NULLIF(TRIM(COALESCE(v_item->>'date', '')), '');
    IF v_raw_item_date IS NOT NULL THEN
      v_item_date_txt := LEFT(v_raw_item_date, 10);
      IF v_item_date_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'INVALID_ENTRY_DATE',
          'error', format('Date invalide pour l''entrée %s.', v_item_id)
        );
      END IF;
      BEGIN
        v_item_date := v_item_date_txt::date;
      EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'INVALID_ENTRY_DATE',
          'error', format('Date calendaire invalide pour l''entrée %s.', v_item_id)
        );
      END;

      IF v_item_date <> v_clean_date OR v_item_date_txt <> v_clean_date_txt THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'ENTRY_DATE_MISMATCH',
          'error', format('Date incohérente sur l''entrée %s : "%s" vs lot "%s".', v_item_id, v_item_date_txt, v_clean_date_txt)
        );
      END IF;
    ELSE
      v_item_date_txt := v_clean_date_txt;
      v_item_date := v_clean_date;
    END IF;

    -- Cohérence stricte type_operation : chaque entrée doit correspondre à p_type_operation
    v_raw_item_op := NULLIF(UPPER(TRIM(COALESCE(v_item->>'type_operation', ''))), '');
    IF v_raw_item_op IS NOT NULL THEN
      IF v_raw_item_op NOT IN ('RECOLTE', 'CHARGEMENT', 'DECHARGEMENT') THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'INVALID_ENTRY_OPERATION',
          'error', format('Opération invalide pour l''entrée %s.', v_item_id)
        );
      END IF;
      IF v_raw_item_op <> v_clean_op_type THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'ENTRY_OPERATION_MISMATCH',
          'error', format('Opération incohérente sur l''entrée %s : "%s" vs lot "%s".', v_item_id, v_raw_item_op, v_clean_op_type)
        );
      END IF;
      v_item_op_type := v_raw_item_op;
    ELSE
      v_item_op_type := v_clean_op_type;
    END IF;

    -- Cohérence optionnelle des métadonnées de lot sur l'entrée
    v_raw_item_sig := NULLIF(TRIM(COALESCE(v_item->>'photo_content_signature', '')), '');
    IF v_raw_item_sig IS NOT NULL AND v_raw_item_sig <> v_clean_sig THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'ENTRY_SIGNATURE_MISMATCH',
        'error', format('Signature métier incohérente sur l''entrée %s.', v_item_id)
      );
    END IF;

    v_raw_item_batch_id := NULLIF(TRIM(COALESCE(v_item->>'import_batch_id', '')), '');
    IF v_raw_item_batch_id IS NOT NULL AND v_raw_item_batch_id <> v_clean_batch_id THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'ENTRY_BATCH_MISMATCH',
        'error', format('Identifiant de lot incohérent sur l''entrée %s.', v_item_id)
      );
    END IF;

    -- Validation stricte des quantités : jamais d'arrondi ni modification silencieuse
    BEGIN
      v_item_caisses := (v_item->>'caisses')::numeric;
    EXCEPTION WHEN OTHERS THEN
      v_item_caisses := NULL;
    END;
    IF v_item_caisses IS NULL OR v_item_caisses <= 0 OR v_item_caisses > 100000 THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'INVALID_QUANTITY',
        'error', format('Quantité de caisses invalide (> 0 requis) pour l''entrée %s.', v_item_id)
      );
    END IF;
    IF ROUND(v_item_caisses, 2) <> v_item_caisses THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'INVALID_QUANTITY_PRECISION',
        'error', format('Quantité %s non autorisée (maximum 2 décimales exactes, aucun arrondi silencieux) pour l''entrée %s.', v_item_caisses, v_item_id)
      );
    END IF;
    IF v_caisses_is_integer AND v_item_caisses <> TRUNC(v_item_caisses) THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'SCHEMA_INTEGER_CAISSES_DECIMAL_REJECTED',
        'error', format('La colonne recolte_entries.caisses est encore INTEGER ; quantité décimale %s refusée sans arrondi pour l''entrée %s.', v_item_caisses, v_item_id)
      );
    END IF;
    v_computed_total := v_computed_total + v_item_caisses;

    -- Vérification stricte de l'ouvrier : existe, actif, même entreprise
    v_item_ouvrier_id := NULLIF(TRIM(COALESCE(v_item->>'ouvrier_id', '')), '');
    IF v_item_ouvrier_id IS NULL THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'MISSING_WORKER',
        'error', format('Ouvrier manquant sur l''entrée %s.', v_item_id)
      );
    END IF;

    SELECT o.id, o.company_id, o.numero, o.nom, o.actif
      INTO v_worker_rec
    FROM public.ouvriers o
    WHERE o.id = v_item_ouvrier_id;

    IF NOT FOUND
       OR TRIM(COALESCE(v_worker_rec.company_id, '')) <> v_clean_company_id
       OR COALESCE(v_worker_rec.actif, TRUE) = FALSE THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'INVALID_OR_INACTIVE_WORKER',
        'error', format('Ouvrier "%s" introuvable, inactif ou hors entreprise.', v_item_ouvrier_id)
      );
    END IF;

    IF NOT (v_item_ouvrier_id = ANY(v_seen_workers)) THEN
      v_seen_workers := array_append(v_seen_workers, v_item_ouvrier_id);
    END IF;

    -- Vérification stricte de la serre : existe, active, même entreprise
    v_item_serre_id := NULLIF(TRIM(COALESCE(v_item->>'serre_id', '')), '');
    IF v_item_serre_id IS NULL THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'MISSING_SERRE',
        'error', format('Serre manquante sur l''entrée %s.', v_item_id)
      );
    END IF;

    SELECT s.id, s.company_id, s.nom, s.actif, s.domaine_id
      INTO v_serre_rec
    FROM public.serres s
    WHERE s.id = v_item_serre_id;

    IF NOT FOUND
       OR TRIM(COALESCE(v_serre_rec.company_id, '')) <> v_clean_company_id
       OR COALESCE(v_serre_rec.actif, TRUE) = FALSE THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'INVALID_OR_INACTIVE_SERRE',
        'error', format('Serre "%s" introuvable, inactive ou hors entreprise.', v_item_serre_id)
      );
    END IF;

    -- Cohérence stricte domaine_id : chaque entrée doit correspondre exactement à p_domaine_id et à la serre
    v_raw_item_domaine := NULLIF(TRIM(COALESCE(v_item->>'domaine_id', '')), '');
    IF v_raw_item_domaine IS NOT NULL THEN
      IF v_clean_domaine_id IS NULL OR v_raw_item_domaine <> v_clean_domaine_id THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'ENTRY_DOMAINE_MISMATCH',
          'error', format('Domaine incohérent sur l''entrée %s : "%s" vs lot "%s".', v_item_id, v_raw_item_domaine, COALESCE(v_clean_domaine_id, 'NULL'))
        );
      END IF;
      v_item_domaine_id := v_raw_item_domaine;
    ELSE
      v_item_domaine_id := v_clean_domaine_id;
    END IF;

    IF v_item_domaine_id IS NOT NULL THEN
      IF NULLIF(TRIM(COALESCE(v_serre_rec.domaine_id, '')), '') IS NOT NULL
         AND TRIM(v_serre_rec.domaine_id) <> v_item_domaine_id THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'SERRE_DOMAINE_MISMATCH',
          'error', format('La serre "%s" n''appartient pas au domaine "%s".', v_serre_rec.nom, v_item_domaine_id)
        );
      END IF;
      IF NULLIF(TRIM(COALESCE(v_serre_rec.domaine_id, '')), '') IS NULL
         AND v_item_domaine_id IN ('dom_d1', 'dom_d3', 'dom_d4', 'dom_d5') THEN
        RETURN jsonb_build_object(
          'status', 'INVALID_INPUT',
          'duplicate', false,
          'code', 'SERRE_DOMAINE_MISMATCH',
          'error', format('La serre historique "%s" (sans domaine explicite) ne peut pas être rattachée au domaine "%s".', v_serre_rec.nom, v_item_domaine_id)
        );
      END IF;
    END IF;

    v_cell_key := v_item_ouvrier_id || '__' || v_item_serre_id || '__' || v_item_date_txt || '__' || v_item_op_type;
    IF v_cell_key = ANY(v_seen_cells) THEN
      RETURN jsonb_build_object(
        'status', 'INVALID_INPUT',
        'duplicate', false,
        'code', 'DUPLICATE_CELL_IN_PAYLOAD',
        'error', format('Cellule (ouvrier/serre) en double dans le lot (%s).', v_cell_key)
      );
    END IF;
    v_seen_cells := array_append(v_seen_cells, v_cell_key);
  END LOOP;

  v_workers_count_calc := COALESCE(array_length(v_seen_workers, 1), 0);

  IF p_total_caisses IS NOT NULL AND ABS(p_total_caisses - v_computed_total) > 0.0001 THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'TOTAL_CAISSES_MISMATCH',
      'error', format('Incohérence du total caisses : lot %s vs somme exacte lignes %s.', p_total_caisses, v_computed_total)
    );
  END IF;

  IF p_workers_count IS NOT NULL AND p_workers_count <> v_workers_count_calc THEN
    RETURN jsonb_build_object(
      'status', 'INVALID_INPUT',
      'duplicate', false,
      'code', 'WORKERS_COUNT_MISMATCH',
      'error', format('Incohérence du nombre d''ouvriers : lot %s vs %s distincts.', p_workers_count, v_workers_count_calc)
    );
  END IF;

  -- -------------------------------------------------------------------
  -- ÉTAPE 3 : VERROUS TRANSACTIONNELS EXCLUSIFS (CONCURRENCE MULTI-INSTANCES)
  -- -------------------------------------------------------------------
  PERFORM pg_advisory_xact_lock(hashtext('recolte_photo_sig:' || v_clean_company_id || ':' || v_clean_sig));
  PERFORM pg_advisory_xact_lock(hashtext('recolte_photo_batch:' || v_clean_company_id || ':' || v_clean_batch_id));
  IF v_clean_raw_hash IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('recolte_photo_raw:' || v_clean_company_id || ':' || v_clean_raw_hash));
  END IF;

  -- -------------------------------------------------------------------
  -- ÉTAPE 4 : IDEMPOTENCE & DÉTECTION DES CONFLITS (AVANT INSERTION)
  -- -------------------------------------------------------------------
  SELECT * INTO v_existing_batch
  FROM public.recolte_photo_import_batches b
  WHERE b.id = v_clean_batch_id
    AND b.company_id = v_clean_company_id
    AND b.status = 'COMMITTED'
  LIMIT 1;

  IF FOUND THEN
    IF v_existing_batch.content_signature <> v_clean_sig
       OR v_existing_batch.entries_count <> v_expected_count
       OR ABS(COALESCE(v_existing_batch.total_caisses, 0) - v_computed_total) > 0.0001 THEN
      RETURN jsonb_build_object(
        'status', 'DUPLICATE_CONFLICT',
        'duplicate', true,
        'match_type', 'batch_id_mismatch',
        'existing_batch_id', v_existing_batch.id,
        'existing_date', v_existing_batch.date,
        'existing_total_caisses', v_existing_batch.total_caisses,
        'error', 'Conflit de lot : cet identifiant de lot existe déjà avec un contenu différent.'
      );
    END IF;

    SELECT COUNT(*) INTO v_present_count
    FROM public.recolte_entries r
    WHERE r.company_id = v_clean_company_id
      AND r.import_batch_id = v_clean_batch_id
      AND r.id = ANY(v_seen_ids);

    IF v_present_count <> v_expected_count THEN
      RAISE EXCEPTION 'État incohérent sur reprise idempotente du lot % (%/% lignes présentes).',
        v_clean_batch_id, v_present_count, v_expected_count;
    END IF;

    RETURN jsonb_build_object(
      'status', 'IDEMPOTENT_RETRY',
      'duplicate', false,
      'batch_id', v_clean_batch_id,
      'expected_count', v_expected_count,
      'present_count', v_present_count,
      'inserted_count', 0
    );
  END IF;

  -- Contrôle principal : même signature métier déjà enregistrée dans la même entreprise
  SELECT * INTO v_existing_batch
  FROM public.recolte_photo_import_batches b
  WHERE b.company_id = v_clean_company_id
    AND b.status = 'COMMITTED'
    AND b.id <> v_clean_batch_id
    AND b.content_signature = v_clean_sig
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'DUPLICATE_CONFLICT',
      'duplicate', true,
      'match_type', 'content_signature',
      'existing_batch_id', v_existing_batch.id,
      'existing_date', v_existing_batch.date,
      'existing_total_caisses', v_existing_batch.total_caisses,
      'error', 'Doublon atomique bloqué : un carnet avec cette même signature métier a déjà été enregistré.'
    );
  END IF;

  -- Contrôle complémentaire : même empreinte brute des photos
  IF v_clean_raw_hash IS NOT NULL THEN
    SELECT * INTO v_existing_batch
    FROM public.recolte_photo_import_batches b
    WHERE b.company_id = v_clean_company_id
      AND b.status = 'COMMITTED'
      AND b.id <> v_clean_batch_id
      AND b.raw_files_hash = v_clean_raw_hash
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'status', 'DUPLICATE_CONFLICT',
        'duplicate', true,
        'match_type', 'raw_files_hash',
        'existing_batch_id', v_existing_batch.id,
        'existing_date', v_existing_batch.date,
        'existing_total_caisses', v_existing_batch.total_caisses,
        'error', 'Doublon atomique bloqué : cette même photo de carnet a déjà été importée.'
      );
    END IF;
  END IF;

  -- Filet de sécurité sur les lignes recolte_entries existantes (colonnes ou tags de notes)
  v_sig_short := UPPER(LEFT(REGEXP_REPLACE(v_clean_sig, '[^a-zA-Z0-9]', '', 'g'), 12));
  v_raw_short := UPPER(LEFT(REGEXP_REPLACE(COALESCE(v_clean_raw_hash, ''), '[^a-zA-Z0-9]', '', 'g'), 8));

  SELECT r.id, r.date::text AS date_txt, r.import_batch_id
    INTO v_existing_entry
  FROM public.recolte_entries r
  WHERE r.company_id = v_clean_company_id
    AND COALESCE(r.import_batch_id, '') <> v_clean_batch_id
    AND (
      r.photo_content_signature = v_clean_sig
      OR (v_clean_raw_hash IS NOT NULL AND r.photo_raw_hash = v_clean_raw_hash)
      OR (v_sig_short <> '' AND COALESCE(r.notes, '') ILIKE '%[CARNET-SIG:' || v_sig_short || ']%')
      OR (v_raw_short <> '' AND COALESCE(r.notes, '') ILIKE '%[CARNET-RAW:' || v_raw_short || ']%')
    )
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'DUPLICATE_CONFLICT',
      'duplicate', true,
      'match_type', 'recolte_entries',
      'existing_batch_id', v_existing_entry.import_batch_id,
      'existing_date', v_existing_entry.date_txt,
      'error', 'Doublon bloqué : des enregistrements portant cette signature de carnet existent déjà.'
    );
  END IF;

  -- Rejet explicite de tout conflit d'ID avec une entrée déjà présente (jamais d'ON CONFLICT DO NOTHING silencieux)
  SELECT r.id, r.company_id, r.date::text AS date_txt, r.import_batch_id
    INTO v_existing_entry
  FROM public.recolte_entries r
  WHERE r.id = ANY(v_seen_ids)
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'DUPLICATE_CONFLICT',
      'duplicate', true,
      'match_type', 'entry_id_conflict',
      'existing_batch_id', v_existing_entry.import_batch_id,
      'existing_date', v_existing_entry.date_txt,
      'error', format('Conflit d''identifiant rejeté : l''entrée "%s" existe déjà dans recolte_entries.', v_existing_entry.id)
    );
  END IF;

  -- -------------------------------------------------------------------
  -- ÉTAPE 5 : INSERTION ATOMIQUE + VÉRIFICATION POST-INSERTION + ROLLBACK STRICT
  -- -------------------------------------------------------------------
  SELECT COALESCE(jsonb_agg(e->>'id'), '[]'::jsonb) INTO v_entry_ids
  FROM jsonb_array_elements(p_entries) AS e;

  BEGIN
    INSERT INTO public.recolte_photo_import_batches (
      id, company_id, content_signature, raw_files_hash, date, domaine_id,
      type_operation, total_caisses, workers_count, entries_count, entry_ids,
      imported_by_id, imported_by_nom, status
    ) VALUES (
      v_clean_batch_id,
      v_clean_company_id,
      v_clean_sig,
      v_clean_raw_hash,
      v_clean_date_txt,
      v_clean_domaine_id,
      v_clean_op_type,
      v_computed_total,
      v_workers_count_calc,
      v_expected_count,
      v_entry_ids,
      v_verified_admin_id,
      v_verified_admin_nom,
      'COMMITTED'
    );

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
    LOOP
      v_item_id := TRIM(v_item->>'id');
      v_item_ouvrier_id := TRIM(v_item->>'ouvrier_id');
      v_item_serre_id := TRIM(v_item->>'serre_id');
      v_item_caisses := (v_item->>'caisses')::numeric;

      SELECT o.numero, o.nom INTO v_worker_rec
      FROM public.ouvriers o
      WHERE o.id = v_item_ouvrier_id AND o.company_id = v_clean_company_id;

      SELECT s.nom INTO v_serre_rec
      FROM public.serres s
      WHERE s.id = v_item_serre_id AND s.company_id = v_clean_company_id;

      INSERT INTO public.recolte_entries (
        id, company_id, date, serre_id, serre_nom, ouvrier_id,
        numero_ouvrier, nom_ouvrier, caisses, notes,
        created_by_id, created_by_nom, created_at, updated_at, updated_by_id,
        type_operation, domaine_id, import_source, import_batch_id,
        photo_content_signature, photo_raw_hash
      ) VALUES (
        v_item_id,
        v_clean_company_id,
        v_clean_date,
        v_item_serre_id,
        COALESCE(NULLIF(TRIM(v_serre_rec.nom), ''), v_item->>'serre_nom', ''),
        v_item_ouvrier_id,
        v_worker_rec.numero,
        v_worker_rec.nom,
        v_item_caisses,
        v_item->>'notes',
        v_verified_admin_uuid,
        v_verified_admin_nom,
        COALESCE((v_item->>'created_at')::timestamptz, NOW()),
        COALESCE((v_item->>'updated_at')::timestamptz, NOW()),
        v_verified_admin_id,
        v_clean_op_type,
        v_clean_domaine_id,
        'photo_ocr',
        v_clean_batch_id,
        v_clean_sig,
        v_clean_raw_hash
      );

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
      IF v_row_count <> 1 THEN
        RAISE EXCEPTION 'Échec insertion atomique sur recolte_entries pour id=% (ROW_COUNT=%).',
          v_item_id, v_row_count;
      END IF;

      v_inserted_count := v_inserted_count + v_row_count;
    END LOOP;

    SELECT COUNT(*) INTO v_present_count
    FROM public.recolte_entries r
    WHERE r.company_id = v_clean_company_id
      AND r.import_batch_id = v_clean_batch_id
      AND r.id = ANY(v_seen_ids);

    IF v_inserted_count <> v_expected_count OR v_present_count <> v_expected_count THEN
      RAISE EXCEPTION 'Rollback atomique : incohérence post-insertion (% insérées, % présentes sur % attendues).',
        v_inserted_count, v_present_count, v_expected_count;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    -- La sous-transaction BEGIN...EXCEPTION annule automatiquement toute écriture partielle
    RETURN jsonb_build_object(
      'status', 'DUPLICATE_CONFLICT',
      'duplicate', true,
      'match_type', 'unique_constraint',
      'error', 'Doublon ou conflit d''identifiant bloqué atomiquement par contrainte unique PostgreSQL.'
    );
  END;

  RETURN jsonb_build_object(
    'status', 'COMMITTED',
    'duplicate', false,
    'batch_id', v_clean_batch_id,
    'expected_count', v_expected_count,
    'inserted_count', v_inserted_count,
    'present_count', v_present_count
  );
END;
$$;

-- ---------------------------------------------------------------------
-- 5. LIBÉRATION PROPRE D'UN LOT SI TOUTES SES LIGNES ONT ÉTÉ SUPPRIMÉES
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.void_recolte_photo_batches_if_empty(
  p_company_id TEXT,
  p_batch_ids TEXT[],
  p_admin_id TEXT DEFAULT NULL
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_auth_uid UUID;
  v_jwt_role TEXT;
  v_parsed_admin_uuid UUID;
  v_admin_profile RECORD;
  v_clean_company_id TEXT := TRIM(COALESCE(p_company_id, ''));
  v_batch_id TEXT;
  v_remaining INTEGER;
  v_voided INTEGER := 0;
BEGIN
  IF v_clean_company_id = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'company_id obligatoire.';
  END IF;

  v_auth_uid := auth.uid();
  v_jwt_role := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');

  IF v_auth_uid IS NOT NULL THEN
    IF NULLIF(TRIM(COALESCE(p_admin_id, '')), '') IS NOT NULL
       AND TRIM(p_admin_id) <> v_auth_uid::text THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : p_admin_id incohérent avec le jeton authentifié.';
    END IF;

    SELECT p.*
      INTO v_admin_profile
    FROM public.profiles p
    WHERE p.id = v_auth_uid;

    IF NOT FOUND
       OR v_admin_profile.role <> 'admin'
       OR COALESCE(v_admin_profile.actif, TRUE) = FALSE
       OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_admin_profile.username, ''))) = 'tariq'
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(v_admin_profile)->>'module_attribue', ''))) IN ('contractuelles', 'contractuels') THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : Administrateur actif de l''entreprise requis.';
    END IF;
  ELSE
    IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
       AND v_jwt_role <> 'service_role' THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : privilège serveur ou Administrateur authentifié requis.';
    END IF;

    IF COALESCE(TRIM(p_admin_id), '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : identifiant Administrateur réel (UUID) requis sous service_role.';
    END IF;

    v_parsed_admin_uuid := TRIM(p_admin_id)::uuid;

    SELECT p.*
      INTO v_admin_profile
    FROM public.profiles p
    WHERE p.id = v_parsed_admin_uuid;

    IF NOT FOUND
       OR v_admin_profile.role <> 'admin'
       OR COALESCE(v_admin_profile.actif, TRUE) = FALSE
       OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(v_admin_profile.username, ''))) = 'tariq'
       OR pg_catalog.lower(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(v_admin_profile)->>'module_attribue', ''))) IN ('contractuelles', 'contractuels') THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : profil Administrateur introuvable, inactif, restreint ou hors entreprise.';
    END IF;
  END IF;

  IF p_batch_ids IS NULL OR array_length(p_batch_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  FOREACH v_batch_id IN ARRAY p_batch_ids
  LOOP
    SELECT COUNT(*) INTO v_remaining
    FROM public.recolte_entries r
    WHERE r.company_id = v_clean_company_id
      AND r.import_batch_id = v_batch_id;

    IF v_remaining = 0 THEN
      UPDATE public.recolte_photo_import_batches
      SET status = 'VOIDED',
          voided_at = NOW()
      WHERE id = v_batch_id
        AND company_id = v_clean_company_id
        AND status = 'COMMITTED';

      IF FOUND THEN
        v_voided := v_voided + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN v_voided;
END;
$$;

-- ---------------------------------------------------------------------
-- 6. PRIVILÈGES EXECUTE STRICTS (INTERDIT À PUBLIC ET ANON)
-- ---------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.commit_recolte_photo_import(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, TEXT, TEXT, JSONB
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.commit_recolte_photo_import(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, TEXT, TEXT, JSONB
) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.void_recolte_photo_batches_if_empty(
  TEXT, TEXT[], TEXT
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.void_recolte_photo_batches_if_empty(
  TEXT, TEXT[], TEXT
) TO authenticated, service_role;
