import { isSupabaseConfigured, supabase } from './supabaseClient';
import {
  STORAGE_KEYS,
  getDefaultDomaineId,
  isProvisionalDefaultOuvrier,
  isProvisionalDefaultTache,
  reconcileAffectationsFromRemote,
  reconcileCompaniesFromRemote,
  reconcileDomainesFromRemote,
  reconcileGazoilConfigFromRemote,
  reconcileGazoilMouvementsFromRemote,
  reconcileOuvriersFromRemote,
  reconcilePointagesFromRemote,
  reconcileRecoltesFromRemote,
  reconcileSerresFromRemote,
  reconcileTacheSerresFromRemote,
  reconcileTachesFromRemote,
  reconcileOuvrierDomaineAffectationsFromRemote,
  mergeHeuresSupplementairesServerData,
  mergeTachesSupplementairesServerData,
  getSyncedGazoilMouvementIds,
  markGazoilMouvementsSynced,
  unmarkGazoilMouvementSynced,
} from './storage';
import {
  OUTBOX_KEYS,
  SyncErrorDetail,
  classifySyncError,
  dequeueOutboxOpsById,
  enqueueOutboxOp,
  getOutboxOps,
  isDeletedTombstone,
  markOutboxOpsFailed,
  migrateLegacySyncQueue,
  safeReadJson,
  OutboxOp,
} from './syncOutbox';
import { TacheSerreConfig } from '../types';

export interface SupabaseSyncOptions {
  client?: any;
  skipSessionCheck?: boolean;
  ignoreNavigatorOnline?: boolean;
  allowedTables?: Set<string>;
  force?: boolean;
}

export interface CorePullResult {
  pulledCounts: Record<string, number>;
  errors: Array<{ table: string; error: string; classified?: SyncErrorDetail }>;
}

export interface CorePushResult {
  pushedCount: number;
  failedCount: number;
  errors: Array<{ table: string; entityId: string; error: string; classified?: SyncErrorDetail }>;
}

// Map local storage keys to Supabase table names
const TABLE_MAP: Record<string, string> = {
  [STORAGE_KEYS.COMPANIES]: 'companies',
  [STORAGE_KEYS.DOMAINES]: 'domaines',
  [STORAGE_KEYS.OUVRIERS]: 'ouvriers',
  [STORAGE_KEYS.TACHES]: 'taches',
  [STORAGE_KEYS.POINTAGES]: 'pointages',
  [STORAGE_KEYS.AFFECTATIONS]: 'affectations',
  [STORAGE_KEYS.TACHE_SERRES]: 'tache_serres',
  [STORAGE_KEYS.RECOLTE]: 'recolte_entries',
  [STORAGE_KEYS.SERRES]: 'serres',
  [STORAGE_KEYS.HEURES_SUPP]: 'heures_supplementaires',
  [STORAGE_KEYS.TACHES_SUPP]: 'taches_supplementaires',
  [STORAGE_KEYS.GAZOIL_CONFIG]: 'gazoil_config',
  [STORAGE_KEYS.GAZOIL_MOUVEMENTS]: 'gazoil_mouvements',
  [STORAGE_KEYS.OUVRIER_DOMAINES_AFFECTATIONS]: 'ouvrier_domaine_affectations',
};

function isOnline(ignoreNavigatorOnline?: boolean): boolean {
  if (ignoreNavigatorOnline) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return true;
}

async function hasActiveSession(client: any, options?: SupabaseSyncOptions): Promise<boolean> {
  if (options?.skipSessionCheck) return true;
  if (!client?.auth?.getSession) return Boolean(options?.client);
  try {
    const { data: sessionData } = await client.auth.getSession();
    return Boolean(sessionData?.session);
  } catch {
    return false;
  }
}

function isBlockedSerre23Payload(tableName: string, data: any): boolean {
  if (tableName !== 'serres' || !data) return false;
  return (
    data.id === 'serre_23' &&
    (!data.domaine_id || data.domaine_id === 'dom_d3' || String(data.code || '').toUpperCase() === 'S23')
  );
}

