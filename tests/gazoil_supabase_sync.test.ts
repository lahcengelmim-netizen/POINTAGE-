/**
 * Suite de tests multi-appareils : Synchronisation Gazoil <-> Supabase
 * Exécutable avec : npx tsx tests/gazoil_supabase_sync.test.ts
 */

import assert from 'node:assert/strict';

process.env.SKIP_AUTO_START = 'true';
process.env.ALLOW_DEV_TOKENS = 'true';

let activeStore: Record<string, string> = {};
function switchDeviceStorage(store: Record<string, string>) {
  activeStore = store;
}

(globalThis as any).localStorage = {
  getItem: (k: string) => (k in activeStore ? activeStore[k] : null),
  setItem: (k: string, v: string) => {
    activeStore[k] = String(v);
  },
  removeItem: (k: string) => {
    delete activeStore[k];
  },
  clear: () => {
    Object.keys(activeStore).forEach((k) => delete activeStore[k]);
  },
  key: (idx: number) => Object.keys(activeStore)[idx] ?? null,
  get length() {
    return Object.keys(activeStore).length;
  },
};

function setOnlineState(isOnline: boolean) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: isOnline },
    configurable: true,
    writable: true,
  });
}

interface MockSchemaOptions {
  missingTables?: Set<string>;
  allowedColumnsByTable?: Record<string, Set<string>>;
  fkFailCreatedById?: boolean;
  failReads?: Set<string>;
}

function createSchemaAwareMockSupabase(opts: MockSchemaOptions = {}) {
  const tables: Record<string, any[]> = {
    companies: [{ id: 'cie_lahcen_pointeur', nom: 'Lahcen', code: 'LAH', actif: true }],
    domaines: [],
    serres: [],
    ouvriers: [],
    taches: [],
    pointages: [],
    affectations: [],
    tache_serres: [],
    recolte_entries: [],
    heures_supplementaires: [],
    taches_supplementaires: [],
    gazoil_config: [],
    gazoil_configs: [],
    gazoil_mouvements: [],
    ouvrier_domaine_affectations: [],
    paiement_tariffs: [],
    paiement_export_snapshots: [],
    paiement_day_overrides: [],
  };

  const missingTables = opts.missingTables || new Set<string>();
  const failReads = opts.failReads || new Set<string>();

  function clone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v));
  }

  function makeSelectBuilder(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let rangeBounds: { from: number; to: number } | null = null;

    const execute = () => {
      if (missingTables.has(table)) {
        return {
          data: null,
          error: {
            code: 'PGRST205',
            message: `Could not find the table 'public.${table}' in the schema cache`,
          },
        };
      }
      if (failReads.has(table)) {
        return {
          data: null,
          error: { code: '503', message: `Simulated read failure on ${table}` },
        };
      }
      let rows = clone(tables[table] || []).filter((r) => filters.every((fn) => fn(r)));
      if (orderCol) {
        rows.sort((a, b) => {
          const av = a[orderCol!];
          const bv = b[orderCol!];
          if (av === bv) return 0;
          if (av === undefined || av === null) return 1;
          if (bv === undefined || bv === null) return -1;
          return (av < bv ? -1 : 1) * (orderAsc ? 1 : -1);
        });
      }
      if (rangeBounds) {
        rows = rows.slice(rangeBounds.from, rangeBounds.to + 1);
      }
      return { data: rows, error: null };
    };

    const q: any = {
      eq: (col: string, val: any) => {
        filters.push((r) => r?.[col] === val);
        return q;
      },
      order: (col: string, o?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = o?.ascending !== false;
        return q;
      },
      range: (from: number, to: number) => {
        rangeBounds = { from, to };
        return q;
      },
      maybeSingle: () => {
        const r = execute();
        return Promise.resolve({ data: r.data?.[0] || null, error: r.error });
      },
      then: (cb: any, rej?: any) => Promise.resolve(execute()).then(cb, rej),
    };
    return q;
  }

  return {
    tables,
    missingTables,
    failReads,
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'mock_jwt', user: { id: '11111111-1111-4111-8111-111111111111' } } },
        error: null,
      }),
    },
    from: (table: string) => {
      if (!tables[table]) tables[table] = [];
      return {
        select: () => makeSelectBuilder(table),
        upsert: (payload: any, uOpts?: { onConflict?: string }) => {
          const exec = () => {
            if (missingTables.has(table)) {
              return {
                data: null,
                error: {
                  code: 'PGRST205',
                  message: `Could not find the table 'public.${table}' in the schema cache`,
                },
              };
            }
            const rows = Array.isArray(payload) ? payload : [payload];
            const allowedCols = opts.allowedColumnsByTable?.[table];
            for (const row of rows) {
              if (allowedCols) {
                for (const key of Object.keys(row)) {
                  if (!allowedCols.has(key)) {
                    return {
                      data: null,
                      error: {
                        code: 'PGRST204',
                        message: `Could not find the '${key}' column of '${table}' in the schema cache`,
                      },
                    };
                  }
                }
              }
              if (opts.fkFailCreatedById && table === 'gazoil_mouvements' && row.created_by_id) {
                return {
                  data: null,
                  error: {
                    code: '23503',
                    message: 'insert or update on table "gazoil_mouvements" violates foreign key constraint "gazoil_mouvements_created_by_id_fkey"',
                  },
                };
              }
            }

            const conflictCols = (uOpts?.onConflict || 'id')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            for (const row of rows) {
              const idx = tables[table].findIndex((existing) =>
                conflictCols.every((c) => row[c] !== undefined && existing[c] === row[c])
              );
              if (idx >= 0) {
                tables[table][idx] = clone({ ...tables[table][idx], ...row });
              } else {
                tables[table].push(clone(row));
              }
            }
            return { data: clone(payload), error: null };
          };
          return {
            then: (cb: any, rej?: any) => Promise.resolve(exec()).then(cb, rej),
          };
        },
        delete: () => {
          const filters: Array<(r: any) => boolean> = [];
          const exec = () => {
            if (missingTables.has(table)) {
              return {
                error: {
                  code: 'PGRST205',
                  message: `Could not find the table 'public.${table}' in the schema cache`,
                },
              };
            }
            tables[table] = tables[table].filter((r) => !filters.every((fn) => fn(r)));
            return { error: null };
          };
          const builder: any = {
            eq: (col: string, val: any) => {
              filters.push((r) => r?.[col] === val);
              return builder;
            },
            then: (cb: any, rej?: any) => Promise.resolve(exec()).then(cb, rej),
          };
          return builder;
        },
      };
    },
  };
}

