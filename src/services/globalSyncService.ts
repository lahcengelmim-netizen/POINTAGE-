/**
 * Orchestrateur global de persistance et de synchronisation bidirectionnelle
 * LAHCEN POINTEUR / AGRIPOINTEUR
 *
 * - Garantit que Supabase (et le backend API Express associé) est la source de vérité persistante
 * - Utilise localStorage comme cache de lecture rapide et outbox persistante hors ligne
 * - Exécute toujours dans l'ordre :
 *   1. Migration d'éventuelles files historiques (LEGACY_SYNC_QUEUE_KEY)
 *   2. Vidage (push) des outboxes locales autorisées avant toute lecture distante
 *   3. Hydratation & fusion LWW non-destructive depuis le serveur / Supabase
 * - Respecte strictement le cloisonnement multi-entreprise (company_id) et RBAC
 *   (Admin, Caporal Récolte, Caporal Contractuel, Caporal Contractuelles, Lecteur).
 */

import { UserAccount } from '../types';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { getTodayIsoDate } from '../utils/dateUtils';
import {
  migrateLegacySyncQueue,
  getAllPendingOutboxCounts,
  getSyncConflicts,
  SyncConflictRecord,
  SyncErrorDetail,
  classifySyncError,
  setSyncInProgress,
  recordSyncOutcome,
  resetAllOutboxBackoffs,
} from './syncOutbox';
import { syncRecolteWithServer } from './storage';
import {
  syncQueueToSupabase,
  pullAllCoreModulesFromSupabase,
  enqueueUnsyncedLocalEntitiesForAdmin,
} from './supabaseSync';
import {
  flushHeuresSupplementairesQueue,
  syncAndFetchHeuresSupplementairesServer,
} from './heuresSupplementairesService';
import {
  flushTachesSupplementairesQueue,
  fetchTachesSupplementairesServer,
} from './tachesSupplementairesService';
import {
  flushContractuelsSyncQueue,
  getContractuelContrats,
  getContractuelOuvriers,
  getContractuelPointages,
} from './contractuelService';
import {
  flushStockSyncQueue,
  getStockSynthese,
  getMouvements,
} from './stockService';
import {
  flushPaiementSyncQueue,
  syncLoadPaiementTariffsFromSupabase,
  syncLoadPaiementSnapshotsFromSupabase,
  syncLoadPaiementDayOverridesFromSupabase,
} from '../utils/paiementExporter';

export interface PermittedSyncScope {
  role: 'admin' | 'caporal' | 'caporal_contractuelles' | 'caporal_contractuel' | 'lecteur';
  isTariqOrContractuel: boolean;
  isAdmin: boolean;
  isReadOnly: boolean;
  allowedCoreTables: Set<string>;
  allowedCorePushTables: Set<string>;
  canSyncPointage: boolean;
  canSyncReferentiels: boolean;
  canSyncGazoil: boolean;
  canSyncRecolte: boolean;
  canSyncSupplementaires: boolean;
  canSyncContractuels: boolean;
  canSyncStock: boolean;
  canSyncPaiement: boolean;
  canPullRecolte: boolean;
  canPullSupplementaires: boolean;
  canPullContractuels: boolean;
  canPullStock: boolean;
  canPullPaiement: boolean;
}

