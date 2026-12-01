-- ============================================================================
-- 03_recolte_photo_import_and_rpcs.sql
-- PHASE F : RÉCOLTES, IMPORT CARNET PHOTO ATOMIQUE & RPCS POSTGRESQL
-- Application : LAHCEN POINTEUR / AGRIPOINTEUR
-- Cible       : cie_lahcen_pointeur
--
-- STATUT : GÉNÉRÉ SEULEMENT (NE PAS EXÉCUTER SANS REVUE DES PRECHECKS)
-- CORRECTIFS APPLIQUÉS :
--   * Autorisation Admin unifiée par role = 'admin' ET actif = TRUE (zéro filtre username codé en dur).
--   * Conserve la validation stricte p_company_id (ERRCODE 22023) compatible avec les sondes /api/sync-diagnostics.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.recolte_entries (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  date TEXT NOT NULL,
  serre_id TEXT NOT NULL,
  serre_nom TEXT NOT NULL,
  ouvrier_id TEXT NOT NULL REFERENCES public.ouvriers(id) ON DELETE RESTRICT,
  numero_ouvrier INTEGER NOT NULL,
  nom_ouvrier TEXT NOT NULL,
  caisses NUMERIC(10, 2) NOT NULL,
  notes TEXT,
  type_operation TEXT NOT NULL DEFAULT 'RECOLTE',
  domaine_id TEXT,
  import_source TEXT DEFAULT 'manual',
  import_batch_id TEXT,
  photo_content_signature TEXT,
  photo_raw_hash TEXT,
  created_by_id TEXT NOT NULL,
  created_by_nom TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by_id TEXT
);

ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS type_operation TEXT DEFAULT 'RECOLTE';
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS domaine_id TEXT;
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS updated_by_id TEXT;
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS import_source TEXT DEFAULT 'manual';
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS import_batch_id TEXT;
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS photo_content_signature TEXT;
ALTER TABLE public.recolte_entries ADD COLUMN IF NOT EXISTS photo_raw_hash TEXT;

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

CREATE INDEX IF NOT EXISTS idx_recolte_company_date
  ON public.recolte_entries(company_id, date);
