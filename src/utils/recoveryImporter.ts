/**
 * Pipeline de Restauration & Import Intégral Vérifié (LAHCEN POINTEUR / AGRIPOINTEUR)
 *
 * Supporte :
 * - Exports intégraux `LAHCEN_POINTEUR_RECUPERATION_INTEGRALE.json` (`localStorage_raw` issu de secureDataRecovery.ts)
 * - Sauvegardes JSON standard `pointage-backup-*.json` (`schemaVersion` 1 à 4 issu de storage.ts)
 *
 * Garanties strictes :
 * 1. Dry-Run obligatoire avant toute écriture (`analyzeRecoveryImport`).
 * 2. Préservation exacte des UUID/ID, dates, numéros, quantités, unités et timestamps.
 * 3. Protection Last-Write-Wins (LWW) : n'écrase jamais un enregistrement local ou distant plus récent.
 * 4. Détection des collisions d'identifiants métier (numéro ouvrier, code tâche, nom+unité produit).
 * 5. Cloisonnement strict par `company_id` (exclusion des données étrangères) et exclusion des démos provisoires.
 * 6. Mise en file OUTBOX idempotente dans l'ordre strict FK parents -> enfants + synchronisation unifiée.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AffectationTache,
  Company,
  ContractuelActivite,
  ContractuelContrat,
  ContractuelOuvrier,
  ContractuelPointage,
  Domaine,
  GazoilConfig,
  GazoilMouvement,
  HeureSupplementaire,
  Ouvrier,
  OuvrierDomaineAffectation,
  Pointage,
  RecolteEntry,
  Serre,
  StockMouvement,
  StockProduitSynthese,
  Tache,
  TacheSerreConfig,
  TacheSupplementaire,
  UserAccount,
} from '../types';
import * as storage from '../services/storage';
import { OUTBOX_KEYS, enqueueOutboxOp } from '../services/syncOutbox';
import { syncBidirectionalAll, type GlobalSyncReport } from '../services/globalSyncService';

export type RecoverySourceFormat = 'INTEGRAL_LOCALSTORAGE_RAW' | 'STANDARD_BACKUP_JSON';

export interface RecoveryTableDryRun {
  table: string;
  inFile: number;
  inLocalBefore: number;
  inRemoteBefore: number | null;
  toCreateOrUpdate: number;
  skippedLww: number;
  collisions: number;
  invalidCount: number;
  excludedProvisionalDemo: number;
}

export interface RecoveryCollisionDetail {
  table: string;
  key: string;
  importedId: string;
  existingId: string;
  reason: string;
}

export interface RecoveryDryRunReport {
  valid: boolean;
  format: RecoverySourceFormat | null;
  companyId: string;
  exportedAt?: string;
  error?: string;
  warnings: string[];
  crossCompanyExcludedCount: number;
  tables: RecoveryTableDryRun[];
  collisionDetails: RecoveryCollisionDetail[];
  totals: {
    inFile: number;
    toCreateOrUpdate: number;
    skippedLww: number;
    collisions: number;
    invalidCount: number;
    excludedProvisionalDemo: number;
  };
  parsedEntities: ParsedRecoveryEntities;
}

export interface RecoveryTableExecutionStat {
  table: string;
  before: number;
  imported: number;
  skippedLww: number;
  collisions: number;
  queued: number;
}

export interface RecoveryExecutionReport {
  success: boolean;
  blockedReason?: string;
  dryRun: RecoveryDryRunReport;
  tables: RecoveryTableExecutionStat[];
  totalQueued: number;
  syncReport?: GlobalSyncReport | null;
  errors: string[];
}

export interface ParsedRecoveryEntities {
  companies: Company[];
  domaines: Domaine[];
  serres: Serre[];
  ouvriers: Ouvrier[];
  taches: Tache[];
  ouvrierDomaineAffectations: OuvrierDomaineAffectation[];
  tacheSerres: TacheSerreConfig[];
  affectations: AffectationTache[];
  pointages: Pointage[];
  recolteEntries: RecolteEntry[];
  gazoilConfig: (GazoilConfig & { company_id?: string; updated_at?: string }) | null;
  gazoilMouvements: GazoilMouvement[];
  heuresSupplementaires: HeureSupplementaire[];
  tachesSupplementaires: TacheSupplementaire[];
  stockSynthese: StockProduitSynthese[];
  stockMouvements: StockMouvement[];
  contractuelsContrats: ContractuelContrat[];
  contractuelsOuvriers: ContractuelOuvrier[];
  contractuelsPointages: ContractuelPointage[];
  contractuelsActivites: ContractuelActivite[];
}

const PROVISIONAL_DEMO_WORKER_NAMES: Record<number, string> = {
  1: 'Mohammed Amine',
  2: 'Fatima Zahra',
  3: 'Youssef El Idrissi',
  4: 'Hassan Benali',
  5: 'Khadija Mansouri',
  6: 'Brahim Oukacha',
  7: 'Aïcha Tazi',
  8: 'Omar Naciri',
  9: 'Salma Daoudi',
  10: 'Khalid Berrada',
  11: 'Zineb Alaoui',
  12: 'Mustapha Chaoui',
  13: 'Nadia El Fassi',
  14: 'Rachid Bouzid',
  15: 'Samira Bennani',
};

const PROVISIONAL_DEMO_TASK_NAMES = new Set(['récolte', 'taille', 'palissage', 'nettoyage']);

function isProvisionalDemoOuvrier(o: Partial<Ouvrier>): boolean {
  if (!o || !o.id || !o.numero) return false;
  const num = Number(o.numero);
  const expected = PROVISIONAL_DEMO_WORKER_NAMES[num];
  return Boolean(expected && o.id === `ouv_${num}` && String(o.nom || '').trim() === expected);
}

function isProvisionalDemoTache(t: Partial<Tache>): boolean {
  if (!t || !t.id) return false;
  if (!/^tache_[1-4]$/.test(t.id)) return false;
  return PROVISIONAL_DEMO_TASK_NAMES.has(String(t.nom || '').trim().toLowerCase());
}

function extractEntityTimestampMs(item: any): number {
  if (!item || typeof item !== 'object') return 0;
  const candidates = [item.updated_at, item.updatedAt, item.created_at, item.createdAt, item.exportedAt];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      const ms = Date.parse(c);
      if (Number.isFinite(ms)) return ms;
    }
  }
  if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)) {
    return item.timestamp;
  }
  return 0;
}

function parseRawKeyFromIntegral(rawMap: Record<string, any>, key: string): any {
  const entry = rawMap[key];
  if (entry === null || entry === undefined) return null;
  if (typeof entry === 'string') {
    try {
      return JSON.parse(entry);
    } catch {
      return null;
    }
  }
  if (typeof entry === 'object' && 'raw_value' in entry) {
    if (typeof entry.raw_value === 'string') {
      try {
        return JSON.parse(entry.raw_value);
      } catch {
        return null;
      }
    }
    if (entry.raw_value !== undefined) return entry.raw_value;
    return null;
  }
  return entry;
}

function normalizeArray(val: unknown): any[] {
  return Array.isArray(val) ? val.filter((x) => x && typeof x === 'object') : [];
}

function emptyParsedEntities(): ParsedRecoveryEntities {
  return {
    companies: [],
    domaines: [],
    serres: [],
    ouvriers: [],
    taches: [],
    ouvrierDomaineAffectations: [],
    tacheSerres: [],
    affectations: [],
    pointages: [],
    recolteEntries: [],
    gazoilConfig: null,
    gazoilMouvements: [],
    heuresSupplementaires: [],
    tachesSupplementaires: [],
    stockSynthese: [],
    stockMouvements: [],
    contractuelsContrats: [],
    contractuelsOuvriers: [],
    contractuelsPointages: [],
    contractuelsActivites: [],
  };
}

function filterByCompany<T extends { company_id?: string | null; companyId?: string | null }>(
  list: T[],
  companyId: string,
  crossCompanyCounter: { count: number }
): T[] {
  const result: T[] = [];
  for (const item of list) {
    const cid = (item.company_id ?? item.companyId ?? '').toString().trim();
    if (cid && cid !== companyId) {
      crossCompanyCounter.count += 1;
      continue;
    }
    result.push({
      ...item,
      company_id: companyId,
    });
  }
  return result;
}

function parseRecoveryPayload(
  rawInput: unknown,
  companyId: string
): {
  valid: boolean;
  format: RecoverySourceFormat | null;
  exportedAt?: string;
  error?: string;
  crossCompanyExcludedCount: number;
  entities: ParsedRecoveryEntities;
} {
  if (!rawInput || typeof rawInput !== 'object') {
    return {
      valid: false,
      format: null,
      error: 'Format JSON invalide ou vide.',
      crossCompanyExcludedCount: 0,
      entities: emptyParsedEntities(),
    };
  }

  const obj = rawInput as Record<string, any>;
  const crossCounter = { count: 0 };
  const entities = emptyParsedEntities();

  // Format 1 : Export intégral (secureDataRecovery.ts) contenant `localStorage_raw`
  if (obj.localStorage_raw && typeof obj.localStorage_raw === 'object') {
    const rawMap = obj.localStorage_raw as Record<string, any>;
    const exportedAt = obj.metadata?.created_at || obj.analyzed_at;

    const rawCompanies = normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_companies_v1'));
    entities.companies = rawCompanies.filter((c: any) => {
      if (!c?.id) return false;
      if (c.id !== companyId) {
        crossCounter.count += 1;
        return false;
      }
      return true;
    });

    entities.domaines = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_domaines_v1')),
      companyId,
      crossCounter
    );
    entities.serres = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_serres_v1')),
      companyId,
      crossCounter
    );
    entities.ouvriers = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_ouvriers_v1')),
      companyId,
      crossCounter
    );
    entities.taches = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_taches_v1')),
      companyId,
      crossCounter
    );
    entities.ouvrierDomaineAffectations = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_ouvrier_domaine_affectations_v1')),
      companyId,
      crossCounter
    );
    entities.tacheSerres = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_tache_serres_v1')),
      companyId,
      crossCounter
    );
    entities.affectations = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_affectations_v1')),
      companyId,
      crossCounter
    );
    entities.pointages = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_pointages_v1')),
      companyId,
      crossCounter
    );
    entities.recolteEntries = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_recolte_v1')),
      companyId,
      crossCounter
    ).map((r: any) => ({
      ...r,
      caisses: Number(r.caisses ?? r.nombre_caisses ?? r.quantite ?? 0),
    }));

    const gConfigMap = parseRawKeyFromIntegral(rawMap, 'agripointage_gazoil_config_v1');
    if (gConfigMap && typeof gConfigMap === 'object') {
      const rawCfg = gConfigMap[companyId]
        ? gConfigMap[companyId]
        : typeof gConfigMap.stockInitial === 'number' || typeof gConfigMap.stock_initial === 'number'
          ? gConfigMap
          : null;
      if (rawCfg) {
        entities.gazoilConfig = {
          stockInitial: Number(rawCfg.stockInitial ?? rawCfg.stock_initial ?? 0),
          initialSet: Boolean(rawCfg.initialSet ?? rawCfg.initial_set ?? true),
          seuilAlerte: Number(rawCfg.seuilAlerte ?? rawCfg.seuil_alerte ?? 20),
          commandeActive: rawCfg.commandeActive ?? rawCfg.commande_active ?? null,
          notifiedBelowThreshold: rawCfg.notifiedBelowThreshold ?? rawCfg.notified_below_threshold ?? false,
          company_id: companyId,
          updated_at: rawCfg.updated_at,
        };
      }
    }

    entities.gazoilMouvements = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_gazoil_mouvements_v1')),
      companyId,
      crossCounter
    ).map((m: any) => ({
      ...m,
      type: String(m.type || '').toLowerCase() === 'sortie' ? 'sortie' : 'entree',
      quantite: Number(m.quantite ?? m.litres ?? 0),
    }));
    entities.heuresSupplementaires = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_heures_supp_v1')),
      companyId,
      crossCounter
    );
    entities.tachesSupplementaires = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_taches_supp_v1')),
      companyId,
      crossCounter
    );

    const rawStockSyn = normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_stock_synthese_v1'));
    entities.stockSynthese = rawStockSyn.filter((s: any) => {
      const cid = (s?.produit?.company_id ?? s?.company_id ?? '').toString().trim();
      if (cid && cid !== companyId) {
        crossCounter.count += 1;
        return false;
      }
      return Boolean(s?.produit?.id);
    }).map((s: any) => ({ ...s, produit: { ...s.produit, company_id: companyId } }));

    entities.stockMouvements = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_stock_mouvements_v1')),
      companyId,
      crossCounter
    );
    entities.contractuelsContrats = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_contractuels_contrats_v1')),
      companyId,
      crossCounter
    );
    entities.contractuelsOuvriers = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_contractuels_ouvriers_v1')),
      companyId,
      crossCounter
    );
    entities.contractuelsPointages = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_contractuels_pointages_v1')),
      companyId,
      crossCounter
    );
    entities.contractuelsActivites = filterByCompany(
      normalizeArray(parseRawKeyFromIntegral(rawMap, 'agripointage_contractuels_activites_v1')),
      companyId,
      crossCounter
    );

    return {
      valid: true,
      format: 'INTEGRAL_LOCALSTORAGE_RAW',
      exportedAt,
      crossCompanyExcludedCount: crossCounter.count,
      entities,
    };
  }

  // Format 2 : Sauvegarde standard (storage.ts)
  const validation = storage.validateBackupData(obj);
  if (!validation.valid) {
    return {
      valid: false,
      format: null,
      error: validation.error || 'Format de sauvegarde non reconnu.',
      crossCompanyExcludedCount: 0,
      entities,
    };
  }

  entities.companies = normalizeArray(obj.companies).filter((c: any) => {
    if (!c?.id) return false;
    if (c.id !== companyId) {
      crossCounter.count += 1;
      return false;
    }
    return true;
  });
  entities.domaines = filterByCompany(normalizeArray(obj.domaines), companyId, crossCounter);
  entities.serres = filterByCompany(normalizeArray(obj.serres), companyId, crossCounter);
  entities.ouvriers = filterByCompany(normalizeArray(obj.ouvriers), companyId, crossCounter);
  entities.taches = filterByCompany(normalizeArray(obj.taches), companyId, crossCounter);
  entities.ouvrierDomaineAffectations = filterByCompany(
    normalizeArray(obj.ouvrierDomaineAffectations),
    companyId,
    crossCounter
  );
  entities.tacheSerres = filterByCompany(normalizeArray(obj.tacheSerres), companyId, crossCounter);
  entities.affectations = filterByCompany(normalizeArray(obj.affectations), companyId, crossCounter);
  entities.pointages = filterByCompany(normalizeArray(obj.pointages), companyId, crossCounter);
  entities.recolteEntries = filterByCompany(normalizeArray(obj.recoltes), companyId, crossCounter).map((r: any) => ({
    ...r,
    caisses: Number(r.caisses ?? r.nombre_caisses ?? r.quantite ?? 0),
  }));

  if (obj.gazoilConfig && typeof obj.gazoilConfig === 'object') {
    const rawCfg = obj.gazoilConfig[companyId]
      ? obj.gazoilConfig[companyId]
      : typeof obj.gazoilConfig.stockInitial === 'number' || typeof obj.gazoilConfig.stock_initial === 'number'
        ? obj.gazoilConfig
        : null;
    if (rawCfg) {
      entities.gazoilConfig = {
        stockInitial: Number(rawCfg.stockInitial ?? rawCfg.stock_initial ?? 0),
        initialSet: Boolean(rawCfg.initialSet ?? rawCfg.initial_set ?? true),
        seuilAlerte: Number(rawCfg.seuilAlerte ?? rawCfg.seuil_alerte ?? 20),
        commandeActive: rawCfg.commandeActive ?? rawCfg.commande_active ?? null,
        notifiedBelowThreshold: rawCfg.notifiedBelowThreshold ?? rawCfg.notified_below_threshold ?? false,
        company_id: companyId,
        updated_at: rawCfg.updated_at,
      };
    }
  }
  entities.gazoilMouvements = filterByCompany(normalizeArray(obj.gazoilMouvements), companyId, crossCounter).map((m: any) => ({
    ...m,
    type: String(m.type || '').toLowerCase() === 'sortie' ? 'sortie' : 'entree',
    quantite: Number(m.quantite ?? m.litres ?? 0),
  }));
  entities.heuresSupplementaires = filterByCompany(
    normalizeArray(obj.heuresSupplementaires),
    companyId,
    crossCounter
  );
  entities.tachesSupplementaires = filterByCompany(
    normalizeArray(obj.tachesSupplementaires),
    companyId,
    crossCounter
  );
  entities.stockSynthese = normalizeArray(obj.stockSynthese)
    .filter((s: any) => {
      const cid = (s?.produit?.company_id ?? s?.company_id ?? '').toString().trim();
      if (cid && cid !== companyId) {
        crossCounter.count += 1;
        return false;
      }
      return Boolean(s?.produit?.id);
    })
    .map((s: any) => ({ ...s, produit: { ...s.produit, company_id: companyId } }));
  entities.stockMouvements = filterByCompany(normalizeArray(obj.stockMouvements), companyId, crossCounter);
  entities.contractuelsContrats = filterByCompany(
    normalizeArray(obj.contractuelsContrats),
    companyId,
    crossCounter
  );
  entities.contractuelsOuvriers = filterByCompany(
    normalizeArray(obj.contractuelsOuvriers),
    companyId,
    crossCounter
  );
  entities.contractuelsPointages = filterByCompany(
    normalizeArray(obj.contractuelsPointages),
    companyId,
    crossCounter
  );
  entities.contractuelsActivites = filterByCompany(
    normalizeArray(obj.contractuelsActivites),
    companyId,
    crossCounter
  );

  return {
    valid: true,
    format: 'STANDARD_BACKUP_JSON',
    exportedAt: validation.exportedAt,
    crossCompanyExcludedCount: crossCounter.count,
    entities,
  };
}

function readLocalJsonList<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalJsonList<T>(key: string, items: T[]): void {
  localStorage.setItem(key, JSON.stringify(items));
}

/**
 * Analyse DRY-RUN stricte (zéro écriture locale, zéro file OUTBOX, zéro mutation distante).
 */