export function getPermittedSyncScope(user?: UserAccount | null): PermittedSyncScope {
  const isAdminExplicit = user?.role === 'admin';
  const isLecteurExplicit = user?.role === 'lecteur';
  const isCaporalContractuelRole =
    user?.role === 'caporal_contractuel' ||
    (!isAdminExplicit && !isLecteurExplicit && user?.module_attribue === 'caporal_contractuel');
  const isContractuel =
    !isCaporalContractuelRole &&
    (user?.role === 'caporal_contractuelles' ||
      (!isAdminExplicit && !isLecteurExplicit && user?.module_attribue === 'contractuelles'));

  if (!user) {
    return {
      role: 'caporal_contractuelles',
      isTariqOrContractuel: true,
      isAdmin: false,
      isReadOnly: true,
      allowedCoreTables: new Set<string>(),
      allowedCorePushTables: new Set<string>(),
      canSyncPointage: false,
      canSyncReferentiels: false,
      canSyncGazoil: false,
      canSyncRecolte: false,
      canSyncSupplementaires: false,
      canSyncContractuels: false,
      canSyncStock: false,
      canSyncPaiement: false,
      canPullRecolte: false,
      canPullSupplementaires: false,
      canPullContractuels: false,
      canPullStock: false,
      canPullPaiement: false,
    };
  }

  if (isCaporalContractuelRole) {
    return {
      role: 'caporal_contractuel',
      isTariqOrContractuel: false,
      isAdmin: false,
      isReadOnly: false,
      allowedCoreTables: new Set([
        'companies',
        'domaines',
        'serres',
        'ouvriers',
        'taches',
        'pointages',
        'affectations',
        'tache_serres',
        'ouvrier_domaine_affectations',
      ]),
      allowedCorePushTables: new Set([
        'ouvriers',
        'taches',
        'pointages',
        'affectations',
        'tache_serres',
        'ouvrier_domaine_affectations',
      ]),
      canSyncPointage: true,
      canSyncReferentiels: false,
      canSyncGazoil: false,
      canSyncRecolte: false,
      canSyncSupplementaires: false,
      canSyncContractuels: false,
      canSyncStock: false,
      canSyncPaiement: false,
      canPullRecolte: false,
      canPullSupplementaires: false,
      canPullContractuels: false,
      canPullStock: false,
      canPullPaiement: false,
    };
  }

  if (isContractuel) {
    return {
      role: 'caporal_contractuelles',
      isTariqOrContractuel: true,
      isAdmin: false,
      isReadOnly: false,
      // Contractuels (Tariq / Caporal Contractuelles) : référentiels partagés + module contractuelles
      allowedCoreTables: new Set(['companies', 'domaines', 'serres', 'taches']),
      allowedCorePushTables: new Set<string>(),
      canSyncPointage: false,
      canSyncReferentiels: false,
      canSyncGazoil: false,
      canSyncRecolte: false,
      canSyncSupplementaires: false,
      canSyncContractuels: true,
      canSyncStock: false,
      canSyncPaiement: false,
      canPullRecolte: false,
      canPullSupplementaires: false,
      canPullContractuels: true,
      canPullStock: false,
      canPullPaiement: false,
    };
  }

  if (user.role === 'lecteur') {
    return {
      role: 'lecteur',
      isTariqOrContractuel: false,
      isAdmin: false,
      isReadOnly: true,
      // Lecteur (Read-Only strict) : lecture de tous les modules de l'entreprise, ZERO push autorisé
      allowedCoreTables: new Set([
        'companies',
        'domaines',
        'serres',
        'ouvriers',
        'taches',
        'pointages',
        'affectations',
        'tache_serres',
        'ouvrier_domaine_affectations',
        'recolte_entries',
        'heures_supplementaires',
        'taches_supplementaires',
        'gazoil_config',
        'gazoil_configs',
        'gazoil_mouvements',
      ]),
      allowedCorePushTables: new Set<string>(),
      canSyncPointage: false,
      canSyncReferentiels: false,
      canSyncGazoil: false,
      canSyncRecolte: false,
      canSyncSupplementaires: false,
      canSyncContractuels: false,
      canSyncStock: false,
      canSyncPaiement: false,
      canPullRecolte: true,
      canPullSupplementaires: true,
      canPullContractuels: true,
      canPullStock: true,
      canPullPaiement: true,
    };
  }

  if (user.role === 'caporal') {
    return {
      role: 'caporal',
      isTariqOrContractuel: false,
      isAdmin: false,
      isReadOnly: false,
      // Caporal Récolte : référentiels lecture partagée + récolte
      allowedCoreTables: new Set([
        'companies',
        'domaines',
        'serres',
        'ouvriers',
        'taches',
        'recolte_entries',
      ]),
      allowedCorePushTables: new Set<string>(),
      canSyncPointage: false,
      canSyncReferentiels: false,
      canSyncGazoil: false,
      canSyncRecolte: true,
      canSyncSupplementaires: false,
      canSyncContractuels: false,
      canSyncStock: false,
      canSyncPaiement: false,
      canPullRecolte: true,
      canPullSupplementaires: false,
      canPullContractuels: false,
      canPullStock: false,
      canPullPaiement: false,
    };
  }

  // Administrateur actif
  return {
    role: 'admin',
    isTariqOrContractuel: false,
    isAdmin: true,
    isReadOnly: false,
    allowedCoreTables: new Set([
      'companies',
      'domaines',
      'serres',
      'ouvriers',
      'taches',
      'pointages',
      'affectations',
      'tache_serres',
      'ouvrier_domaine_affectations',
      'recolte_entries',
      'heures_supplementaires',
      'taches_supplementaires',
      'gazoil_config',
      'gazoil_configs',
      'gazoil_mouvements',
    ]),
    allowedCorePushTables: new Set([
      'companies',
      'domaines',
      'serres',
      'ouvriers',
      'taches',
      'pointages',
      'affectations',
      'tache_serres',
      'ouvrier_domaine_affectations',
      'gazoil_config',
      'gazoil_configs',
      'gazoil_mouvements',
    ]),
    canSyncPointage: true,
    canSyncReferentiels: true,
    canSyncGazoil: true,
    canSyncRecolte: true,
    canSyncSupplementaires: true,
    canSyncContractuels: true,
    canSyncStock: true,
    canSyncPaiement: true,
    canPullRecolte: true,
    canPullSupplementaires: true,
    canPullContractuels: true,
    canPullStock: true,
    canPullPaiement: true,
  };
}