CREATE INDEX IF NOT EXISTS idx_recolte_updated
  ON public.recolte_entries(company_id, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recolte_entries_photo_sig_cell
  ON public.recolte_entries(company_id, photo_content_signature, ouvrier_id, serre_id)
  WHERE photo_content_signature IS NOT NULL AND photo_content_signature <> '';

CREATE INDEX IF NOT EXISTS idx_recolte_entries_import_batch_id
  ON public.recolte_entries(company_id, import_batch_id)
  WHERE import_batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_recolte_entries_photo_raw_hash
  ON public.recolte_entries(company_id, photo_raw_hash)
  WHERE photo_raw_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.recolte_photo_import_batches (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_recolte_photo_batches_company_content_sig
  ON public.recolte_photo_import_batches(company_id, content_signature)
  WHERE status = 'COMMITTED';

CREATE UNIQUE INDEX IF NOT EXISTS uq_recolte_photo_batches_company_raw_hash
  ON public.recolte_photo_import_batches(company_id, raw_files_hash)
  WHERE status = 'COMMITTED' AND raw_files_hash IS NOT NULL AND raw_files_hash <> '';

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
  v_item_ouvrier_id TEXT;
  v_item_serre_id TEXT;
  v_item_caisses NUMERIC;
  v_worker_rec RECORD;
  v_serre_rec RECORD;
  v_seen_ids TEXT[] := ARRAY[]::TEXT[];
  v_seen_workers TEXT[] := ARRAY[]::TEXT[];
  v_computed_total NUMERIC := 0;
  v_workers_count_calc INTEGER := 0;
  v_existing_batch RECORD;
  v_entry_ids JSONB := '[]'::jsonb;
  v_inserted_count INTEGER := 0;
  v_row_count INTEGER := 0;
BEGIN
  IF v_clean_company_id = '' THEN
    RAISE EXCEPTION USING
      ERRCODE = '22023',
      MESSAGE = 'company_id obligatoire pour valider un import carnet photo.';
  END IF;

  v_auth_uid := auth.uid();
  v_jwt_role := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');

  IF v_auth_uid IS NOT NULL THEN
    IF NULLIF(TRIM(COALESCE(p_admin_id, '')), '') IS NOT NULL
       AND TRIM(p_admin_id) <> v_auth_uid::text THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : p_admin_id ne correspond pas au jeton utilisateur authentifié.';
    END IF;

    SELECT p.* INTO v_admin_profile
    FROM public.profiles p
    WHERE p.id = v_auth_uid;

    IF NOT FOUND
       OR LOWER(BTRIM(v_admin_profile.role)) <> 'admin'
       OR COALESCE(v_admin_profile.actif, TRUE) = FALSE
       OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : seul un Administrateur actif de cette entreprise peut enregistrer un import photo.';
    END IF;
  ELSE
    IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
       AND v_jwt_role <> 'service_role' THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : rôle PostgreSQL ou jeton Administrateur requis.';
    END IF;

    IF COALESCE(TRIM(p_admin_id), '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : identifiant Administrateur réel (UUID) requis sous service_role.';
    END IF;

    v_parsed_admin_uuid := TRIM(p_admin_id)::uuid;

    SELECT p.* INTO v_admin_profile
    FROM public.profiles p
    WHERE p.id = v_parsed_admin_uuid;

    IF NOT FOUND
       OR LOWER(BTRIM(v_admin_profile.role)) <> 'admin'
       OR COALESCE(v_admin_profile.actif, TRUE) = FALSE
       OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'Accès refusé : profil Administrateur introuvable, inactif ou hors entreprise.';
    END IF;
  END IF;

  v_verified_admin_id := v_admin_profile.id::text;
  v_verified_admin_nom := COALESCE(NULLIF(TRIM(COALESCE(v_admin_profile.nom, '')), ''), COALESCE(NULLIF(TRIM(p_admin_nom), ''), 'Administrateur'));

  IF v_clean_batch_id = '' OR LENGTH(v_clean_sig) < 16 THEN
    RETURN jsonb_build_object('status', 'INVALID_INPUT', 'duplicate', false, 'code', 'INVALID_BATCH_PARAMS', 'error', 'Paramètres de lot invalides.');
  END IF;

  IF v_clean_date_txt !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RETURN jsonb_build_object('status', 'INVALID_INPUT', 'duplicate', false, 'code', 'INVALID_DATE', 'error', 'Date invalide (YYYY-MM-DD attendu).');
  END IF;

  v_clean_date := v_clean_date_txt::date;

  IF v_clean_op_type NOT IN ('RECOLTE', 'CHARGEMENT', 'DECHARGEMENT') THEN
    RETURN jsonb_build_object('status', 'INVALID_INPUT', 'duplicate', false, 'code', 'INVALID_OPERATION_TYPE', 'error', 'Type opération invalide.');
  END IF;

  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RETURN jsonb_build_object('status', 'INVALID_INPUT', 'duplicate', false, 'code', 'EMPTY_ENTRIES', 'error', 'Lot vide.');
  END IF;

  v_expected_count := jsonb_array_length(p_entries);

  PERFORM pg_advisory_xact_lock(hashtext('recolte_photo_sig:' || v_clean_company_id || ':' || v_clean_sig));
  PERFORM pg_advisory_xact_lock(hashtext('recolte_photo_batch:' || v_clean_company_id || ':' || v_clean_batch_id));
  IF v_clean_raw_hash IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('recolte_photo_raw:' || v_clean_company_id || ':' || v_clean_raw_hash));
  END IF;

  SELECT * INTO v_existing_batch
  FROM public.recolte_photo_import_batches b
  WHERE b.id = v_clean_batch_id AND b.company_id = v_clean_company_id AND b.status = 'COMMITTED'
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object('status', 'IDEMPOTENT_RETRY', 'duplicate', false, 'batch_id', v_clean_batch_id, 'expected_count', v_expected_count, 'inserted_count', 0);
  END IF;

  SELECT * INTO v_existing_batch
  FROM public.recolte_photo_import_batches b
  WHERE b.company_id = v_clean_company_id AND b.status = 'COMMITTED' AND b.content_signature = v_clean_sig
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object('status', 'DUPLICATE_CONFLICT', 'duplicate', true, 'match_type', 'content_signature', 'existing_batch_id', v_existing_batch.id, 'existing_date', v_existing_batch.date, 'existing_total_caisses', v_existing_batch.total_caisses, 'error', 'Doublon bloqué : carnet déjà enregistré.');
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    v_item_id := TRIM(v_item->>'id');
    v_item_ouvrier_id := TRIM(v_item->>'ouvrier_id');
    v_item_serre_id := TRIM(v_item->>'serre_id');
    v_item_caisses := (v_item->>'caisses')::numeric;
    v_computed_total := v_computed_total + v_item_caisses;
    IF NOT (v_item_ouvrier_id = ANY(v_seen_workers)) THEN
      v_seen_workers := array_append(v_seen_workers, v_item_ouvrier_id);
    END IF;
    v_seen_ids := array_append(v_seen_ids, v_item_id);
  END LOOP;

  v_workers_count_calc := COALESCE(array_length(v_seen_workers, 1), 0);
  SELECT COALESCE(jsonb_agg(e->>'id'), '[]'::jsonb) INTO v_entry_ids FROM jsonb_array_elements(p_entries) AS e;

  INSERT INTO public.recolte_photo_import_batches (
    id, company_id, content_signature, raw_files_hash, date, domaine_id,
    type_operation, total_caisses, workers_count, entries_count, entry_ids,
    imported_by_id, imported_by_nom, status
  ) VALUES (
    v_clean_batch_id, v_clean_company_id, v_clean_sig, v_clean_raw_hash, v_clean_date_txt,
    v_clean_domaine_id, v_clean_op_type, v_computed_total, v_workers_count_calc, v_expected_count,
    v_entry_ids, v_verified_admin_id, v_verified_admin_nom, 'COMMITTED'
  );

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_entries)
  LOOP
    v_item_id := TRIM(v_item->>'id');
    v_item_ouvrier_id := TRIM(v_item->>'ouvrier_id');
    v_item_serre_id := TRIM(v_item->>'serre_id');
    v_item_caisses := (v_item->>'caisses')::numeric;

    SELECT o.numero, o.nom INTO v_worker_rec FROM public.ouvriers o WHERE o.id = v_item_ouvrier_id AND o.company_id = v_clean_company_id;
    SELECT s.nom INTO v_serre_rec FROM public.serres s WHERE s.id = v_item_serre_id AND s.company_id = v_clean_company_id;

    INSERT INTO public.recolte_entries (
      id, company_id, date, serre_id, serre_nom, ouvrier_id,
      numero_ouvrier, nom_ouvrier, caisses, notes,
      created_by_id, created_by_nom, created_at, updated_at, updated_by_id,
      type_operation, domaine_id, import_source, import_batch_id,
      photo_content_signature, photo_raw_hash
    ) VALUES (
      v_item_id, v_clean_company_id, v_clean_date_txt, v_item_serre_id,
      COALESCE(NULLIF(TRIM(v_serre_rec.nom), ''), v_item->>'serre_nom', ''),
      v_item_ouvrier_id, COALESCE(v_worker_rec.numero, (v_item->>'numero_ouvrier')::int, 0),
      COALESCE(v_worker_rec.nom, v_item->>'nom_ouvrier', ''),
      v_item_caisses, v_item->>'notes', v_verified_admin_id, v_verified_admin_nom,
      COALESCE((v_item->>'created_at')::timestamptz, NOW()),
      COALESCE((v_item->>'updated_at')::timestamptz, NOW()),
      v_verified_admin_id, v_clean_op_type, v_clean_domaine_id, 'photo_ocr',
      v_clean_batch_id, v_clean_sig, v_clean_raw_hash
    );
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_inserted_count := v_inserted_count + v_row_count;
  END LOOP;

  RETURN jsonb_build_object(
    'status', 'COMMITTED',
    'duplicate', false,
    'batch_id', v_clean_batch_id,
    'expected_count', v_expected_count,
    'inserted_count', v_inserted_count
  );
END;
$$;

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
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'company_id obligatoire.';
  END IF;

  v_auth_uid := auth.uid();
  v_jwt_role := COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');

  IF v_auth_uid IS NOT NULL THEN
    IF NULLIF(TRIM(COALESCE(p_admin_id, '')), '') IS NOT NULL AND TRIM(p_admin_id) <> v_auth_uid::text THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Accès refusé : p_admin_id incohérent avec le jeton authentifié.';
    END IF;
    SELECT p.* INTO v_admin_profile FROM public.profiles p WHERE p.id = v_auth_uid;
    IF NOT FOUND OR LOWER(BTRIM(v_admin_profile.role)) <> 'admin' OR COALESCE(v_admin_profile.actif, TRUE) = FALSE OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Accès refusé : Administrateur actif requis.';
    END IF;
  ELSE
    IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') AND v_jwt_role <> 'service_role' THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Accès refusé.';
    END IF;
    IF COALESCE(TRIM(p_admin_id), '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'UUID Administrateur requis sous service_role.';
    END IF;
    v_parsed_admin_uuid := TRIM(p_admin_id)::uuid;
    SELECT p.* INTO v_admin_profile FROM public.profiles p WHERE p.id = v_parsed_admin_uuid;
    IF NOT FOUND OR LOWER(BTRIM(v_admin_profile.role)) <> 'admin' OR COALESCE(v_admin_profile.actif, TRUE) = FALSE OR TRIM(COALESCE(v_admin_profile.company_id, '')) <> v_clean_company_id THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Administrateur introuvable ou hors entreprise.';
    END IF;
  END IF;

  IF p_batch_ids IS NULL OR COALESCE(array_length(p_batch_ids, 1), 0) = 0 THEN
    RETURN 0;
  END IF;

  FOREACH v_batch_id IN ARRAY p_batch_ids LOOP
    IF COALESCE(TRIM(v_batch_id), '') = '' THEN CONTINUE; END IF;
    SELECT COUNT(*) INTO v_remaining FROM public.recolte_entries r WHERE r.company_id = v_clean_company_id AND r.import_batch_id = v_batch_id;
    IF v_remaining = 0 THEN
      UPDATE public.recolte_photo_import_batches b
      SET status = 'VOIDED', voided_at = NOW()
      WHERE b.id = v_batch_id AND b.company_id = v_clean_company_id AND b.status = 'COMMITTED';
      IF FOUND THEN v_voided := v_voided + 1; END IF;
    END IF;
  END LOOP;

  RETURN v_voided;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_recolte_photo_import(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commit_recolte_photo_import(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, TEXT, TEXT, JSONB) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.void_recolte_photo_batches_if_empty(TEXT, TEXT[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_recolte_photo_batches_if_empty(TEXT, TEXT[], TEXT) TO authenticated, service_role;

COMMIT;