async function runTests() {
  const storage = await import('../src/services/storage');
  const syncOutbox = await import('../src/services/syncOutbox');
  const supabaseSync = await import('../src/services/supabaseSync');
  const globalSync = await import('../src/services/globalSyncService');

  const companyId = 'cie_lahcen_pointeur';
  const adminUser = {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'lahcen',
    nom: 'Lahcen (Admin)',
    role: 'admin' as const,
    module_attribue: 'all' as const,
    company_id: companyId,
    actif: true,
    createdAt: '2026-11-01T08:00:00Z',
  };

  setOnlineState(true);

  // ===========================================================================
  // SCENARIO 1 : Supabase n'a que `gazoil_configs` (pas `gazoil_config`) et
  // `gazoil_mouvements` a le schéma minimal de schema.sql (sans `updated_at` ni `commentaire`)
  // ===========================================================================
  supabaseSync.resetSchemaColumnFallbackCacheForTests();
  const mockSb = createSchemaAwareMockSupabase({
    missingTables: new Set(['gazoil_config']),
    allowedColumnsByTable: {
      gazoil_configs: new Set([
        'company_id',
        'stock_initial',
        'initial_set',
        'seuil_alerte',
        'commande_active',
        'notified_below_threshold',
        'updated_at',
      ]),
      gazoil_mouvements: new Set([
        'id',
        'company_id',
        'type',
        'date',
        'quantite',
        'engin_ou_tache',
        'remarque',
        'created_by_id',
        'created_by_nom',
        'timestamp',
        'created_at',
      ]),
    },
    fkFailCreatedById: true,
  });

  const device1: Record<string, string> = {};
  switchDeviceStorage(device1);
  syncOutbox.resetSyncStatusStoreForTests();
  storage.initStorage();
  storage.setActiveCompanyId(companyId);
  storage.setCurrentUser(adminUser);

  storage.setStockInitialGazoil(companyId, 500);
  storage.setSeuilAlerteGazoil(companyId, 30);
  const entreeRes = storage.addGazoilMouvement(companyId, {
    type: 'entree',
    date: '2026-12-05',
    quantite: 100.25,
    remarque: 'Livraison citerne',
  });
  assert.equal(entreeRes.success, true);

  const sortieRes = storage.addGazoilMouvement(companyId, {
    type: 'sortie',
    date: '2026-12-06',
    quantite: 45.5,
    engin_ou_tache: 'Tracteur 1',
    remarque: 'Plein matin',
  });
  assert.equal(sortieRes.success, true);
  assert.ok(sortieRes.mvt?.id);

  // Modification locale avant sync
  const editRes = storage.updateGazoilMouvement(companyId, sortieRes.mvt!.id, {
    type: 'sortie',
    date: '2026-12-06',
    quantite: 40.75,
    engin_ou_tache: 'Tracteur 1',
    remarque: 'Plein rectifié',
  });
  assert.equal(editRes.success, true);

  const cmdRes = storage.lancerCommandeGazoil(companyId, 150, '06/12/2026', '0612345678');
  assert.equal(cmdRes.success, true);

  // Vérifier que les données Gazoil montent vers Supabase malgré `gazoil_config` absent et colonnes optionnelles absentes
  const pushReport = await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
    force: true,
  });

  assert.equal(
    pushReport.errors.filter((e) => e.module.includes('gazoil') || e.module.includes('core')).length,
    0,
    `Aucune erreur gazoil attendue : ${JSON.stringify(pushReport.errors)}`
  );
  assert.equal(pushReport.pendingCounts.gazoil, 0, 'File Gazoil doit être vidée après confirmation');
  assert.equal(mockSb.tables.gazoil_configs.length, 1, 'Config gazoil doit fallback sur gazoil_configs');
  assert.equal(mockSb.tables.gazoil_configs[0].stock_initial, 500);
  assert.equal(mockSb.tables.gazoil_configs[0].seuil_alerte, 30);
  assert.equal(mockSb.tables.gazoil_configs[0].commande_active?.quantite, 150);
  assert.equal(mockSb.tables.gazoil_mouvements.length, 2);

  // Simuler retour PostgreSQL NUMERIC/BIGINT sous forme de strings
  mockSb.tables.gazoil_configs[0].stock_initial = '500.00';
  mockSb.tables.gazoil_configs[0].seuil_alerte = '30.00';
  mockSb.tables.gazoil_mouvements.forEach((m) => {
    m.quantite = String(m.quantite);
    m.timestamp = String(m.timestamp);
  });

  // ===========================================================================
  // SCENARIO 2 : Appareil 2 vierge récupère tout le Gazoil depuis Supabase
  // ===========================================================================
  const device2: Record<string, string> = {};
  switchDeviceStorage(device2);
  syncOutbox.resetSyncStatusStoreForTests();
  storage.initStorage();
  storage.setActiveCompanyId(companyId);
  storage.setCurrentUser(adminUser);

  const d2Pull = await globalSync.hydrateFreshDeviceFromRemote({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
  });
  assert.equal(d2Pull.errors.filter((e) => e.module.includes('gazoil') || e.module.includes('core')).length, 0);

  const d2Status = storage.calculerStockGazoil(companyId);
  assert.equal(d2Status.initialSet, true);
  assert.equal(d2Status.stockInitial, 500);
  assert.equal(d2Status.seuilAlerte, 30);
  assert.equal(d2Status.totalEntrees, 100.25);
  assert.equal(d2Status.totalSorties, 40.75);
  assert.equal(d2Status.stockActuel, 559.5);
  assert.equal(d2Status.commandeActive?.quantite, 150);

  const d2Mvts = storage.getGazoilMouvements(companyId);
  assert.equal(d2Mvts.length, 2);
  assert.equal(d2Mvts.find((m) => m.id === sortieRes.mvt!.id)?.remarque, 'Plein rectifié');

  // ===========================================================================
  // SCENARIO 3 : Modification & suppression sur Appareil 1 -> propagation Appareil 2
  // ===========================================================================
  switchDeviceStorage(device1);
  storage.deleteGazoilMouvement(companyId, sortieRes.mvt!.id);
  const d1DelSync = await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
  });
  assert.equal(d1DelSync.pendingCounts.gazoil, 0);
  assert.equal(mockSb.tables.gazoil_mouvements.length, 1);

  switchDeviceStorage(device2);
  await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
  });
  assert.equal(storage.getGazoilMouvements(companyId).length, 1);
  assert.equal(storage.calculerStockGazoil(companyId).stockActuel, 600.25);

  // Supprimer également le dernier mouvement sur Appareil 1 -> Supabase devient []
  switchDeviceStorage(device1);
  storage.deleteGazoilMouvement(companyId, entreeRes.mvt!.id);
  await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
  });
  assert.equal(mockSb.tables.gazoil_mouvements.length, 0);

  switchDeviceStorage(device2);
  await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
  });
  assert.equal(
    storage.getGazoilMouvements(companyId).length,
    0,
    'Suppression du dernier mouvement doit se propager sur Appareil 2'
  );

  // ===========================================================================
  // SCENARIO 4 : Sécurité locale absolue + Backfill Admin automatique
  // Un appareil 3 a des mouvements historiques jamais poussés ;
  // une réponse vide ou erreur de lecture ne doit JAMAIS les effacer,
  // et le backfill Admin doit les détecter (sans doublon) et les pousser.
  // ===========================================================================
  const device3: Record<string, string> = {};
  switchDeviceStorage(device3);
  syncOutbox.resetSyncStatusStoreForTests();
  storage.initStorage();
  storage.setActiveCompanyId(companyId);
  storage.setCurrentUser(adminUser);

  // Écriture brute historique hors outbox
  device3[storage.STORAGE_KEYS.GAZOIL_CONFIG] = JSON.stringify({
    [companyId]: {
      stockInitial: 800,
      initialSet: true,
      seuilAlerte: 50,
      commandeActive: null,
    },
  });
  device3[storage.STORAGE_KEYS.GAZOIL_MOUVEMENTS] = JSON.stringify([
    {
      id: 'gz_hist_legacy_1',
      company_id: companyId,
      type: 'sortie',
      date: '2026-12-01',
      quantite: 75,
      engin_ou_tache: 'Pompe irrigation',
      timestamp: 1764576000000,
      created_by_id: 'usr_non_uuid_local',
    },
  ]);

  // Même si failReads est activé et skipAdminBackfill=true, les données locales restent intactes
  mockSb.tables.gazoil_configs = [];
  mockSb.failReads.add('gazoil_mouvements');
  await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
    skipAdminBackfill: true,
  });
  mockSb.failReads.delete('gazoil_mouvements');
  assert.equal(storage.getGazoilMouvements(companyId).length, 1);

  // Vérifier que backfill Admin pousse l'historique local vers Supabase (y compris created_by_id non-UUID ignoré)
  const backfillRes = await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
    skipAdminBackfill: false,
  });
  assert.equal(backfillRes.errors.filter((e) => e.module.includes('gazoil')).length, 0);
  assert.equal(mockSb.tables.gazoil_mouvements.length, 1);
  assert.equal(mockSb.tables.gazoil_mouvements[0].id, 'gz_hist_legacy_1');
  assert.equal(mockSb.tables.gazoil_configs.length, 1);
  assert.equal(mockSb.tables.gazoil_configs[0].stock_initial, 800);

  // Vérifier que Appareil 2 voit désormais l'historique backfilled
  switchDeviceStorage(device2);
  await globalSync.syncBidirectionalAll({
    companyId,
    user: adminUser,
    supabaseClient: mockSb as any,
    ignoreNavigatorOnline: true,
    skipSessionCheck: true,
  });
  assert.equal(storage.calculerStockGazoil(companyId).stockActuel, 725);

  console.log('✅ TOUS LES TESTS DE SYNCHRONISATION GAZOIL MULTI-APPAREILS SONT PASSÉS !');
}

runTests().catch((err) => {
  console.error('❌ Échec tests Gazoil Supabase sync:', err);
  process.exit(1);
});