export interface GlobalSyncOptions {
  companyId: string;
  user: UserAccount;
  supabaseClient?: any;
  baseUrl?: string;
  accessToken?: string;
  ignoreNavigatorOnline?: boolean;
  skipSessionCheck?: boolean;
  skipAdminBackfill?: boolean;
  force?: boolean;
  dateIso?: string;
}

export interface GlobalSyncReport {
  companyId: string;
  role: string;
  adminBackfillQueued: number;
  pushed: {
    core: number;
    recolte: number;
    heuresSupp: number;
    tachesSupp: number;
    contractuels: number;
    stock: number;
    paiement: number;
  };
  pulled: {
    core: Record<string, number>;
    recolte: number;
    heuresSupp: number;
    tachesSupp: number;
    contractuelsContrats: number;
    contractuelsOuvriers: number;
    contractuelsPointages: number;
    stockProduits: number;
    stockMouvements: number;
    paiementTariffsOk: boolean;
    paiementSnapshots: number;
  };
  pendingCounts: ReturnType<typeof getAllPendingOutboxCounts>;
  conflictsCount: number;
  errors: Array<{ module: string; error: string; classified?: SyncErrorDetail }>;
  syncedAt: string;
}

const inFlightSyncByCompany = new Map<string, Promise<GlobalSyncReport>>();
const queuedFollowUpByMutexKey = new Map<string, GlobalSyncOptions>();

export async function syncBidirectionalAll(options: GlobalSyncOptions): Promise<GlobalSyncReport> {
  const companyId = (options.companyId || options.user?.company_id || '').trim();
  const mutexKey = `${companyId}__${options.user?.id || 'anon'}`;
  const existing = inFlightSyncByCompany.get(mutexKey);
  if (existing) {
    // Si une nouvelle écriture locale ou un sync forcé survient pendant un sync en vol,
    // planifier un seul passage complémentaire juste après la fin du cycle courant.
    if (options.force || Object.values(getAllPendingOutboxCounts()).some((n) => (n || 0) > 0)) {
      queuedFollowUpByMutexKey.set(mutexKey, { ...options, companyId });
    }
    return existing;
  }

  const run = (async () => {
    let lastReport = await executeBidirectionalSync({ ...options, companyId });
    const followUp = queuedFollowUpByMutexKey.get(mutexKey);
    if (followUp) {
      queuedFollowUpByMutexKey.delete(mutexKey);
      lastReport = await executeBidirectionalSync(followUp);
    }
    return lastReport;
  })();

  inFlightSyncByCompany.set(mutexKey, run);
  try {
    return await run;
  } finally {
    inFlightSyncByCompany.delete(mutexKey);
    queuedFollowUpByMutexKey.delete(mutexKey);
  }
}