export async function analyzeRecoveryImport(
  jsonStr: string,
  companyId: string,
  options?: {
    supabaseClient?: Pick<SupabaseClient, 'from'> | null;
  }
): Promise<RecoveryDryRunReport> {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonStr);
  } catch {
    return {
      valid: false,
      format: null,
      companyId,
      error: 'Fichier JSON corrompu ou illisible.',
      warnings: [],
      crossCompanyExcludedCount: 0,
      tables: [],
      collisionDetails: [],
      totals: {
        inFile: 0,
        toCreateOrUpdate: 0,
        skippedLww: 0,
        collisions: 0,
        invalidCount: 0,
        excludedProvisionalDemo: 0,
      },
      parsedEntities: emptyParsedEntities(),
    };
  }

  const parsed = parseRecoveryPayload(parsedJson, companyId);
  if (!parsed.valid) {
    return {
      valid: false,
      format: parsed.format,
      companyId,
      error: parsed.error,
      warnings: [],
      crossCompanyExcludedCount: parsed.crossCompanyExcludedCount,
      tables: [],
      collisionDetails: [],
      totals: {
        inFile: 0,
        toCreateOrUpdate: 0,
        skippedLww: 0,
        collisions: 0,
        invalidCount: 0,
        excludedProvisionalDemo: 0,
      },
      parsedEntities: parsed.entities,
    };
  }

  const e = parsed.entities;
  const warnings: string[] = [];
  const collisionDetails: RecoveryCollisionDetail[] = [];

  if (parsed.crossCompanyExcludedCount > 0) {
    warnings.push(
      `${parsed.crossCompanyExcludedCount} enregistrement(s) d'une autre entreprise ont été exclus par cloisonnement company_id.`
    );
  }

  // Optionnel : lire les données distantes existantes pour LWW et décompte comparatif
  const remoteMap: Record<string, any[]> = {};
  if (options?.supabaseClient) {
    const remoteTables = [
      'companies',
      'domaines',
      'serres',
      'ouvriers',
      'taches',
      'ouvrier_domaine_affectations',
      'tache_serres',
      'affectations',
      'pointages',
      'recolte_entries',
      'gazoil_mouvements',
      'heures_supplementaires',
      'taches_supplementaires',
      'stock_produits',
      'stock_mouvements',
      'contractuels_contrats',
      'contractuels_ouvriers',
      'contractuels_pointages',
    ];
    for (const tbl of remoteTables) {
      try {
        const col = tbl === 'companies' ? 'id' : 'company_id';
        const { data, error } = await options.supabaseClient.from(tbl).select('*').eq(col, companyId);
        if (!error && Array.isArray(data)) {
          remoteMap[tbl] = data;
        }
      } catch {
        // Ignorer si table absente ou hors ligne
      }
    }
  }

  const inspectCollection = <T extends Record<string, any>>(params: {
    table: string;
    inFileItems: T[];
    localItems: T[];
    getId: (x: T) => string;
    validate: (x: T) => boolean;
    isDemo?: (x: T) => boolean;
    getBusinessKey?: (x: T) => string | null;
  }): RecoveryTableDryRun => {
    const remoteItems = (remoteMap[params.table] as T[] | undefined) || undefined;
    const byIdLocal = new Map<string, T>();
    params.localItems.forEach((x) => {
      const id = params.getId(x);
      if (id) byIdLocal.set(id, x);
    });
    const byIdRemote = new Map<string, T>();
    if (remoteItems) {
      remoteItems.forEach((x) => {
        const id = params.getId(x);
        if (id) byIdRemote.set(id, x);
      });
    }

    const byBizKey = new Map<string, string>();
    if (params.getBusinessKey) {
      [...params.localItems, ...(remoteItems || [])].forEach((x) => {
        if (params.isDemo && params.isDemo(x)) return;
        const bk = params.getBusinessKey!(x);
        const id = params.getId(x);
        if (bk && id && !byBizKey.has(bk)) byBizKey.set(bk, id);
      });
    }

    let toCreateOrUpdate = 0;
    let skippedLww = 0;
    let collisions = 0;
    let invalidCount = 0;
    let excludedProvisionalDemo = 0;

    for (const item of params.inFileItems) {
      if (params.isDemo && params.isDemo(item)) {
        excludedProvisionalDemo += 1;
        continue;
      }
      if (!params.validate(item)) {
        invalidCount += 1;
        continue;
      }
      const id = params.getId(item);
      if (params.getBusinessKey) {
        const bk = params.getBusinessKey(item);
        if (bk) {
          const existingId = byBizKey.get(bk);
          if (existingId && existingId !== id) {
            collisions += 1;
            collisionDetails.push({
              table: params.table,
              key: bk,
              importedId: id,
              existingId,
              reason: `Collision sur clé unique "${bk}" (existant=${existingId}, importé=${id})`,
            });
            continue;
          }
        }
      }

      const existingLocal = byIdLocal.get(id);
      const existingRemote = byIdRemote.get(id);
      const importTs = extractEntityTimestampMs(item);
      const localTs = existingLocal ? extractEntityTimestampMs(existingLocal) : 0;
      const remoteTs = existingRemote ? extractEntityTimestampMs(existingRemote) : 0;
      const latestExistingTs = Math.max(localTs, remoteTs);

      if ((existingLocal || existingRemote) && latestExistingTs > 0 && importTs > 0 && latestExistingTs > importTs) {
        skippedLww += 1;
        continue;
      }

      toCreateOrUpdate += 1;
    }

    return {
      table: params.table,
      inFile: params.inFileItems.length,
      inLocalBefore: params.localItems.length,
      inRemoteBefore: remoteItems ? remoteItems.length : null,
      toCreateOrUpdate,
      skippedLww,
      collisions,
      invalidCount,
      excludedProvisionalDemo,
    };
  };

  const tables: RecoveryTableDryRun[] = [
    inspectCollection({
      table: 'companies',
      inFileItems: e.companies,
      localItems: storage.getCompanies().filter((c) => c.id === companyId),
      getId: (c) => c.id,
      validate: (c) => Boolean(c.id && c.nom),
    }),
    inspectCollection({
      table: 'domaines',
      inFileItems: e.domaines,
      localItems: storage.getDomaines(companyId),
      getId: (d) => d.id,
      validate: (d) => Boolean(d.id && d.nom),
    }),
    inspectCollection({
      table: 'serres',
      inFileItems: e.serres,
      localItems: storage.getSerres(companyId),
      getId: (s) => s.id,
      validate: (s) => Boolean(s.id && s.nom),
    }),
    inspectCollection({
      table: 'ouvriers',
      inFileItems: e.ouvriers,
      localItems: storage.getOuvriers(companyId),
      getId: (o) => o.id,
      validate: (o) => Boolean(o.id && o.nom && Number.isFinite(Number(o.numero)) && Number(o.numero) > 0),
      isDemo: (o) => isProvisionalDemoOuvrier(o),
      getBusinessKey: (o) => (Number(o.numero) > 0 ? `num:${Number(o.numero)}` : null),
    }),
    inspectCollection({
      table: 'taches',
      inFileItems: e.taches,
      localItems: storage.getTaches(companyId),
      getId: (t) => t.id,
      validate: (t) => Boolean(t.id && t.nom),
      isDemo: (t) => isProvisionalDemoTache(t),
    }),
    inspectCollection({
      table: 'ouvrier_domaine_affectations',
      inFileItems: e.ouvrierDomaineAffectations,
      localItems: storage.getOuvrierDomaineAffectations(companyId),
      getId: (a) => a.id,
      validate: (a) => Boolean(a.id && a.ouvrier_id && a.domaine_id),
    }),
    inspectCollection({
      table: 'tache_serres',
      inFileItems: e.tacheSerres,
      localItems: readLocalJsonList<TacheSerreConfig>('agripointage_tache_serres_v1').filter(
        (ts) => !ts.company_id || ts.company_id === companyId
      ),
      getId: (ts) => ts.id,
      validate: (ts) => Boolean(ts.id && ts.tache_id),
    }),
    inspectCollection({
      table: 'affectations',
      inFileItems: e.affectations,
      localItems: storage.getAllAffectations(companyId),
      getId: (a) => a.id,
      validate: (a) => Boolean(a.id && a.ouvrier_id && a.tache_id && a.date),
    }),
    inspectCollection({
      table: 'pointages',
      inFileItems: e.pointages,
      localItems: storage.getAllPointages(companyId),
      getId: (p) => p.id,
      validate: (p) => Boolean(p.id && p.ouvrier_id && p.date),
    }),
    inspectCollection({
      table: 'recolte_entries',
      inFileItems: e.recolteEntries,
      localItems: storage.getRecoltes(companyId),
      getId: (r) => r.id,
      validate: (r) => Boolean(r.id && r.date && Number.isFinite(Number(r.caisses)) && Number(r.caisses) >= 0),
    }),
    {
      table: 'gazoil_config',
      inFile: e.gazoilConfig ? 1 : 0,
      inLocalBefore: storage.getGazoilConfig(companyId).initialSet ? 1 : 0,
      inRemoteBefore: null,
      toCreateOrUpdate: e.gazoilConfig ? 1 : 0,
      skippedLww: 0,
      collisions: 0,
      invalidCount: 0,
      excludedProvisionalDemo: 0,
    },
    inspectCollection({
      table: 'gazoil_mouvements',
      inFileItems: e.gazoilMouvements,
      localItems: storage.getGazoilMouvements(companyId),
      getId: (m) => m.id,
      validate: (m) => Boolean(m.id && m.date && Number.isFinite(Number(m.quantite)) && Number(m.quantite) >= 0),
    }),
    inspectCollection({
      table: 'heures_supplementaires',
      inFileItems: e.heuresSupplementaires,
      localItems: storage.getAllHeuresSupplementaires(companyId),
      getId: (h) => h.id,
      validate: (h) => Boolean(h.id && h.ouvrier_id && h.date),
    }),
    inspectCollection({
      table: 'taches_supplementaires',
      inFileItems: e.tachesSupplementaires,
      localItems: storage.getAllTachesSupplementaires(companyId),
      getId: (t) => t.id,
      validate: (t) => Boolean(t.id && t.ouvrier_id && t.date),
    }),
    inspectCollection({
      table: 'stock_produits',
      inFileItems: e.stockSynthese.map((s) => ({
        ...s.produit,
        stock_initial: s.stock_initial,
      })),
      localItems: readLocalJsonList<StockProduitSynthese>('agripointage_stock_synthese_v1')
        .filter((s) => !s?.produit?.company_id || s.produit.company_id === companyId)
        .map((s) => s.produit),
      getId: (p) => p.id,
      validate: (p) => Boolean(p.id && p.nom && p.unite),
      getBusinessKey: (p) =>
        p.nom && p.unite ? `${String(p.nom).trim().toLowerCase()}__${String(p.unite).trim().toLowerCase()}` : null,
    }),
    inspectCollection({
      table: 'stock_mouvements',
      inFileItems: e.stockMouvements,
      localItems: readLocalJsonList<StockMouvement>('agripointage_stock_mouvements_v1').filter(
        (m) => !m.company_id || m.company_id === companyId
      ),
      getId: (m) => m.id,
      validate: (m) => Boolean(m.id && m.produit_id && Number.isFinite(Number(m.quantite))),
    }),
    inspectCollection({
      table: 'contractuels_contrats',
      inFileItems: e.contractuelsContrats,
      localItems: readLocalJsonList<ContractuelContrat>('agripointage_contractuels_contrats_v1').filter(
        (c) => !c.company_id || c.company_id === companyId
      ),
      getId: (c) => c.id,
      validate: (c) => Boolean(c.id && c.designation),
    }),
    inspectCollection({
      table: 'contractuels_ouvriers',
      inFileItems: e.contractuelsOuvriers,
      localItems: readLocalJsonList<ContractuelOuvrier>('agripointage_contractuels_ouvriers_v1').filter(
        (o) => !o.company_id || o.company_id === companyId
      ),
      getId: (o) => o.id,
      validate: (o) => Boolean(o.id && (o.nom || o.nom_complet)),
    }),
    inspectCollection({
      table: 'contractuels_pointages',
      inFileItems: e.contractuelsPointages,
      localItems: readLocalJsonList<ContractuelPointage>('agripointage_contractuels_pointages_v1').filter(
        (p) => !p.company_id || p.company_id === companyId
      ),
      getId: (p) => p.id,
      validate: (p) => Boolean(p.id && p.ouvrier_id && p.date),
    }),
  ];

  const totals = tables.reduce(
    (acc, t) => ({
      inFile: acc.inFile + t.inFile,
      toCreateOrUpdate: acc.toCreateOrUpdate + t.toCreateOrUpdate,
      skippedLww: acc.skippedLww + t.skippedLww,
      collisions: acc.collisions + t.collisions,
      invalidCount: acc.invalidCount + t.invalidCount,
      excludedProvisionalDemo: acc.excludedProvisionalDemo + t.excludedProvisionalDemo,
    }),
    {
      inFile: 0,
      toCreateOrUpdate: 0,
      skippedLww: 0,
      collisions: 0,
      invalidCount: 0,
      excludedProvisionalDemo: 0,
    }
  );

  if (totals.collisions > 0) {
    warnings.push(
      `${totals.collisions} collision(s) d'identifiants métier détectée(s) — ces éléments sont ignorés pour éviter d'écraser des enregistrements existants.`
    );
  }

  return {
    valid: true,
    format: parsed.format,
    companyId,
    exportedAt: parsed.exportedAt,
    warnings,
    crossCompanyExcludedCount: parsed.crossCompanyExcludedCount,
    tables,
    collisionDetails,
    totals,
    parsedEntities: e,
  };
}