function cleanNullableText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanNullableNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingTableError(error: any): boolean {
  const code = String(error?.code || '').toUpperCase();
  const msg = String(error?.message || error?.details || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('could not find the table') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

export const POINTAGES_DB_COLUMNS = [
  'id',
  'company_id',
  'ouvrier_id',
  'numero_ouvrier',
  'date',
  'present',
  'tache_id',
  'domaine_id',
  'serre_id',
  'serre_nom',
  'heure',
  'timestamp',
  'prix',
  'tarif_excep',
  'remuneration',
  'created_by_id',
  'created_by_nom',
  'created_by_role',
  'source_role',
  'updated_at',
] as const;

export const AFFECTATIONS_DB_COLUMNS = [
  'id',
  'company_id',
  'ouvrier_id',
  'numero_ouvrier',
  'tache_id',
  'domaine_id',
  'serre_id',
  'serre_nom',
  'serres_ids',
  'serres_noms',
  'prix',
  'tarif_excep',
  'remuneration',
  'created_by_id',
  'created_by_nom',
  'created_by_role',
  'source_role',
  'date',
  'timestamp',
  'updated_at',
] as const;

export function normalizePayloadForSupabase(tableName: string, rawData: any): any {
  if (!rawData || typeof rawData !== 'object') return rawData;
  const data = { ...rawData };

  // Mapper createdAt -> created_at si présent
  if ('createdAt' in data) {
    if (!data.created_at && data.createdAt) {
      data.created_at = data.createdAt;
    }
    delete data.createdAt;
  }
  if ('updatedAt' in data) {
    if (!data.updated_at && data.updatedAt) {
      data.updated_at = data.updatedAt;
    }
    delete data.updatedAt;
  }

  if (tableName === 'pointages') {
    const rawTs = Number(data.timestamp);
    return {
      id: String(data.id || '').trim(),
      company_id: cleanNullableText(data.company_id),
      ouvrier_id: cleanNullableText(data.ouvrier_id),
      numero_ouvrier: Math.trunc(Number(data.numero_ouvrier || 0)) || 0,
      date: String(data.date || '').trim(),
      present: data.present !== false,
      tache_id: cleanNullableText(data.tache_id),
      domaine_id: cleanNullableText(data.domaine_id),
      serre_id: cleanNullableText(data.serre_id),
      serre_nom: cleanNullableText(data.serre_nom),
      heure: cleanNullableText(data.heure) || '07:00:00',
      timestamp: Number.isFinite(rawTs) && rawTs > 0 ? Math.trunc(rawTs) : Date.now(),
      prix: cleanNullableNumber(data.prix),
      tarif_excep: cleanNullableNumber(data.tarif_excep),
      remuneration: cleanNullableNumber(data.remuneration),
      created_by_id: cleanNullableText(data.created_by_id),
      created_by_nom: cleanNullableText(data.created_by_nom),
      created_by_role: cleanNullableText(data.created_by_role),
      source_role: cleanNullableText(data.source_role),
      updated_at: cleanNullableText(data.updated_at) || new Date().toISOString(),
    };
  }

  if (tableName === 'affectations') {
    const rawTs = Number(data.timestamp);
    return {
      id: String(data.id || '').trim(),
      company_id: cleanNullableText(data.company_id),
      ouvrier_id: cleanNullableText(data.ouvrier_id),
      numero_ouvrier: Math.trunc(Number(data.numero_ouvrier || 0)) || 0,
      tache_id: cleanNullableText(data.tache_id),
      domaine_id: cleanNullableText(data.domaine_id),
      serre_id: cleanNullableText(data.serre_id),
      serre_nom: cleanNullableText(data.serre_nom),
      serres_ids: Array.isArray(data.serres_ids) ? data.serres_ids : [],
      serres_noms: Array.isArray(data.serres_noms) ? data.serres_noms : [],
      prix: cleanNullableNumber(data.prix),
      tarif_excep: cleanNullableNumber(data.tarif_excep),
      remuneration: cleanNullableNumber(data.remuneration),
      created_by_id: cleanNullableText(data.created_by_id),
      created_by_nom: cleanNullableText(data.created_by_nom),
      created_by_role: cleanNullableText(data.created_by_role),
      source_role: cleanNullableText(data.source_role),
      date: String(data.date || '').trim(),
      timestamp: Number.isFinite(rawTs) && rawTs > 0 ? Math.trunc(rawTs) : Date.now(),
      updated_at: cleanNullableText(data.updated_at) || new Date().toISOString(),
    };
  }

  if (tableName === 'ouvriers') {
    return {
      id: String(data.id || '').trim(),
      company_id: cleanNullableText(data.company_id),
      numero: Math.trunc(Number(data.numero || 0)) || 0,
      nom: String(data.nom || '').trim(),
      actif: data.actif !== false,
      telephone: cleanNullableText(data.telephone),
      notes: cleanNullableText(data.notes),
      created_at: cleanNullableText(data.created_at) || new Date().toISOString(),
      updated_at: cleanNullableText(data.updated_at) || new Date().toISOString(),
    };
  }

  if (tableName === 'taches') {
    return {
      id: String(data.id || '').trim(),
      company_id: cleanNullableText(data.company_id),
      code: cleanNullableText(data.code),
      nom: String(data.nom || '').trim(),
      actif: data.actif !== false,
      couleur: cleanNullableText(data.couleur),
      domaine_id: cleanNullableText(data.domaine_id),
      description: cleanNullableText(data.description),
      ouvriers_autorises: data.ouvriers_autorises ?? 'tous',
      created_at: cleanNullableText(data.created_at) || new Date().toISOString(),
      updated_at: cleanNullableText(data.updated_at) || new Date().toISOString(),
    };
  }

  if (tableName === 'recolte_entries') {
    const { sync_status: _sync, ...dbRow } = data;
    return dbRow;
  }

  if (tableName === 'gazoil_config' || tableName === 'gazoil_configs') {
    const stockInitial = cleanNullableNumber(data.stock_initial ?? data.stockInitial);
    const seuilAlerte = cleanNullableNumber(data.seuil_alerte ?? data.seuilAlerte);
    const payload: Record<string, any> = {
      company_id: cleanNullableText(data.company_id),
      stock_initial: stockInitial !== null ? Math.round(stockInitial * 100) / 100 : 0,
      initial_set: Boolean(data.initial_set ?? data.initialSet ?? false),
      seuil_alerte: seuilAlerte !== null ? Math.round(seuilAlerte * 100) / 100 : 20,
      commande_active:
        data.commande_active !== undefined
          ? data.commande_active
          : data.commandeActive ?? null,
      notified_below_threshold: Boolean(
        data.notified_below_threshold ?? data.notifiedBelowThreshold ?? false
      ),
      updated_at: cleanNullableText(data.updated_at) || new Date().toISOString(),
    };
    const updatedById = cleanNullableText(data.updated_by_id);
    if (updatedById) payload.updated_by_id = updatedById;
    const updatedByNom = cleanNullableText(data.updated_by_nom);
    if (updatedByNom) payload.updated_by_nom = updatedByNom;
    const prixUnitaire = cleanNullableNumber(data.prix_unitaire);
    if (prixUnitaire !== null) payload.prix_unitaire = Math.round(prixUnitaire * 100) / 100;
    return payload;
  }

  if (tableName === 'gazoil_mouvements') {
    const rawQty = cleanNullableNumber(data.quantite ?? data.litres);
    const quantite = rawQty !== null ? Math.round(rawQty * 100) / 100 : 0;
    const rawTs = Number(data.timestamp);
    const remarque = cleanNullableText(data.remarque ?? data.commentaire);
    const payload: Record<string, any> = {
      id: String(data.id || '').trim(),
      company_id: cleanNullableText(data.company_id),
      type: data.type === 'entree' ? 'entree' : 'sortie',
      date: String(data.date || '').trim(),
      quantite,
      engin_ou_tache:
        data.type === 'sortie' ? cleanNullableText(data.engin_ou_tache) : null,
      remarque,
      timestamp: Number.isFinite(rawTs) && rawTs > 0 ? Math.trunc(rawTs) : Date.now(),
      updated_at: cleanNullableText(data.updated_at) || new Date().toISOString(),
    };
    if (remarque) {
      payload.commentaire = remarque;
    }
    const createdByNom = cleanNullableText(data.created_by_nom);
    if (createdByNom) {
      payload.created_by_nom = createdByNom;
    }
    const createdById = cleanNullableText(data.created_by_id);
    if (createdById && UUID_REGEX.test(createdById)) {
      payload.created_by_id = createdById;
    }
    const createdAt = cleanNullableText(data.created_at);
    if (createdAt) {
      payload.created_at = createdAt;
    }
    return payload;
  }

  if (tableName === 'domaines') {
    return {
      id: data.id,
      company_id: data.company_id,
      nom: data.nom,
      ordre: data.ordre ?? 1,
      updated_at: data.updated_at || new Date().toISOString(),
    };
  }

  if (tableName === 'companies') {
    return {
      id: data.id,
      nom: data.nom,
      code: data.code,
      ville: data.ville ?? null,
      created_at: data.created_at || new Date().toISOString(),
      updated_at: data.updated_at || new Date().toISOString(),
    };
  }

  if (tableName === 'ouvrier_domaine_affectations') {
    const serreIds = Array.isArray(data.serre_ids)
      ? data.serre_ids
      : Array.isArray(data.serres_ids)
        ? data.serres_ids
        : [];
    const serreNoms = Array.isArray(data.serre_noms)
      ? data.serre_noms
      : Array.isArray(data.serres_noms)
        ? data.serres_noms
        : [];
    const prixConvenu =
      data.prix_convenu !== undefined ? data.prix_convenu : data.prix ?? null;
    return {
      id: data.id,
      company_id: data.company_id,
      ouvrier_id: data.ouvrier_id,
      numero_ouvrier: Number(data.numero_ouvrier || 0),
      domaine_id: data.domaine_id,
      serre_ids: serreIds,
      serre_noms: serreNoms,
      tache_id: data.tache_id ?? null,
      prix_convenu: prixConvenu,
      actif: data.actif !== false,
      source: data.source || 'manual',
      created_by_id: data.created_by_id ?? null,
      created_by_nom: data.created_by_nom ?? null,
      created_at: data.created_at || new Date().toISOString(),
      updated_at: data.updated_at || new Date().toISOString(),
    };
  }

  return data;
}

function normalizeRemoteRowForLocal(tableName: string, row: any): any {
  if (!row || typeof row !== 'object') return row;
  if (tableName === 'ouvrier_domaine_affectations') {
    const serreIds = Array.isArray(row.serre_ids)
      ? row.serre_ids
      : Array.isArray(row.serres_ids)
        ? row.serres_ids
        : [];
    const serreNoms = Array.isArray(row.serre_noms)
      ? row.serre_noms
      : Array.isArray(row.serres_noms)
        ? row.serres_noms
        : [];
    const prixVal = row.prix_convenu !== undefined ? row.prix_convenu : row.prix ?? null;
    return {
      ...row,
      serre_ids: serreIds,
      serre_noms: serreNoms,
      serres_ids: serreIds,
      serres_noms: serreNoms,
      serre_id: row.serre_id ?? (serreIds.length > 0 ? serreIds.join(',') : null),
      serre_nom: row.serre_nom ?? (serreNoms.length > 0 ? serreNoms.join('+') : null),
      prix_convenu: prixVal,
      prix: prixVal,
      createdAt: row.createdAt || row.created_at,
    };
  }
  if (tableName === 'gazoil_mouvements') {
    const rawQty = Number(row.quantite ?? row.litres ?? 0);
    const quantite = Number.isFinite(rawQty) ? Math.round(rawQty * 100) / 100 : 0;
    const rawTs = Number(row.timestamp || 0);
    const remarque = row.remarque ?? row.commentaire ?? undefined;
    return {
      ...row,
      quantite,
      engin_ou_tache: row.engin_ou_tache ? String(row.engin_ou_tache) : undefined,
      remarque: remarque ? String(remarque) : undefined,
      timestamp:
        Number.isFinite(rawTs) && rawTs > 0
          ? rawTs
          : row.created_at
            ? Date.parse(row.created_at) || Date.now()
            : Date.now(),
    };
  }
  if (tableName === 'gazoil_config' || tableName === 'gazoil_configs') {
    const rawStockInitial = Number(row.stock_initial ?? row.stockInitial ?? 0);
    const rawSeuil = Number(row.seuil_alerte ?? row.seuilAlerte ?? 20);
    return {
      ...row,
      stock_initial: Number.isFinite(rawStockInitial)
        ? Math.round(rawStockInitial * 100) / 100
        : 0,
      seuil_alerte: Number.isFinite(rawSeuil) ? Math.round(rawSeuil * 100) / 100 : 20,
      initial_set: Boolean(row.initial_set ?? row.initialSet ?? false),
      notified_below_threshold: Boolean(
        row.notified_below_threshold ?? row.notifiedBelowThreshold ?? false
      ),
    };
  }
  if (
    (tableName === 'companies' ||
      tableName === 'ouvriers' ||
      tableName === 'taches') &&
    row.created_at &&
    !row.createdAt
  ) {
    return { ...row, createdAt: row.created_at };
  }
  return row;
}

function extractUnknownColumnName(error: any): string | null {
  const msg = String(error?.message || error?.details || '');
  const pgrst = msg.match(/Could not find the '([^']+)' column/i);
  if (pgrst?.[1]) return pgrst[1];
  const pg = msg.match(/column "([^"]+)" of relation "[^"]+" does not exist/i);
  if (pg?.[1]) return pg[1];
  return null;
}