async function executeBidirectionalSync(options: GlobalSyncOptions): Promise<GlobalSyncReport> {
  const { companyId, user } = options;
  const scope = getPermittedSyncScope(user);
  const errors: Array<{ module: string; error: string; classified?: SyncErrorDetail }> = [];
  const classifiedErrors: SyncErrorDetail[] = [];

  const pushError = (module: string, rawErr: any, table?: string) => {
    const classified =
      rawErr && typeof rawErr === 'object' && rawErr.code && rawErr.recordedAt
        ? (rawErr as SyncErrorDetail)
        : classifySyncError(rawErr, { module, table });
    classifiedErrors.push(classified);
    errors.push({ module, error: classified.message, classified });
  };

  const report: GlobalSyncReport = {
    companyId,
    role: scope.role,
    adminBackfillQueued: 0,
    pushed: {
      core: 0,
      recolte: 0,
      heuresSupp: 0,
      tachesSupp: 0,
      contractuels: 0,
      stock: 0,
      paiement: 0,
    },
    pulled: {
      core: {},
      recolte: 0,
      heuresSupp: 0,
      tachesSupp: 0,
      contractuelsContrats: 0,
      contractuelsOuvriers: 0,
      contractuelsPointages: 0,
      stockProduits: 0,
      stockMouvements: 0,
      paiementTariffsOk: false,
      paiementSnapshots: 0,
    },
    pendingCounts: getAllPendingOutboxCounts(),
    conflictsCount: getSyncConflicts(companyId).length,
    errors,
    syncedAt: new Date().toISOString(),
  };

  if (!companyId || !user) {
    pushError('global', 'Entreprise ou utilisateur manquant.');
    recordSyncOutcome({ errors: classifiedErrors, succeeded: false, syncedAt: report.syncedAt });
    return report;
  }

  if (!options.ignoreNavigatorOnline && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return report;
  }

  setSyncInProgress(true);
  try {
    // 1. Migrer l'éventuelle ancienne file générique vers les outboxes typées
    migrateLegacySyncQueue();

    const sbClient = options.supabaseClient ?? (isSupabaseConfigured ? supabase : null);
    const supaPushAllowedTables = new Set<string>(scope.allowedCorePushTables);
    const skipSessionCheck = options.skipSessionCheck ?? Boolean(options.supabaseClient);

    if (!sbClient) {
      pushError('supabase', {
        code: 'SUPABASE_UNCONFIGURED',
        message: 'Configuration Supabase absente (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).',
      });
    } else if (!skipSessionCheck && sbClient?.auth?.getSession) {
      try {
        const { data: sessionData, error: sessionErr } = await sbClient.auth.getSession();
        if (sessionErr || !sessionData?.session) {
          pushError('auth', {
            code: 'SESSION_MISSING',
            message: sessionErr?.message || 'Session Supabase absente ou expirée.',
          });
        }
      } catch (err: any) {
        pushError('auth', err);
      }
    }

    // 1b. Filet de sécurité Admin : mettre en file OUTBOX les données locales réelles absentes de Supabase
    if (scope.isAdmin && sbClient && !options.skipAdminBackfill) {
      try {
        const backfill = await enqueueUnsyncedLocalEntitiesForAdmin(companyId, sbClient, {
          client: sbClient,
          skipSessionCheck,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
          allowedTables: supaPushAllowedTables,
        });
        report.adminBackfillQueued = backfill.queuedCount;
        for (const e of backfill.errors) {
          pushError(`backfill:${e.table}`, e.error, e.table);
        }
      } catch (err: any) {
        pushError('backfill', err);
      }
    }

    if (options.force) {
      resetAllOutboxBackoffs();
    }

    // 2. PHASE PUSH (STRICTEMENT BLOQUÉE POUR LECTEUR) : vider les outboxes autorisées AVANT toute hydratation distante
    if (!scope.isReadOnly && sbClient && supaPushAllowedTables.size > 0) {
      try {
        const corePush = await syncQueueToSupabase({
          client: sbClient,
          skipSessionCheck,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
          allowedTables: supaPushAllowedTables,
          force: options.force,
        });
        report.pushed.core = corePush.pushedCount;
        for (const e of corePush.errors) {
          pushError(`core:${e.table}`, e.classified || e.error, e.table);
        }
      } catch (err: any) {
        pushError('core_push', err);
      }
    }

    if (!scope.isReadOnly && scope.canSyncRecolte) {
      try {
        const recRes = await syncRecolteWithServer(companyId, {
          accessToken: options.accessToken,
          baseUrl: options.baseUrl,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        });
        report.pushed.recolte = recRes.syncedCount || 0;
        if (recRes.success) {
          report.pulled.recolte = recRes.receivedCount || 0;
        } else if (recRes.error) {
          pushError('recolte', recRes.error, 'recolte_entries');
        }
      } catch (err: any) {
        pushError('recolte', err, 'recolte_entries');
      }
    }

    if (!scope.isReadOnly && scope.canSyncStock) {
      try {
        const stkPush = await flushStockSyncQueue({
          accessToken: options.accessToken,
          companyId,
          baseUrl: options.baseUrl,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        });
        report.pushed.stock = stkPush.syncedCount;
        stkPush.errors.forEach((e) => pushError('stock_push', e, 'stock_mouvements'));
      } catch (err: any) {
        pushError('stock_push', err, 'stock_mouvements');
      }
    }

    if (!scope.isReadOnly && scope.canSyncSupplementaires) {
      try {
        const hPush = await flushHeuresSupplementairesQueue({
          accessToken: options.accessToken,
          companyId,
          baseUrl: options.baseUrl,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        });
        report.pushed.heuresSupp = hPush.syncedCount;
        hPush.errors.forEach((e) => pushError('heures_supp_push', e, 'heures_supplementaires'));

        const tPush = await flushTachesSupplementairesQueue({
          accessToken: options.accessToken,
          companyId,
          baseUrl: options.baseUrl,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        });
        report.pushed.tachesSupp = tPush.syncedCount;
        tPush.errors.forEach((e) => pushError('taches_supp_push', e, 'taches_supplementaires'));
      } catch (err: any) {
        pushError('supplementaires_push', err);
      }
    }

    if (!scope.isReadOnly && scope.canSyncContractuels) {
      try {
        const ctrPush = await flushContractuelsSyncQueue({
          accessToken: options.accessToken,
          companyId,
          baseUrl: options.baseUrl,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        });
        report.pushed.contractuels = ctrPush.syncedCount;
        ctrPush.errors.forEach((e) => pushError('contractuels_push', e, 'contractuels_pointages'));
      } catch (err: any) {
        pushError('contractuels_push', err);
      }
    }

    if (!scope.isReadOnly && scope.canSyncPaiement && sbClient) {
      try {
        const paiPush = await flushPaiementSyncQueue(user, companyId, sbClient, {
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        });
        report.pushed.paiement = paiPush.syncedCount;
        paiPush.errors.forEach((e) => pushError('paiement_push', e, 'paiement_tariffs'));
      } catch (err: any) {
        pushError('paiement_push', err);
      }
    }

    // 3. PHASE PULL : hydrater et fusionner les sources autorisées depuis Supabase / backend
    if (sbClient && scope.allowedCoreTables.size > 0) {
      try {
        const corePull = await pullAllCoreModulesFromSupabase(companyId, {
          client: sbClient,
          skipSessionCheck,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
          allowedTables: scope.allowedCoreTables,
        });
        report.pulled.core = corePull.pulledCounts;
        if (typeof corePull.pulledCounts.recolte_entries === 'number' && !report.pulled.recolte) {
          report.pulled.recolte = corePull.pulledCounts.recolte_entries;
        }
        for (const e of corePull.errors) {
          pushError(`core_pull:${e.table}`, e.classified || e.error, e.table);
        }
      } catch (err: any) {
        pushError('core_pull', err);
      }
    }

    if (scope.canPullSupplementaires) {
      try {
        const [hPull, tPull] = await Promise.all([
          syncAndFetchHeuresSupplementairesServer(
            {},
            {
              accessToken: options.accessToken,
              companyId,
              baseUrl: options.baseUrl,
              ignoreNavigatorOnline: options.ignoreNavigatorOnline,
            }
          ),
          fetchTachesSupplementairesServer(
            {},
            {
              accessToken: options.accessToken,
              companyId,
              baseUrl: options.baseUrl,
              ignoreNavigatorOnline: options.ignoreNavigatorOnline,
            }
          ),
        ]);
        if (hPull.success) {
          report.pulled.heuresSupp = hPull.supplementaires.length;
        } else if (hPull.error) {
          pushError('heures_supp_pull', hPull.error, 'heures_supplementaires');
        }
        if (tPull.success) {
          report.pulled.tachesSupp = tPull.taches_supplementaires.length;
        } else if (tPull.error) {
          pushError('taches_supp_pull', tPull.error, 'taches_supplementaires');
        }
      } catch (err: any) {
        pushError('supplementaires_pull', err);
      }
    }

    if (scope.canPullContractuels) {
      try {
        const reqOpts = {
          accessToken: options.accessToken,
          companyId,
          baseUrl: options.baseUrl,
          ignoreNavigatorOnline: options.ignoreNavigatorOnline,
        };
        const [cRes, oRes, pRes] = await Promise.all([
          getContractuelContrats(undefined, reqOpts),
          getContractuelOuvriers(undefined, reqOpts),
          getContractuelPointages(undefined, reqOpts),
        ]);
        report.pulled.contractuelsContrats = cRes.contrats.length;
        report.pulled.contractuelsOuvriers = oRes.ouvriers.length;
        report.pulled.contractuelsPointages = pRes.pointages.length;
      } catch (err: any) {
        pushError('contractuels_pull', err);
      }
    }

    if (scope.canPullStock) {
      try {
        const reqOpts = {
          accessToken: options.accessToken,
          companyId,
          baseUrl: options.baseUrl,
        };
        const [sRes, mRes] = await Promise.all([
          getStockSynthese(reqOpts),
          getMouvements(undefined, reqOpts),
        ]);
        if (sRes.success) {
          report.pulled.stockProduits = sRes.produits.length;
        } else if (sRes.error) {
          pushError('stock_pull_synthese', sRes.error, 'stock_produits');
        }
        if (mRes.success) {
          report.pulled.stockMouvements = mRes.mouvements.length;
        } else if (mRes.error) {
          pushError('stock_pull_mouvements', mRes.error, 'stock_mouvements');
        }
      } catch (err: any) {
        pushError('stock_pull', err);
      }
    }

    if (scope.canPullPaiement && sbClient) {
      try {
        const targetDate = options.dateIso || getTodayIsoDate();
        const [tarRes, snapRes] = await Promise.all([
          syncLoadPaiementTariffsFromSupabase(companyId, sbClient),
          syncLoadPaiementSnapshotsFromSupabase(companyId, sbClient),
          syncLoadPaiementDayOverridesFromSupabase(companyId, targetDate, sbClient),
        ]);
        report.pulled.paiementTariffsOk = tarRes.ok;
        report.pulled.paiementSnapshots = snapRes.snapshots.length;
      } catch (err: any) {
        pushError('paiement_pull', err);
      }
    }

    report.pendingCounts = getAllPendingOutboxCounts();
    report.conflictsCount = getSyncConflicts(companyId).length;
    report.syncedAt = new Date().toISOString();
    return report;
  } finally {
    setSyncInProgress(false);
    recordSyncOutcome({
      errors: classifiedErrors,
      succeeded: classifiedErrors.length === 0,
      syncedAt: report.syncedAt,
    });
  }
}

/**
 * Hydratation complète d'un nouvel appareil (ou après déconnexion/reconnexion).
 */
export async function hydrateFreshDeviceFromRemote(
  options: GlobalSyncOptions
): Promise<GlobalSyncReport> {
  return syncBidirectionalAll(options);
}

/**
 * Résumé lisible en mémoire/hors ligne des files d'attente et conflits enregistrés.
 */
export function getGlobalPendingSyncSummary(companyId?: string): {
  counts: ReturnType<typeof getAllPendingOutboxCounts>;
  totalPending: number;
  conflicts: SyncConflictRecord[];
} {
  const counts = getAllPendingOutboxCounts();
  const conflicts = getSyncConflicts(companyId);
  const totalPending = Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  return {
    counts,
    totalPending,
    conflicts,
  };
}