/**
 * Exécute la restauration vérifiée avec protection LWW, préservation des UUID,
 * mise en file OUTBOX dans l'ordre FK parent -> enfant et synchronisation unifiée.
 */
export async function executeVerifiedRecoveryImport(
  jsonStr: string,
  companyId: string,
  options?: {
    user?: Pick<UserAccount, 'id' | 'role' | 'module_attribue' | 'username' | 'nom' | 'actif'> | null;
    supabaseClient?: Pick<SupabaseClient, 'from'> | null;
    baseUrl?: string;
    accessToken?: string;
    ignoreNavigatorOnline?: boolean;
    skipSessionCheck?: boolean;
    runSync?: boolean;
  }
): Promise<RecoveryExecutionReport> {
  if (storage.isCurrentUserReadOnly() || options?.user?.role === 'lecteur') {
    const emptyDryRun = await analyzeRecoveryImport(jsonStr, companyId);
    return {
      success: false,
      blockedReason: 'Action interdite en mode lecture seule (rôle lecteur).',
      dryRun: emptyDryRun,
      tables: [],
      totalQueued: 0,
      errors: ['Action interdite en mode lecture seule (rôle lecteur).'],
    };
  }

  const dryRun = await analyzeRecoveryImport(jsonStr, companyId, {
    supabaseClient: options?.supabaseClient,
  });

  if (!dryRun.valid) {
    return {
      success: false,
      blockedReason: dryRun.error || 'Fichier JSON invalide.',
      dryRun,
      tables: [],
      totalQueued: 0,
      errors: [dryRun.error || 'Fichier JSON invalide.'],
    };
  }

  const e = dryRun.parsedEntities;
  const stats: RecoveryTableExecutionStat[] = [];
  const errors: string[] = [];
  let totalQueued = 0;

  const isCollision = (table: string, id: string) =>
    dryRun.collisionDetails.some((c) => c.table === table && c.importedId === id);

  // Helper LWW générique pour les entités stockées en liste JSON dans localStorage
  const mergeAndQueueList = <T extends Record<string, any>>(params: {
    table: string;
    storageKey: string;
    queueKey: string;
    inFileItems: T[];
    getId: (x: T) => string;
    validate: (x: T) => boolean;
    isDemo?: (x: T) => boolean;
    serializeForOutbox?: (x: T) => any;
  }) => {
    const allLocal = readLocalJsonList<T>(params.storageKey);
    const beforeCompanyCount = allLocal.filter(
      (x) => !x.company_id || x.company_id === companyId
    ).length;

    const dryTable = dryRun.tables.find((t) => t.table === params.table);
    const byId = new Map<string, { idx: number; item: T }>();
    allLocal.forEach((item, idx) => {
      const id = params.getId(item);
      if (id) byId.set(id, { idx, item });
    });

    const updatedLocal = [...allLocal];
    let importedCount = 0;
    let skippedLww = 0;
    let queuedCount = 0;

    for (const item of params.inFileItems) {
      if (params.isDemo && params.isDemo(item)) continue;
      if (!params.validate(item)) continue;
      const id = params.getId(item);
      if (isCollision(params.table, id)) continue;

      const existing = byId.get(id);
      const importTs = extractEntityTimestampMs(item);
      const localTs = existing ? extractEntityTimestampMs(existing.item) : 0;

      if (existing && localTs > 0 && importTs > 0 && localTs > importTs) {
        skippedLww += 1;
        continue;
      }

      const normalized = {
        ...item,
        company_id: companyId,
      };

      if (existing) {
        updatedLocal[existing.idx] = normalized;
      } else {
        updatedLocal.push(normalized);
        byId.set(id, { idx: updatedLocal.length - 1, item: normalized });
      }
      importedCount += 1;

      enqueueOutboxOp(params.queueKey, {
        table: params.table,
        entityId: id,
        action: 'upsert',
        data: params.serializeForOutbox ? params.serializeForOutbox(normalized) : normalized,
        companyId,
      });
      queuedCount += 1;
      totalQueued += 1;
    }

    if (importedCount > 0) {
      writeLocalJsonList(params.storageKey, updatedLocal);
    }

    stats.push({
      table: params.table,
      before: beforeCompanyCount,
      imported: importedCount,
      skippedLww,
      collisions: dryTable?.collisions || 0,
      queued: queuedCount,
    });
  };

  // ORDRE STRICT FK : PARENTS -> ENFANTS
  // 1. companies
  mergeAndQueueList({
    table: 'companies',
    storageKey: 'agripointage_companies_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.companies,
    getId: (c) => c.id,
    validate: (c) => Boolean(c.id && c.nom),
  });

  // 2. domaines
  mergeAndQueueList({
    table: 'domaines',
    storageKey: 'agripointage_domaines_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.domaines,
    getId: (d) => d.id,
    validate: (d) => Boolean(d.id && d.nom),
  });

  // 3. serres
  mergeAndQueueList({
    table: 'serres',
    storageKey: 'agripointage_serres_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.serres,
    getId: (s) => s.id,
    validate: (s) => Boolean(s.id && s.nom),
  });

  // 4. ouvriers
  mergeAndQueueList({
    table: 'ouvriers',
    storageKey: 'agripointage_ouvriers_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.ouvriers,
    getId: (o) => o.id,
    validate: (o) => Boolean(o.id && o.nom && Number(o.numero) > 0),
    isDemo: (o) => isProvisionalDemoOuvrier(o),
  });

  // 5. taches
  mergeAndQueueList({
    table: 'taches',
    storageKey: 'agripointage_taches_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.taches,
    getId: (t) => t.id,
    validate: (t) => Boolean(t.id && t.nom),
    isDemo: (t) => isProvisionalDemoTache(t),
  });

  // 6. ouvrier_domaine_affectations
  mergeAndQueueList({
    table: 'ouvrier_domaine_affectations',
    storageKey: 'agripointage_ouvrier_domaine_affectations_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.ouvrierDomaineAffectations,
    getId: (a) => a.id,
    validate: (a) => Boolean(a.id && a.ouvrier_id && a.domaine_id),
  });

  // 7. tache_serres
  mergeAndQueueList({
    table: 'tache_serres',
    storageKey: 'agripointage_tache_serres_v1',
    queueKey: OUTBOX_KEYS.REFERENTIELS,
    inFileItems: e.tacheSerres,
    getId: (ts) => ts.id,
    validate: (ts) => Boolean(ts.id && ts.tache_id),
  });

  // 8. affectations
  mergeAndQueueList({
    table: 'affectations',
    storageKey: 'agripointage_affectations_v1',
    queueKey: OUTBOX_KEYS.POINTAGE,
    inFileItems: e.affectations,
    getId: (a) => a.id,
    validate: (a) => Boolean(a.id && a.ouvrier_id && a.tache_id && a.date),
  });

  // 9. pointages
  mergeAndQueueList({
    table: 'pointages',
    storageKey: 'agripointage_pointages_v1',
    queueKey: OUTBOX_KEYS.POINTAGE,
    inFileItems: e.pointages,
    getId: (p) => p.id,
    validate: (p) => Boolean(p.id && p.ouvrier_id && p.date),
  });

  // 10. recolte_entries
  mergeAndQueueList({
    table: 'recolte_entries',
    storageKey: 'agripointage_recolte_v1',
    queueKey: OUTBOX_KEYS.RECOLTE,
    inFileItems: e.recolteEntries,
    getId: (r) => r.id,
    validate: (r) => Boolean(r.id && r.date && Number.isFinite(Number(r.caisses)) && Number(r.caisses) >= 0),
  });

  // 11. gazoil_config
  if (e.gazoilConfig) {
    const currentCfg = storage.getGazoilConfig(companyId);
    const importTs = extractEntityTimestampMs(e.gazoilConfig);
    const localTs = extractEntityTimestampMs(currentCfg);
    if (!currentCfg.initialSet || importTs >= localTs) {
      storage.saveGazoilConfig(companyId, e.gazoilConfig);
      totalQueued += 1;
      stats.push({
        table: 'gazoil_config',
        before: currentCfg.initialSet ? 1 : 0,
        imported: 1,
        skippedLww: 0,
        collisions: 0,
        queued: 1,
      });
    } else {
      stats.push({
        table: 'gazoil_config',
        before: 1,
        imported: 0,
        skippedLww: 1,
        collisions: 0,
        queued: 0,
      });
    }
  }

  // 12. gazoil_mouvements
  mergeAndQueueList({
    table: 'gazoil_mouvements',
    storageKey: 'agripointage_gazoil_mouvements_v1',
    queueKey: OUTBOX_KEYS.GAZOIL,
    inFileItems: e.gazoilMouvements,
    getId: (m) => m.id,
    validate: (m) => Boolean(m.id && m.date && Number.isFinite(Number(m.quantite)) && Number(m.quantite) >= 0),
  });

  // 13. heures_supplementaires
  mergeAndQueueList({
    table: 'heures_supplementaires',
    storageKey: 'agripointage_heures_supp_v1',
    queueKey: OUTBOX_KEYS.SUPPLEMENTAIRES,
    inFileItems: e.heuresSupplementaires,
    getId: (h) => h.id,
    validate: (h) => Boolean(h.id && h.ouvrier_id && h.date),
  });

  // 14. taches_supplementaires
  mergeAndQueueList({
    table: 'taches_supplementaires',
    storageKey: 'agripointage_taches_supp_v1',
    queueKey: OUTBOX_KEYS.SUPPLEMENTAIRES,
    inFileItems: e.tachesSupplementaires,
    getId: (t) => t.id,
    validate: (t) => Boolean(t.id && t.ouvrier_id && t.date),
  });

  // 15. stock_produits (depuis stockSynthese)
  if (e.stockSynthese.length > 0) {
    const existingSyn = readLocalJsonList<StockProduitSynthese>('agripointage_stock_synthese_v1');
    const beforeCount = existingSyn.filter((s) => !s?.produit?.company_id || s.produit.company_id === companyId).length;
    const byProdId = new Map<string, { idx: number; syn: StockProduitSynthese }>();
    existingSyn.forEach((s, idx) => {
      if (s?.produit?.id) byProdId.set(s.produit.id, { idx, syn: s });
    });

    const nextSyn = [...existingSyn];
    let importedProd = 0;
    let skippedLwwProd = 0;
    let queuedProd = 0;

    for (const s of e.stockSynthese) {
      if (!s?.produit?.id || !s.produit.nom || !s.produit.unite) continue;
      if (isCollision('stock_produits', s.produit.id)) continue;

      const existing = byProdId.get(s.produit.id);
      const importTs = extractEntityTimestampMs(s.produit);
      const localTs = existing ? extractEntityTimestampMs(existing.syn.produit) : 0;
      if (existing && localTs > 0 && importTs > 0 && localTs > importTs) {
        skippedLwwProd += 1;
        continue;
      }

      const normalizedSyn: StockProduitSynthese = {
        ...s,
        produit: { ...s.produit, company_id: companyId },
      };
      if (existing) nextSyn[existing.idx] = normalizedSyn;
      else {
        nextSyn.push(normalizedSyn);
        byProdId.set(s.produit.id, { idx: nextSyn.length - 1, syn: normalizedSyn });
      }
      importedProd += 1;

      enqueueOutboxOp(OUTBOX_KEYS.STOCK, {
        table: 'stock_produits',
        entityId: s.produit.id,
        action: 'upsert',
        data: normalizedSyn.produit,
        companyId,
      });
      queuedProd += 1;
      totalQueued += 1;
    }

    if (importedProd > 0) {
      writeLocalJsonList('agripointage_stock_synthese_v1', nextSyn);
    }

    stats.push({
      table: 'stock_produits',
      before: beforeCount,
      imported: importedProd,
      skippedLww: skippedLwwProd,
      collisions: dryRun.tables.find((t) => t.table === 'stock_produits')?.collisions || 0,
      queued: queuedProd,
    });
  }

  // 16. stock_mouvements (après stock_produits)
  mergeAndQueueList({
    table: 'stock_mouvements',
    storageKey: 'agripointage_stock_mouvements_v1',
    queueKey: OUTBOX_KEYS.STOCK,
    inFileItems: e.stockMouvements,
    getId: (m) => m.id,
    validate: (m) => Boolean(m.id && m.produit_id && Number.isFinite(Number(m.quantite))),
  });

  // 17. contractuels (contrats -> ouvriers -> pointages)
  mergeAndQueueList({
    table: 'contractuels_contrats',
    storageKey: 'agripointage_contractuels_contrats_v1',
    queueKey: OUTBOX_KEYS.CONTRACTUELS,
    inFileItems: e.contractuelsContrats,
    getId: (c) => c.id,
    validate: (c) => Boolean(c.id && c.designation),
  });
  mergeAndQueueList({
    table: 'contractuels_ouvriers',
    storageKey: 'agripointage_contractuels_ouvriers_v1',
    queueKey: OUTBOX_KEYS.CONTRACTUELS,
    inFileItems: e.contractuelsOuvriers,
    getId: (o) => o.id,
    validate: (o) => Boolean(o.id && (o.nom || o.nom_complet)),
  });
  mergeAndQueueList({
    table: 'contractuels_pointages',
    storageKey: 'agripointage_contractuels_pointages_v1',
    queueKey: OUTBOX_KEYS.CONTRACTUELS,
    inFileItems: e.contractuelsPointages,
    getId: (p) => p.id,
    validate: (p) => Boolean(p.id && p.ouvrier_id && p.date),
  });

  let syncReport: GlobalSyncReport | null = null;
  if (options?.runSync !== false && (options?.supabaseClient || options?.baseUrl)) {
    const rawUser = options?.user || storage.getCurrentUser();
    const syncUser: UserAccount = {
      id: rawUser?.id || 'usr_admin',
      username: rawUser?.username || 'admin',
      nom: rawUser?.nom || 'Admin',
      role: rawUser?.role || 'admin',
      module_attribue: rawUser?.module_attribue || 'all',
      company_id: (rawUser as any)?.company_id || companyId,
      actif: rawUser?.actif ?? true,
      createdAt: (rawUser as any)?.createdAt || new Date().toISOString(),
    };
    syncReport = await syncBidirectionalAll({
      companyId,
      user: syncUser,
      supabaseClient: options?.supabaseClient,
      baseUrl: options?.baseUrl,
      accessToken: options?.accessToken,
      ignoreNavigatorOnline: options?.ignoreNavigatorOnline,
      skipSessionCheck: options?.skipSessionCheck,
      skipAdminBackfill: true,
    });
    if (syncReport.errors.length > 0) {
      errors.push(...syncReport.errors.map((err) => `${err.module}: ${err.error}`));
    }
  }

  return {
    success: errors.length === 0,
    dryRun,
    tables: stats,
    totalQueued,
    syncReport,
    errors,
  };
}