// Colonnes optionnelles ajoutées par les migrations additives (01_schema_core_and_referentiels.sql)
// Les colonnes socles (id, company_id, ouvrier_id, numero_ouvrier, date, present, heure, timestamp)
// ne sont JAMAIS supprimées silencieusement.
const OPTIONAL_MIGRATED_COLUMNS_BY_TABLE: Record<string, Set<string>> = {
  pointages: new Set([
    'serre_id',
    'serre_nom',
    'prix',
    'tarif_excep',
    'remuneration',
    'created_by_id',
    'created_by_nom',
    'created_by_role',
    'source_role',
    'updated_at',
  ]),
  affectations: new Set([
    'domaine_id',
    'serre_id',
    'serre_nom',
    'serres_ids',
    'serres_noms',
    'prix',
    'tarif_excep',
    'remuneration',
    'created_by_id',
    'created_by_nom',
    'created_by_role',
    'source_role',
    'updated_at',
  ]),
  ouvriers: new Set(['notes', 'updated_at']),
  taches: new Set(['domaine_id', 'description', 'updated_at']),
  serres: new Set(['domaine_id', 'updated_at']),
  domaines: new Set(['updated_at']),
  companies: new Set(['ville', 'updated_at']),
  tache_serres: new Set(['updated_at']),
  gazoil_config: new Set([
    'commande_active',
    'notified_below_threshold',
    'prix_unitaire',
    'updated_at',
    'updated_by_id',
    'updated_by_nom',
  ]),
  gazoil_configs: new Set([
    'commande_active',
    'notified_below_threshold',
    'prix_unitaire',
    'updated_at',
    'updated_by_id',
    'updated_by_nom',
  ]),
  gazoil_mouvements: new Set([
    'engin_ou_tache',
    'remarque',
    'commentaire',
    'created_by_id',
    'created_by_nom',
    'created_at',
    'updated_at',
  ]),
};

const detectedUnsupportedOptionalCols = new Map<string, Set<string>>();

export function resetSchemaColumnFallbackCacheForTests(): void {
  detectedUnsupportedOptionalCols.clear();
}

function getKnownUnsupportedOptionalCols(tableName: string): Set<string> {
  return detectedUnsupportedOptionalCols.get(tableName) || new Set<string>();
}

function recordUnsupportedOptionalCol(tableName: string, colName: string): void {
  let set = detectedUnsupportedOptionalCols.get(tableName);
  if (!set) {
    set = new Set<string>();
    detectedUnsupportedOptionalCols.set(tableName, set);
  }
  set.add(colName);
}

export async function upsertWithColumnFallback(
  client: any,
  tableName: string,
  payload: Record<string, any>,
  onConflict: string = 'id'
): Promise<{ error: any | null; strippedOptionalColumns?: string[] }> {
  const currentPayload = { ...payload };
  const strippedOptionalColumns: string[] = [];

  for (const col of getKnownUnsupportedOptionalCols(tableName)) {
    if (col in currentPayload) {
      delete currentPayload[col];
      strippedOptionalColumns.push(col);
    }
  }

  const allowedOptional = OPTIONAL_MIGRATED_COLUMNS_BY_TABLE[tableName];
  const remainingOptionalCount = allowedOptional
    ? Object.keys(currentPayload).filter((k) => allowedOptional.has(k)).length
    : 0;
  const maxAttempts = 1 + remainingOptionalCount;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await client.from(tableName).upsert(currentPayload, { onConflict });
    if (!res?.error) {
      return {
        error: null,
        strippedOptionalColumns: strippedOptionalColumns.length > 0 ? strippedOptionalColumns : undefined,
      };
    }

    const pgCode = String(res.error?.code || '').toUpperCase();
    const isMissingColumnError =
      pgCode === '42703' ||
      pgCode === 'PGRST204' ||
      Boolean(extractUnknownColumnName(res.error));

    if (isMissingColumnError) {
      const unknownCol = extractUnknownColumnName(res.error);
      if (
        unknownCol &&
        allowedOptional?.has(unknownCol) &&
        unknownCol in currentPayload
      ) {
        recordUnsupportedOptionalCol(tableName, unknownCol);
        delete currentPayload[unknownCol];
        strippedOptionalColumns.push(unknownCol);
        continue;
      }
    }

    return { error: res.error };
  }

  return { error: new Error(`Échec upsert ${tableName} : colonnes optionnelles non compatibles (42703)`) };
}

async function syncTacheSerreConfigOp(client: any, op: OutboxOp): Promise<void> {
  const cfg = op.data as TacheSerreConfig;
  if (!cfg || !cfg.company_id || !cfg.date || !cfg.tache_id) return;

  // Supprimer les anciennes associations de serres pour cette tâche/date afin d'éviter des restes obsolètes
  const delRes = await client
    .from('tache_serres')
    .delete()
    .eq('company_id', cfg.company_id)
    .eq('date', cfg.date)
    .eq('tache_id', cfg.tache_id);
  if (delRes?.error) throw delRes.error;

  const serreIds = Array.isArray(cfg.serre_ids) ? cfg.serre_ids : [];
  const serreNoms = Array.isArray(cfg.serre_noms) ? cfg.serre_noms : [];

  for (let i = 0; i < serreIds.length; i++) {
    const serreId = serreIds[i];
    if (!serreId) continue;
    const row = {
      id: `${cfg.company_id}__${cfg.date}__${cfg.tache_id}__${serreId}`,
      company_id: cfg.company_id,
      date: cfg.date,
      tache_id: cfg.tache_id,
      domaine_id: cfg.domaine_id || getDefaultDomaineId(),
      serre_id: serreId,
      serre_nom: serreNoms[i] || serreId,
      updated_at: new Date(cfg.updated_at || Date.now()).toISOString(),
    };
    const { error } = await upsertWithColumnFallback(client, 'tache_serres', row, 'id');
    if (error) throw error;
  }
}

export async function fetchAllFromSupabase(
  client: any,
  tableName: string,
  filters?: {
    companyId?: string;
    idEquals?: string;
    orFilter?: string;
    orderCol?: string;
    ascending?: boolean;
  }
): Promise<{ data: any[] | null; error: any | null }> {
  const pageSize = 1000;
  let from = 0;
  const allRows: any[] = [];

  while (true) {
    let query = client.from(tableName).select('*');
    if (filters?.orFilter && typeof query.or === 'function') {
      query = query.or(filters.orFilter);
    } else if (filters?.companyId) {
      query = query.eq('company_id', filters.companyId);
    }
    if (filters?.idEquals) {
      query = query.eq('id', filters.idEquals);
    }
    if (filters?.orderCol) {
      query = query.order(filters.orderCol, { ascending: filters.ascending ?? true });
    } else if (
      tableName !== 'gazoil_config' &&
      tableName !== 'gazoil_configs' &&
      typeof query.order === 'function'
    ) {
      // Ordre déterministe indispensable avec .range() pour éviter de sauter/dupliquer des lignes > 1000
      query = query.order('id', { ascending: true });
    }
    if (typeof query.range === 'function') {
      query = query.range(from, from + pageSize - 1);
    }

    const res = await query;
    if (res?.error) {
      return { data: null, error: res.error };
    }
    const pageData = Array.isArray(res?.data) ? res.data : [];
    allRows.push(...pageData);
    if (typeof query.range !== 'function' || pageData.length < pageSize) {
      break;
    }
    from += pageSize;
  }

  return { data: allRows, error: null };
}

async function fetchCompanyDomainesFromSupabase(
  client: any,
  companyId: string
): Promise<{ data: any[] | null; error: any | null }> {
  let supportsOr = false;
  try {
    supportsOr = typeof client?.from?.('domaines')?.select?.('*')?.or === 'function';
  } catch {
    supportsOr = false;
  }

  const res =
    companyId === 'cie_lahcen_pointeur' && supportsOr
      ? await fetchAllFromSupabase(client, 'domaines', {
          orFilter: `company_id.eq.${companyId},company_id.is.null`,
          orderCol: 'ordre',
          ascending: true,
        })
      : await fetchAllFromSupabase(client, 'domaines', {
          companyId,
          orderCol: 'ordre',
          ascending: true,
        });

  if (res.error || !Array.isArray(res.data)) {
    return res;
  }

  const filtered = res.data
    .filter((d) => {
      if (!d || !d.id) return false;
      if (d.company_id) return d.company_id === companyId;
      return companyId === 'cie_lahcen_pointeur';
    })
    .map((d) => ({ ...d, company_id: d.company_id || companyId }));

  return { data: filtered, error: null };
}

export async function pullReferentielsSerresFromSupabase(
  companyId: string,
  options?: SupabaseSyncOptions
): Promise<void> {
  if (!isOnline(options?.ignoreNavigatorOnline)) return;
  const client = options?.client || supabase;
  try {
    const okSession = await hasActiveSession(client, options);
    if (!okSession) return;

    const [domRes, serresRes] = await Promise.all([
      fetchCompanyDomainesFromSupabase(client, companyId),
      fetchAllFromSupabase(client, 'serres', { companyId, orderCol: 'ordre', ascending: true }),
    ]);

    const remoteDomaines = !domRes.error && Array.isArray(domRes.data) ? domRes.data : undefined;
    const remoteSerres = !serresRes.error && Array.isArray(serresRes.data) ? serresRes.data : [];

    if (remoteDomaines && remoteDomaines.length > 0 && remoteSerres.length === 0) {
      reconcileDomainesFromRemote(companyId, remoteDomaines as any);
    } else if (remoteSerres.length > 0 || (remoteDomaines && remoteDomaines.length > 0)) {
      reconcileSerresFromRemote(remoteSerres as any, remoteDomaines as any, companyId);
    }
  } catch (err) {
    console.warn('Synchronisation lecture référentiels domaines/serres différée:', err);
  }
}

const FK_TABLE_PRIORITY: Record<string, number> = {
  companies: 10,
  domaines: 20,
  serres: 30,
  ouvriers: 40,
  taches: 50,
  ouvrier_domaine_affectations: 60,
  tache_serres: 70,
  affectations: 80,
  pointages: 90,
  recolte_entries: 100,
  stock_produits: 110,
  stock_mouvements: 120,
  gazoil_config: 130,
  gazoil_configs: 130,
  gazoil_mouvements: 140,
  heures_supplementaires: 150,
  taches_supplementaires: 160,
  contractuels_contrats: 170,
  contractuels_ouvriers: 180,
  contractuels_pointages: 190,
  contractuels_activites: 200,
  paiement_tariffs: 210,
  paiement_export_snapshots: 220,
  paiement_day_overrides: 230,
};

export function getFkPriorityRank(tableName: string): number {
  const mapped = TABLE_MAP[tableName] || tableName;
  return FK_TABLE_PRIORITY[mapped] ?? 500;
}

export function sortOutboxOpsByFkOrder(ops: OutboxOp[]): OutboxOp[] {
  return [...ops].sort((a, b) => {
    const aIsDelete = a.action === 'delete' ? 1 : 0;
    const bIsDelete = b.action === 'delete' ? 1 : 0;
    // Traiter les upserts parents avant les deletes enfants
    if (aIsDelete !== bIsDelete) return aIsDelete - bIsDelete;

    const rankA = getFkPriorityRank(a.table);
    const rankB = getFkPriorityRank(b.table);
    if (rankA !== rankB) {
      // Upserts : parents -> enfants ; Deletes : enfants -> parents
      return aIsDelete === 0 ? rankA - rankB : rankB - rankA;
    }
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

function findVerifiedLocalParentWorker(
  companyId: string | undefined,
  ouvrierId: string | undefined
): any | null {
  if (!companyId || !ouvrierId) return null;
  const localOuvriers = safeReadJson<any[]>(STORAGE_KEYS.OUVRIERS, []);
  if (!Array.isArray(localOuvriers)) return null;
  const found = localOuvriers.find(
    (o) => o && o.id === ouvrierId && o.company_id === companyId
  );
  if (!found) return null;
  // Règle stricte : ne jamais créer un ouvrier provisoire dans Supabase sans identité vérifiée
  if (isProvisionalDefaultOuvrier(found)) return null;
  if (!String(found.nom || '').trim() || !(Number(found.numero) > 0)) return null;
  if (found.actif === false) return null;
  return found;
}

async function processTypedOutboxQueue(
  queueKey: string,
  options?: SupabaseSyncOptions
): Promise<CorePushResult> {
  const result: CorePushResult = { pushedCount: 0, failedCount: 0, errors: [] };
  const rawOps = getOutboxOps(queueKey);

  if (!isOnline(options?.ignoreNavigatorOnline)) {
    if (rawOps.length > 0) {
      const classified = classifySyncError(
        new Error('Hors connexion : synchronisation mise en attente.'),
        { module: 'core_push' }
      );
      result.errors.push({ table: 'network', entityId: '', error: classified.message, classified });
    }
    return result;
  }

  if (!options?.client && !isSupabaseConfigured) {
    const classified = classifySyncError(
      { code: 'SUPABASE_UNCONFIGURED', message: 'Configuration Supabase absente (URL ou clé manquante).' },
      { module: 'core_push' }
    );
    if (rawOps.length > 0) {
      for (const op of rawOps) {
        markOutboxOpsFailed(queueKey, [op.opId], classified.message);
      }
      result.failedCount = rawOps.length;
    }
    result.errors.push({ table: 'supabase', entityId: '', error: classified.message, classified });
    return result;
  }

  const client = options?.client || supabase;
  const okSession = await hasActiveSession(client, options);
  if (!okSession) {
    const classified = classifySyncError(
      { code: 'SESSION_MISSING', message: 'Session Supabase absente ou expirée.' },
      { module: 'core_push' }
    );
    if (rawOps.length > 0) {
      for (const op of rawOps) {
        markOutboxOpsFailed(queueKey, [op.opId], classified.message);
      }
      result.failedCount = rawOps.length;
    }
    result.errors.push({ table: 'auth', entityId: '', error: classified.message, classified });
    return result;
  }

  if (rawOps.length === 0) return result;

  // Ordre FK strict : parents (companies/domaines/serres/ouvriers/taches) avant enfants (affectations/pointages...)
  const ops = sortOutboxOpsByFkOrder(rawOps);

  for (const op of ops) {
    const tableName = TABLE_MAP[op.table] || op.table;
    const isGazoilConfigTable =
      tableName === 'gazoil_config' || tableName === 'gazoil_configs';
    const tableAllowed =
      !options?.allowedTables ||
      options.allowedTables.has(tableName) ||
      (isGazoilConfigTable &&
        (options.allowedTables.has('gazoil_config') ||
          options.allowedTables.has('gazoil_configs')));
    if (!tableAllowed) {
      continue;
    }
    if (!options?.force && op.nextRetryAt && op.nextRetryAt > Date.now()) {
      continue;
    }
    if (isBlockedSerre23Payload(tableName, op.data)) {
      dequeueOutboxOpsById(queueKey, [op.opId]);
      continue;
    }

    try {
      if (tableName === 'tache_serres' && op.action === 'upsert') {
        await syncTacheSerreConfigOp(client, op);
        dequeueOutboxOpsById(queueKey, [op.opId]);
        result.pushedCount += 1;
        continue;
      }

      if (op.action === 'delete' && op.entityId) {
        if (isGazoilConfigTable) {
          const targetCompanyId = op.companyId || op.data?.company_id || op.entityId;
          let { error } = await client
            .from(tableName)
            .delete()
            .eq('company_id', targetCompanyId);
          if (error && isMissingTableError(error)) {
            const altTable = tableName === 'gazoil_config' ? 'gazoil_configs' : 'gazoil_config';
            const altRes = await client
              .from(altTable)
              .delete()
              .eq('company_id', targetCompanyId);
            error = altRes.error;
          }
          if (error) throw error;
        } else {
          let delQuery = client.from(tableName).delete().eq('id', op.entityId);
          if (op.companyId && tableName !== 'companies' && typeof delQuery.eq === 'function') {
            delQuery = delQuery.eq('company_id', op.companyId);
          }
          const { error } = await delQuery;
          if (error) throw error;
          if (tableName === 'gazoil_mouvements') {
            const targetCid = op.companyId || op.data?.company_id;
            if (targetCid) unmarkGazoilMouvementSynced(targetCid, [op.entityId]);
          }
        }
        dequeueOutboxOpsById(queueKey, [op.opId]);
        result.pushedCount += 1;
      } else if (op.data) {
        const normalized = normalizePayloadForSupabase(tableName, op.data);
        if (tableName !== 'companies' && !normalized?.company_id && !op.companyId) {
          throw new Error(`company_id manquant pour ${tableName}/${op.entityId}`);
        }
        if (tableName !== 'companies' && !normalized?.company_id && op.companyId) {
          normalized.company_id = op.companyId;
        }
        const conflictCol = isGazoilConfigTable ? 'company_id' : 'id';
        let { error } = await upsertWithColumnFallback(client, tableName, normalized, conflictCol);

        // Fallback automatique gazoil_config <-> gazoil_configs si une table n'existe pas dans le schéma distant
        if (error && isGazoilConfigTable && isMissingTableError(error)) {
          const altTable = tableName === 'gazoil_config' ? 'gazoil_configs' : 'gazoil_config';
          const altRes = await upsertWithColumnFallback(client, altTable, normalized, 'company_id');
          error = altRes.error;
        }

        // Si violation FK (23503) sur created_by_id pour gazoil_mouvements (profiles), retenter sans created_by_id
        if (
          error &&
          tableName === 'gazoil_mouvements' &&
          'created_by_id' in normalized &&
          (String(error?.code || '') === '23503' || String(error?.message || '').includes('23503'))
        ) {
          const { created_by_id: _omit, ...withoutCreatorId } = normalized;
          const retryRes = await upsertWithColumnFallback(
            client,
            tableName,
            withoutCreatorId,
            conflictCol
          );
          error = retryRes.error;
        }

        // Si violation FK (23503) sur ouvrier_id pour pointages/affectations :
        // Ne synchroniser l'ouvrier parent QUE s'il est vérifié, non provisoire, et autorisé par le rôle.
        if (
          error &&
          (String(error?.code || '') === '23503' || String(error?.message || '').includes('23503')) &&
          (tableName === 'pointages' || tableName === 'affectations') &&
          (!options?.allowedTables || options.allowedTables.has('ouvriers')) &&
          !String(error?.details || error?.message || '').toLowerCase().includes('tache_id')
        ) {
          const verifiedWorker = findVerifiedLocalParentWorker(
            normalized.company_id || op.companyId,
            normalized.ouvrier_id
          );
          if (verifiedWorker) {
            const workerPayload = normalizePayloadForSupabase('ouvriers', verifiedWorker);
            const workerUpsert = await upsertWithColumnFallback(client, 'ouvriers', workerPayload, 'id');
            if (!workerUpsert.error) {
              const retryRes = await upsertWithColumnFallback(client, tableName, normalized, conflictCol);
              error = retryRes.error;
            }
          }
        }

        if (error) throw error;
        if (tableName === 'gazoil_mouvements') {
          const targetCid = normalized.company_id || op.companyId;
          const mvtId = normalized.id || op.entityId;
          if (targetCid && mvtId) markGazoilMouvementsSynced(targetCid, [mvtId]);
        }
        // Défilement atomique immédiat dès confirmation serveur pour ne jamais perdre la progression
        dequeueOutboxOpsById(queueKey, [op.opId]);
        result.pushedCount += 1;
      }
    } catch (error: any) {
      const classified = classifySyncError(error, {
        module: `core:${tableName}`,
        table: tableName,
        entityId: op.entityId,
        retryCount: (op.retryCount || 0) + 1,
      });
      const msg = classified.message;
      console.warn(`Sync différée échouée (${tableName}/${op.entityId}) [${classified.code}]:`, msg);
      result.failedCount += 1;
      result.errors.push({
        table: tableName,
        entityId: op.entityId,
        error: msg,
        classified,
      });
      // Règle stricte : ne jamais supprimer une opération en échec de la file Outbox
      markOutboxOpsFailed(queueKey, [op.opId], msg);
    }
  }

  return result;
}

export async function syncPointageQueueToSupabase(
  options?: SupabaseSyncOptions
): Promise<CorePushResult> {
  migrateLegacySyncQueue();
  // Garantir l'ordre FK strict : référentiels (ouvriers, tâches, domaines...) avant pointages/affectations
  const pendingRefs = getOutboxOps(OUTBOX_KEYS.REFERENTIELS);
  let refRes: CorePushResult = { pushedCount: 0, failedCount: 0, errors: [] };
  if (pendingRefs.length > 0) {
    refRes = await processTypedOutboxQueue(OUTBOX_KEYS.REFERENTIELS, options);
  }
  const ptgRes = await processTypedOutboxQueue(OUTBOX_KEYS.POINTAGE, options);
  return {
    pushedCount: refRes.pushedCount + ptgRes.pushedCount,
    failedCount: refRes.failedCount + ptgRes.failedCount,
    errors: [...refRes.errors, ...ptgRes.errors],
  };
}

export async function syncReferentielsQueueToSupabase(
  options?: SupabaseSyncOptions
): Promise<CorePushResult> {
  migrateLegacySyncQueue();
  return processTypedOutboxQueue(OUTBOX_KEYS.REFERENTIELS, options);
}

export async function syncGazoilQueueToSupabase(
  options?: SupabaseSyncOptions
): Promise<CorePushResult> {
  migrateLegacySyncQueue();
  return processTypedOutboxQueue(OUTBOX_KEYS.GAZOIL, options);
}

export async function syncQueueToSupabase(options?: SupabaseSyncOptions): Promise<CorePushResult> {
  migrateLegacySyncQueue();
  // Exécution séquentielle STRICTE selon l'ordre des dépendances FK :
  // 1) Référentiels (companies -> domaines -> serres -> ouvriers -> taches)
  // 2) Pointage (ouvrier_domaine_affectations -> tache_serres -> affectations -> pointages)
  // 3) Gazoil (gazoil_config -> gazoil_mouvements)
  const refRes = await processTypedOutboxQueue(OUTBOX_KEYS.REFERENTIELS, options);
  const ptgRes = await processTypedOutboxQueue(OUTBOX_KEYS.POINTAGE, options);
  const gzRes = await processTypedOutboxQueue(OUTBOX_KEYS.GAZOIL, options);

  return {
    pushedCount: refRes.pushedCount + ptgRes.pushedCount + gzRes.pushedCount,
    failedCount: refRes.failedCount + ptgRes.failedCount + gzRes.failedCount,
    errors: [...refRes.errors, ...ptgRes.errors, ...gzRes.errors],
  };
}

/**
 * Filet de sécurité Admin : détecte les données locales réelles non provisoires qui ne sont ni dans Supabase,
 * ni déjà dans l'OUTBOX, ni supprimées via tombstone, et les met en file OUTBOX sans régénérer les UUIDs.
 */
export async function enqueueUnsyncedLocalEntitiesForAdmin(
  companyId: string,
  clientArg?: any,
  options?: SupabaseSyncOptions
): Promise<{ queuedCount: number; errors: Array<{ table: string; error: string }> }> {
  const result: { queuedCount: number; errors: Array<{ table: string; error: string }> } = {
    queuedCount: 0,
    errors: [],
  };
  if (!companyId || !isOnline(options?.ignoreNavigatorOnline)) return result;

  const client = clientArg || options?.client || supabase;
  const okSession = await hasActiveSession(client, options);
  if (!okSession) return result;

  const alreadyQueuedKeySet = new Set<string>();
  for (const qKey of [
    OUTBOX_KEYS.REFERENTIELS,
    OUTBOX_KEYS.POINTAGE,
    OUTBOX_KEYS.RECOLTE,
    OUTBOX_KEYS.GAZOIL,
  ]) {
    for (const op of getOutboxOps(qKey)) {
      if (op.entityId) {
        alreadyQueuedKeySet.add(`${TABLE_MAP[op.table] || op.table}::${op.entityId}`);
      }
    }
  }

  const enqueueIfMissingRemotely = async (
    tableName: string,
    queueKey: string,
    localRows: any[],
    getEntityId: (r: any) => string,
    remoteFilter?: Parameters<typeof fetchAllFromSupabase>[2]
  ) => {
    if (!Array.isArray(localRows) || localRows.length === 0) return;
    if (options?.allowedTables && !options.allowedTables.has(tableName)) return;

    const remoteRes = await fetchAllFromSupabase(client, tableName, remoteFilter || { companyId });
    if (remoteRes.error || !Array.isArray(remoteRes.data)) {
      if (remoteRes.error) {
        result.errors.push({ table: tableName, error: remoteRes.error.message || String(remoteRes.error) });
      }
      return;
    }

    const remoteIds = new Set(remoteRes.data.map((r: any) => String(r?.id || r?.company_id || '')));
    for (const row of localRows) {
      const id = getEntityId(row);
      if (!id) continue;
      if (isBlockedSerre23Payload(tableName, row)) continue;
      if (remoteIds.has(id)) continue;
      if (alreadyQueuedKeySet.has(`${tableName}::${id}`)) continue;
      if (isDeletedTombstone(tableName, id)) continue;

      enqueueOutboxOp(queueKey, {
        table: tableName,
        entityId: id,
        action: 'upsert',
        data: { ...row, company_id: row.company_id || companyId },
        companyId,
      });
      alreadyQueuedKeySet.add(`${tableName}::${id}`);
      result.queuedCount += 1;
    }
  };

  const localCompanies = safeReadJson<any[]>(STORAGE_KEYS.COMPANIES, []).filter((c) => c?.id === companyId);
  const localDomaines = safeReadJson<any[]>(STORAGE_KEYS.DOMAINES, []).filter(
    (d) => d?.id && (!d.company_id || d.company_id === companyId)
  );
  const localSerres = safeReadJson<any[]>(STORAGE_KEYS.SERRES, []).filter(
    (s) => s?.id && s.company_id === companyId
  );
  const localOuvriers = safeReadJson<any[]>(STORAGE_KEYS.OUVRIERS, []).filter(
    (o) => o?.id && o.company_id === companyId && !isProvisionalDefaultOuvrier(o)
  );
  const localTaches = safeReadJson<any[]>(STORAGE_KEYS.TACHES, []).filter(
    (t) => t?.id && t.company_id === companyId && !isProvisionalDefaultTache(t)
  );
  const localOda = safeReadJson<any[]>(STORAGE_KEYS.OUVRIER_DOMAINES_AFFECTATIONS, []).filter(
    (a) => a?.id && a.company_id === companyId
  );
  const localTacheSerres = safeReadJson<any[]>(STORAGE_KEYS.TACHE_SERRES, []).filter(
    (ts) => ts?.tache_id && ts?.date && (!ts.company_id || ts.company_id === companyId)
  );
  const localAffectations = safeReadJson<any[]>(STORAGE_KEYS.AFFECTATIONS, []).filter(
    (a) => a?.id && a.company_id === companyId
  );
  const localPointages = safeReadJson<any[]>(STORAGE_KEYS.POINTAGES, []).filter(
    (p) => p?.id && p.company_id === companyId
  );
  const localRecoltes = safeReadJson<any[]>(STORAGE_KEYS.RECOLTE, []).filter(
    (r) => r?.id && r.company_id === companyId
  );
  const gzConfigMap = safeReadJson<Record<string, any>>(STORAGE_KEYS.GAZOIL_CONFIG, {});
  const gzCfg = gzConfigMap?.[companyId];
  const syncedGzMvtIds = getSyncedGazoilMouvementIds(companyId);
  const localGzMvts = safeReadJson<any[]>(STORAGE_KEYS.GAZOIL_MOUVEMENTS, []).filter(
    (m) => m?.id && m.company_id === companyId && !syncedGzMvtIds.has(String(m.id))
  );

  await Promise.all([
    (async () => {
      if (localCompanies.length > 0 && (!options?.allowedTables || options.allowedTables.has('companies'))) {
        const compRes = await fetchAllFromSupabase(client, 'companies', { idEquals: companyId });
        if (!compRes.error && Array.isArray(compRes.data) && !compRes.data.some((c: any) => c.id === companyId)) {
          if (!alreadyQueuedKeySet.has(`companies::${companyId}`) && !isDeletedTombstone('companies', companyId)) {
            enqueueOutboxOp(OUTBOX_KEYS.REFERENTIELS, {
              table: 'companies',
              entityId: companyId,
              action: 'upsert',
              data: localCompanies[0],
              companyId,
            });
            alreadyQueuedKeySet.add(`companies::${companyId}`);
            result.queuedCount += 1;
          }
        }
      }
    })(),
    enqueueIfMissingRemotely('domaines', OUTBOX_KEYS.REFERENTIELS, localDomaines, (d) => String(d.id)),
    enqueueIfMissingRemotely('serres', OUTBOX_KEYS.REFERENTIELS, localSerres, (s) => String(s.id)),
    enqueueIfMissingRemotely('ouvriers', OUTBOX_KEYS.REFERENTIELS, localOuvriers, (o) => String(o.id)),
    enqueueIfMissingRemotely('taches', OUTBOX_KEYS.REFERENTIELS, localTaches, (t) => String(t.id)),
    enqueueIfMissingRemotely('ouvrier_domaine_affectations', OUTBOX_KEYS.POINTAGE, localOda, (a) => String(a.id)),
    (async () => {
      if (localTacheSerres.length > 0 && (!options?.allowedTables || options.allowedTables.has('tache_serres'))) {
        const remoteTsRes = await fetchAllFromSupabase(client, 'tache_serres', { companyId });
        if (remoteTsRes.error) {
          result.errors.push({ table: 'tache_serres', error: remoteTsRes.error.message || String(remoteTsRes.error) });
        } else if (Array.isArray(remoteTsRes.data)) {
          const remoteTsGroups = new Set(
            remoteTsRes.data.map((r: any) => `${r.company_id || companyId}__${r.date || ''}__${r.tache_id || ''}`)
          );
          for (const cfg of localTacheSerres) {
            const key = `${cfg.company_id || companyId}__${cfg.date}__${cfg.tache_id}`;
            if (remoteTsGroups.has(key)) continue;
            if (alreadyQueuedKeySet.has(`tache_serres::${key}`)) continue;
            if (isDeletedTombstone('tache_serres', key)) continue;
            enqueueOutboxOp(OUTBOX_KEYS.POINTAGE, {
              table: 'tache_serres',
              entityId: key,
              action: 'upsert',
              data: { ...cfg, company_id: cfg.company_id || companyId },
              companyId,
            });
            alreadyQueuedKeySet.add(`tache_serres::${key}`);
            result.queuedCount += 1;
          }
        }
      }
    })(),
    enqueueIfMissingRemotely('affectations', OUTBOX_KEYS.POINTAGE, localAffectations, (a) => String(a.id)),
    enqueueIfMissingRemotely('pointages', OUTBOX_KEYS.POINTAGE, localPointages, (p) => String(p.id)),
    enqueueIfMissingRemotely('recolte_entries', OUTBOX_KEYS.RECOLTE, localRecoltes, (r) => String(r.id)),
    (async () => {
      if (
        gzCfg &&
        (gzCfg.initialSet || Number(gzCfg.stockInitial || 0) > 0 || gzCfg.commandeActive)
      ) {
        if (
          !options?.allowedTables ||
          options.allowedTables.has('gazoil_config') ||
          options.allowedTables.has('gazoil_configs')
        ) {
          const hasPendingGzConfig =
            alreadyQueuedKeySet.has(`gazoil_config::${companyId}`) ||
            alreadyQueuedKeySet.has(`gazoil_config::gz_cfg_${companyId}`) ||
            alreadyQueuedKeySet.has(`gazoil_configs::${companyId}`) ||
            alreadyQueuedKeySet.has(`gazoil_configs::gz_cfg_${companyId}`);

          let remoteGz = await fetchAllFromSupabase(client, 'gazoil_config', { companyId });
          let targetTable: 'gazoil_config' | 'gazoil_configs' = 'gazoil_config';
          if (remoteGz.error && isMissingTableError(remoteGz.error)) {
            remoteGz = await fetchAllFromSupabase(client, 'gazoil_configs', { companyId });
            targetTable = 'gazoil_configs';
          } else if (!remoteGz.error && Array.isArray(remoteGz.data) && remoteGz.data.length === 0) {
            const altGz = await fetchAllFromSupabase(client, 'gazoil_configs', { companyId });
            if (!altGz.error && Array.isArray(altGz.data) && altGz.data.length > 0) {
              remoteGz = altGz;
              targetTable = 'gazoil_configs';
            }
          }

          if (remoteGz.error) {
            result.errors.push({
              table: targetTable,
              error: remoteGz.error.message || String(remoteGz.error),
            });
          } else if (Array.isArray(remoteGz.data) && remoteGz.data.length === 0 && !hasPendingGzConfig) {
            enqueueOutboxOp(OUTBOX_KEYS.GAZOIL, {
              table: targetTable,
              entityId: `gz_cfg_${companyId}`,
              action: 'upsert',
              data: { ...gzCfg, company_id: companyId },
              companyId,
            });
            alreadyQueuedKeySet.add(`${targetTable}::gz_cfg_${companyId}`);
            alreadyQueuedKeySet.add(`${targetTable}::${companyId}`);
            result.queuedCount += 1;
          }
        }
      }
    })(),
    enqueueIfMissingRemotely('gazoil_mouvements', OUTBOX_KEYS.GAZOIL, localGzMvts, (m) => String(m.id)),
  ]);

  return result;
}

function groupRemoteTacheSerreRows(companyId: string, rows: any[]): TacheSerreConfig[] {
  const grouped = new Map<string, TacheSerreConfig>();
  for (const r of rows) {
    if (!r || !r.date || !r.tache_id) continue;
    const key = `${r.company_id || companyId}__${r.date}__${r.tache_id}`;
    const existing = grouped.get(key);
    const updatedMs = r.updated_at ? Date.parse(r.updated_at) || Date.now() : Date.now();
    if (!existing) {
      grouped.set(key, {
        id: `ts_${r.company_id || companyId}_${r.date}_${r.tache_id}`,
        company_id: r.company_id || companyId,
        date: r.date,
        tache_id: r.tache_id,
        domaine_id: r.domaine_id || getDefaultDomaineId(),
        serre_ids: r.serre_id ? [r.serre_id] : [],
        serre_noms: r.serre_nom ? [r.serre_nom] : [],
        updated_at: updatedMs,
      });
    } else {
      if (r.serre_id && !existing.serre_ids.includes(r.serre_id)) {
        existing.serre_ids.push(r.serre_id);
        existing.serre_noms.push(r.serre_nom || r.serre_id);
      }
      if (updatedMs > existing.updated_at) {
        existing.updated_at = updatedMs;
      }
    }
  }
  return Array.from(grouped.values());
}

/**
 * Hydrate et réconcilie de manière non destructive l'ensemble des tables Supabase de l'entreprise.
 * Une erreur ou réponse vide ne détruit jamais les données locales existantes.
 */
export async function pullAllCoreModulesFromSupabase(
  companyId: string,
  options?: SupabaseSyncOptions
): Promise<CorePullResult> {
  const report: CorePullResult = { pulledCounts: {}, errors: [] };
  if (!isOnline(options?.ignoreNavigatorOnline)) return report;

  const client = options?.client || supabase;
  const okSession = await hasActiveSession(client, options);
  if (!okSession) return report;

  const isAllowed = (table: string) =>
    !options?.allowedTables || options.allowedTables.has(table);

  const pushPullError = (table: string, err: any) => {
    const classified = classifySyncError(err, { module: `core_pull:${table}`, table });
    report.errors.push({ table, error: classified.message, classified });
  };

  // 1. Companies
  if (isAllowed('companies')) {
    const res = await fetchAllFromSupabase(client, 'companies', { idEquals: companyId });
    if (res.error) {
      pushPullError('companies', res.error);
    } else if (res.data && res.data.length > 0) {
      const normalized = res.data.map((r) => normalizeRemoteRowForLocal('companies', r));
      reconcileCompaniesFromRemote(normalized);
      report.pulledCounts.companies = normalized.length;
    }
  }

  // 2. Domaines & Serres
  if (isAllowed('domaines') || isAllowed('serres')) {
    const [domRes, serresRes] = await Promise.all([
      isAllowed('domaines')
        ? fetchCompanyDomainesFromSupabase(client, companyId)
        : Promise.resolve({ data: null, error: null }),
      isAllowed('serres')
        ? fetchAllFromSupabase(client, 'serres', { companyId, orderCol: 'ordre', ascending: true })
        : Promise.resolve({ data: null, error: null }),
    ]);

    if (domRes.error) {
      pushPullError('domaines', domRes.error);
    }
    if (serresRes.error) {
      pushPullError('serres', serresRes.error);
    }
    const remoteDoms = !domRes.error && Array.isArray(domRes.data) ? domRes.data : undefined;
    const remoteSerres = !serresRes.error && Array.isArray(serresRes.data) ? serresRes.data : [];
    if (remoteDoms && remoteDoms.length > 0 && remoteSerres.length === 0) {
      reconcileDomainesFromRemote(companyId, remoteDoms as any);
      report.pulledCounts.domaines = remoteDoms.length;
    } else if (remoteSerres.length > 0 || (remoteDoms && remoteDoms.length > 0)) {
      reconcileSerresFromRemote(remoteSerres as any, remoteDoms as any, companyId);
      if (remoteDoms && remoteDoms.length > 0) report.pulledCounts.domaines = remoteDoms.length;
      if (remoteSerres.length > 0) report.pulledCounts.serres = remoteSerres.length;
    }
  }

  // 3. Ouvriers
  if (isAllowed('ouvriers')) {
    const res = await fetchAllFromSupabase(client, 'ouvriers', { companyId, orderCol: 'numero', ascending: true });
    if (res.error) {
      pushPullError('ouvriers', res.error);
    } else if (res.data && res.data.length > 0) {
      const normalized = res.data.map((r) => normalizeRemoteRowForLocal('ouvriers', r));
      reconcileOuvriersFromRemote(companyId, normalized);
      report.pulledCounts.ouvriers = normalized.length;
    }
  }

  // 4. Tâches
  if (isAllowed('taches')) {
    const res = await fetchAllFromSupabase(client, 'taches', { companyId });
    if (res.error) {
      pushPullError('taches', res.error);
    } else if (res.data && res.data.length > 0) {
      const normalized = res.data.map((r) => normalizeRemoteRowForLocal('taches', r));
      reconcileTachesFromRemote(companyId, normalized);
      report.pulledCounts.taches = normalized.length;
    }
  }

  // 5. Pointages
  if (isAllowed('pointages')) {
    const res = await fetchAllFromSupabase(client, 'pointages', { companyId, orderCol: 'id', ascending: true });
    if (res.error) {
      pushPullError('pointages', res.error);
    } else if (res.data && res.data.length > 0) {
      reconcilePointagesFromRemote(companyId, res.data);
      report.pulledCounts.pointages = res.data.length;
    }
  }

  // 6. Affectations
  if (isAllowed('affectations')) {
    const res = await fetchAllFromSupabase(client, 'affectations', { companyId, orderCol: 'id', ascending: true });
    if (res.error) {
      pushPullError('affectations', res.error);
    } else if (res.data && res.data.length > 0) {
      reconcileAffectationsFromRemote(companyId, res.data);
      report.pulledCounts.affectations = res.data.length;
    }
  }

  // 7. Tâche Serres
  if (isAllowed('tache_serres')) {
    const res = await fetchAllFromSupabase(client, 'tache_serres', { companyId });
    if (res.error) {
      pushPullError('tache_serres', res.error);
    } else if (res.data && res.data.length > 0) {
      const grouped = groupRemoteTacheSerreRows(companyId, res.data);
      reconcileTacheSerresFromRemote(companyId, grouped);
      report.pulledCounts.tache_serres = grouped.length;
    }
  }

  // 8. Récolte Entries
  if (isAllowed('recolte_entries')) {
    const res = await fetchAllFromSupabase(client, 'recolte_entries', { companyId });
    if (res.error) {
      pushPullError('recolte_entries', res.error);
    } else if (res.data && res.data.length > 0) {
      reconcileRecoltesFromRemote(companyId, res.data);
      report.pulledCounts.recolte_entries = res.data.length;
    }
  }

  // 9. Heures supplémentaires & Tâches supplémentaires (direct Supabase fallback + merge)
  if (isAllowed('heures_supplementaires')) {
    const res = await fetchAllFromSupabase(client, 'heures_supplementaires', { companyId });
    if (res.error) {
      pushPullError('heures_supplementaires', res.error);
    } else if (res.data && res.data.length > 0) {
      mergeHeuresSupplementairesServerData(res.data);
      report.pulledCounts.heures_supplementaires = res.data.length;
    }
  }

  if (isAllowed('taches_supplementaires')) {
    const res = await fetchAllFromSupabase(client, 'taches_supplementaires', { companyId });
    if (res.error) {
      pushPullError('taches_supplementaires', res.error);
    } else if (res.data && res.data.length > 0) {
      mergeTachesSupplementairesServerData(res.data);
      report.pulledCounts.taches_supplementaires = res.data.length;
    }
  }

  // 10. Gazoil Config & Mouvements (avec fallback gazoil_config <-> gazoil_configs)
  if (isAllowed('gazoil_config') || isAllowed('gazoil_configs')) {
    let res = await fetchAllFromSupabase(client, 'gazoil_config', { companyId });
    if (res.error && isMissingTableError(res.error)) {
      res = await fetchAllFromSupabase(client, 'gazoil_configs', { companyId });
    } else if (!res.error && (!res.data || res.data.length === 0)) {
      const altRes = await fetchAllFromSupabase(client, 'gazoil_configs', { companyId });
      if (!altRes.error && Array.isArray(altRes.data) && altRes.data.length > 0) {
        res = altRes;
      }
    }
    if (res.error) {
      pushPullError('gazoil_config', res.error);
    } else if (res.data && res.data.length > 0) {
      const normalizedCfg = normalizeRemoteRowForLocal('gazoil_config', res.data[0]);
      reconcileGazoilConfigFromRemote(companyId, normalizedCfg);
      report.pulledCounts.gazoil_config = res.data.length;
    }
  }

  if (isAllowed('gazoil_mouvements')) {
    const res = await fetchAllFromSupabase(client, 'gazoil_mouvements', { companyId });
    if (res.error) {
      pushPullError('gazoil_mouvements', res.error);
    } else if (Array.isArray(res.data)) {
      const normalizedMvts = res.data.map((r) =>
        normalizeRemoteRowForLocal('gazoil_mouvements', r)
      );
      reconcileGazoilMouvementsFromRemote(companyId, normalizedMvts, {
        isAuthoritativeSnapshot: true,
      });
      report.pulledCounts.gazoil_mouvements = normalizedMvts.length;
    }
  }

  // 11. Affectations multi-domaines des ouvriers (Caporal Contractuel)
  if (isAllowed('ouvrier_domaine_affectations')) {
    const res = await fetchAllFromSupabase(client, 'ouvrier_domaine_affectations', { companyId });
    if (res.error) {
      pushPullError('ouvrier_domaine_affectations', res.error);
    } else if (res.data && res.data.length > 0) {
      const normalized = res.data.map((r) =>
        normalizeRemoteRowForLocal('ouvrier_domaine_affectations', r)
      );
      reconcileOuvrierDomaineAffectationsFromRemote(companyId, normalized);
      report.pulledCounts.ouvrier_domaine_affectations = normalized.length;
    }
  }

  return report;
}

export function subscribeContractuelsRealtime(companyId: string, onChange: () => void) {
  if (!isSupabaseConfigured || !companyId) {
    return () => {};
  }
  try {
    const tables = [
      'contractuels_ouvriers',
      'contractuels_pointages',
      'contractuels_activites',
      'contractuels_contrats',
      'domaines',
      'serres',
      'taches',
    ];
    let channel = supabase.channel(`public:contractuels:${companyId}`);
    for (const table of tables) {
      channel = channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table, filter: `company_id=eq.${companyId}` },
        () => {
          onChange();
        }
      );
    }
    channel.subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  } catch {
    return () => {};
  }
}

export function subscribeCoreRealtime(companyId: string, onChange: () => void) {
  if (!isSupabaseConfigured || !companyId) {
    return () => {};
  }
  try {
    const tables = [
      'pointages',
      'affectations',
      'tache_serres',
      'ouvriers',
      'taches',
      'domaines',
      'serres',
      'gazoil_config',
      'gazoil_configs',
      'gazoil_mouvements',
    ];
    let channel = supabase.channel(`public:core:${companyId}`);
    for (const table of tables) {
      channel = channel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table, filter: `company_id=eq.${companyId}` },
        () => {
          onChange();
        }
      );
    }
    channel.subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  } catch {
    return () => {};
  }
}

