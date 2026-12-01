/**
 * Suite de tests d'intégration réels : Architecture de sauvegarde & synchronisation globale
 * Exécutable avec : npx tsx tests/globalSyncArchitecture.test.ts
 *
 * Vérifie de bout en bout (sans toucher à la base Supabase de production) :
 * 1. Push & Pull complets multi-modules (Référentiels, Pointage, Gazoil, Récolte, Supp, Contractuels, Stock, Paiement)
 * 2. Outboxes typées isolées & défilement atomique par opId (résistance aux écritures concurrentes)
 * 3. Hydratation complète sur un nouvel appareil (localStorage vide) & suppression des ouvriers démo provisoires
 * 4. Survie aux déconnexions/reconnexions, redémarrage serveur et changement d'URL
 * 5. Résilience aux erreurs transitoires (retryCount++ sans perte ni duplication, idempotence Stock)
 * 6. Protection absolue contre l'écrasement par [] ou erreur réseau/Supabase
 * 7. Résolution déterministe de conflits LWW avec journalisation des versions évincées
 * 8. Cloisonnement strict company_id & RBAC (Admin, Caporal Récolte, Caporal Contractuelles, Tariq)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.SKIP_AUTO_START = 'true';
process.env.ALLOW_DEV_TOKENS = 'true';

// 1. Polyfill localStorage multi-appareils commutable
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

// Sauvegarder ./data/recolte_db.json pour le restaurer strictement en fin de test
const dbFilePath = path.join(process.cwd(), 'data', 'recolte_db.json');
const dbBackupRaw = fs.existsSync(dbFilePath) ? fs.readFileSync(dbFilePath, 'utf-8') : null;

// Mock Supabase complet en mémoire avec pagination range(), filtres, onConflict et injection d'erreurs
function createMockSupabase() {
  const tables: Record<string, any[]> = {
    companies: [
      { id: 'cie_lahcen_pointeur', nom: 'Exploitation Agricole Lahcen Pointeur', code: 'LAH', actif: true },
      { id: 'cie_autre_entreprise', nom: 'Autre Exploitation', code: 'AUT', actif: true },
    ],
    profiles: [],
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
    gazoil_mouvements: [],
    paiement_tariffs: [],
    paiement_export_snapshots: [],
    paiement_day_overrides: [],
  };

  const failWrites = new Set<string>();
  const failReads = new Set<string>();
  const customWriteErrors = new Map<string, { message: string; code: string }>();

  function clone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v));
  }

  function makeSelectBuilder(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let rangeBounds: { from: number; to: number } | null = null;
    let limitCount: number | null = null;

    const execute = () => {
      if (failReads.has(table)) {
        return { data: null, error: { message: `Simulated read failure on ${table}`, code: '503' } };
      }
      let rows = clone(tables[table] || []).filter((r) => filters.every((fn) => fn(r)));
      if (orderCol) {
        rows.sort((a, b) => {
          const av = a[orderCol!];
          const bv = b[orderCol!];
          if (av === bv) return 0;
          if (av === undefined || av === null) return 1;
          if (bv === undefined || bv === null) return -1;
          const cmp = av < bv ? -1 : 1;
          return orderAsc ? cmp : -cmp;
        });
      }
      if (rangeBounds) {
        rows = rows.slice(rangeBounds.from, rangeBounds.to + 1);
      }
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      return { data: rows, error: null };
    };

    const q: any = {
      eq: (col: string, val: any) => {
        filters.push((r) => r?.[col] === val);
        return q;
      },
      neq: (col: string, val: any) => {
        filters.push((r) => r?.[col] !== val);
        return q;
      },
      gte: (col: string, val: any) => {
        filters.push((r) => r?.[col] >= val);
        return q;
      },
      lte: (col: string, val: any) => {
        filters.push((r) => r?.[col] <= val);
        return q;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => Array.isArray(vals) && vals.includes(r?.[col]));
        return q;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return q;
      },
      range: (from: number, to: number) => {
        rangeBounds = { from, to };
        return q;
      },
      limit: (n: number) => {
        limitCount = n;
        return q;
      },
      maybeSingle: () => {
        const res = execute();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
        return Promise.resolve({ data: res.data?.[0] || null, error: null });
      },
      single: () => {
        const res = execute();
        if (res.error) return Promise.resolve({ data: null, error: res.error });
        return Promise.resolve({ data: res.data?.[0] || null, error: null });
      },
      then: (cb: any, rej?: any) => Promise.resolve(execute()).then(cb, rej),
    };
    return q;
  }

  return {
    tables,
    failWrites,
    failReads,
    customWriteErrors,
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'mock_jwt_session', user: { id: 'usr_admin' } } },
        error: null,
      }),
    },
    from: (table: string) => {
      if (!tables[table]) tables[table] = [];
      return {
        select: () => makeSelectBuilder(table),
        upsert: (payload: any, opts?: { onConflict?: string }) => {
          const exec = () => {
            if (customWriteErrors.has(table)) {
              return { data: null, error: customWriteErrors.get(table)! };
            }
            if (failWrites.has(table)) {
              return { data: null, error: { message: `Simulated write error on ${table}`, code: '500' } };
            }
            const rows = Array.isArray(payload) ? payload : [payload];
            const conflictCols = (opts?.onConflict || 'id')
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
            select: () => ({
              single: () => Promise.resolve(exec()),
              maybeSingle: () => Promise.resolve(exec()),
              then: (cb: any, rej?: any) => Promise.resolve(exec()).then(cb, rej),
            }),
            then: (cb: any, rej?: any) => Promise.resolve(exec()).then(cb, rej),
          };
        },
        insert: (payload: any) => {
          const exec = () => {
            if (failWrites.has(table)) {
              return { data: null, error: { message: `Simulated insert error on ${table}`, code: '500' } };
            }
            const rows = Array.isArray(payload) ? payload : [payload];
            for (const row of rows) {
              if (row.id && tables[table].some((e) => e.id === row.id)) {
                return { data: null, error: { message: 'duplicate key value violates unique constraint', code: '23505' } };
              }
              tables[table].push(clone(row));
            }
            return { data: clone(payload), error: null };
          };
          return {
            select: () => ({
              single: () => Promise.resolve(exec()),
              maybeSingle: () => Promise.resolve(exec()),
              then: (cb: any, rej?: any) => Promise.resolve(exec()).then(cb, rej),
            }),
            then: (cb: any, rej?: any) => Promise.resolve(exec()).then(cb, rej),
          };
        },
        delete: () => {
          const filters: Array<(r: any) => boolean> = [];
          const exec = () => {
            if (failWrites.has(table)) {
              return { error: { message: `Simulated delete error on ${table}`, code: '500' } };
            }
            tables[table] = tables[table].filter((r) => !filters.every((fn) => fn(r)));
            return { error: null };
          };
          const builder: any = {
            eq: (col: string, val: any) => {
              filters.push((r) => r?.[col] === val);
              return builder;
            },
            neq: (col: string, val: any) => {
              filters.push((r) => r?.[col] !== val);
              return builder;
            },
            in: (col: string, vals: any[]) => {
              filters.push((r) => Array.isArray(vals) && vals.includes(r?.[col]));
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
  const { app } = await import('../server');
  const storage = await import('../src/services/storage');
  const syncOutbox = await import('../src/services/syncOutbox');
  const supabaseSync = await import('../src/services/supabaseSync');
  const globalSync = await import('../src/services/globalSyncService');
  const paiementExp = await import('../src/utils/paiementExporter');
  const recoveryImporter = await import('../src/utils/recoveryImporter');
  const stockService = await import('../src/services/stockService');
  const contractuelService = await import('../src/services/contractuelService');
  const heuresSuppService = await import('../src/services/heuresSupplementairesService');
  const tachesSuppService = await import('../src/services/tachesSupplementairesService');

  // Démarrer le serveur Express réel sur port éphémère (Instance 1)
  let server1: any = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  let baseUrl = `http://127.0.0.1:${(server1.address() as AddressInfo).port}`;
  let server2: any = null;

  try {
    const mockSupabase = createMockSupabase();
    const companyId = 'cie_lahcen_pointeur';
    const testDate = '2026-11-18';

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

    const tariqUser = {
      id: '22222222-2222-4222-8222-222222222222',
      username: 'tariq',
      nom: 'Tariq (Caporal Contractuelles)',
      role: 'caporal_contractuelles' as const,
      module_attribue: 'contractuelles' as const,
      company_id: companyId,
      actif: true,
      createdAt: '2026-11-01T08:00:00Z',
    };

    const caporalRecolteUser = {
      id: '33333333-3333-4333-8333-333333333333',
      username: 'brahim',
      nom: 'Brahim (Caporal Récolte)',
      role: 'caporal' as const,
      module_attribue: 'recolte' as const,
      company_id: companyId,
      actif: true,
      createdAt: '2026-11-01T08:00:00Z',
    };

    const deviceAStore: Record<string, string> = {};
    switchDeviceStorage(deviceAStore);
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(adminUser);

    // =========================================================================
    // TEST 1 : Saisies hors ligne sur Référentiels, Pointage, Gazoil, Paiement -> Sync Supabase
    // =========================================================================
    setOnlineState(false);

    const domRes = storage.saveDomaine({ id: 'dom_test_1', nom: 'Domaine Test Sync', ordre: 9 });
    assert.ok(domRes.id);

    const serreRes = storage.saveSerre(companyId, {
      id: 'serre_test_999',
      code: 'D2-S999',
      nom: 'Serre Test 999',
      actif: true,
      domaine_id: 'dom_test_1',
    });
    assert.equal(serreRes.success, true);

    const ouvrierRes = storage.saveOuvrier(companyId, {
      id: 'ouv_sync_101',
      numero: 101,
      nom: 'ALAMI RACHID',
      actif: true,
    });
    assert.equal(ouvrierRes.success, true);

    const tacheRes = storage.saveTache(companyId, {
      id: 'tch_sync_cerise',
      nom: 'Récolte Cerise Sync',
      remuneration_mode: 'METRIQUE',
      unite_metrique: 'Caisse',
      tarif_unitaire: 3.8,
      tarif_heure: 11.875,
      actif: true,
    });
    assert.equal(tacheRes.success, true);

    const ptgRes = storage.addPointage(
      companyId,
      'ouv_sync_101',
      testDate,
      'tch_sync_cerise',
      'dom_test_1',
      'serre_test_1',
      'Serre Test 99'
    );
    assert.equal(ptgRes.success, true);

    const tsRes = storage.saveTacheSerreConfig(
      companyId,
      testDate,
      'tch_sync_cerise',
      'dom_test_1',
      ['serre_test_1'],
      ['Serre Test 99']
    );
    assert.ok(tsRes.id);

    storage.setStockInitialGazoil(companyId, 500);
    storage.addGazoilMouvement(companyId, {
      type: 'sortie',
      date: testDate,
      quantite: 45,
      engin_ou_tache: 'Tracteur 1',
      remarque: 'Plein hors ligne',
    });

    const tarConfig = {
      ...paiementExp.createDefaultPaiementTariffs(),
      travailNormalJour: 125,
      version: 4,
      updatedAt: '2026-11-18T10:00:00Z',
    };
    const paiTarQueue = await paiementExp.syncSavePaiementTariffsToSupabase(
      adminUser,
      companyId,
      tarConfig,
      mockSupabase as any
    );
    assert.equal(paiTarQueue.syncedToSupabase, false, 'Hors ligne doit mettre en file PAIEMENT sans mentir');

    const snapshotTest: any = {
      id: 'snap_test_immutable_1',
      companyId,
      dateIso: testDate,
      domaineFilter: 'ALL',
      exportedAt: '2026-11-18T10:05:00Z',
      exportedById: adminUser.id,
      exportedByNom: adminUser.nom,
      filename: `EXPORT_PAIEMENT_TOUS_DOMAINES_${testDate}.xlsx`,
      tariffsSnapshot: tarConfig,
      rows: [
        {
          docId: 'D002_2026-11-18_101-D2_1',
          dateTrava: testDate,
          ouvrierId: '101-D2',
          nomOuvrier: 'ALAMI RACHID',
          DT: 'D002',
          serreId: 'D002S99',
          rubanId: 'Tous les Rubans',
          cultureId: 'TOMATE',
          tacheTypeId: 'Récolte Cerise Sync',
          tache: 'Récolte Cerise Sync',
          uniteMetrique: 'Caisse',
          quantiteMetrique: 25,
          quantite: '',
          heureDeb: '07:00',
          heureFin: '14:00',
          dureeRep: 0,
          dureeTravaillee: 7,
          periodeJo: 'JOURNEE',
          statut: 'BROUILLON',
          equipeId: 'EQ1',
          tarifExcep: 3.8,
          remuneration: 95,
          rowKey: 'rk_101',
          sourceType: 'RECOLTE',
          tacheNomOriginal: 'Récolte Cerise Sync',
          effectiveHours: 7,
          isBlockedMissingVariety: false,
        },
      ],
      totalByWorker: [
        {
          workerKey: 'num_101',
          ouvrierId: '101-D2',
          numeroOuvrier: 101,
          nomOuvrier: 'ALAMI RACHID',
          domaineDT: 'D002',
          taches: ['Récolte Cerise Sync'],
          tarifsAppliques: ['3.8 DH / caisse (Coeff 3.8)'],
          coefficients: ['3.8'],
          totalHeures: 7,
          totalRecolte: 25,
          rowsCount: 1,
          totalDH: 95,
        },
      ],
      grandTotalDH: 95,
      totalOuvriersDistincts: 1,
    };
    await paiementExp.syncSavePaiementSnapshotToSupabase(adminUser, snapshotTest, mockSupabase as any);
    await paiementExp.syncSavePaiementDayOverrideToSupabase(
      adminUser,
      companyId,
      testDate,
      'hours',
      'rk_101',
      { heureDeb: '07:30', heureFin: '16:30', dureeRep: 1 },
      mockSupabase as any
    );

    const beforeOnlineCounts = syncOutbox.getAllPendingOutboxCounts();
    assert.ok(beforeOnlineCounts.referentiels > 0, 'REFERENTIELS outbox doit être non vide');
    assert.ok(beforeOnlineCounts.pointage > 0, 'POINTAGE outbox doit être non vide');
    assert.ok(beforeOnlineCounts.gazoil > 0, 'GAZOIL outbox doit être non vide');
    assert.ok(beforeOnlineCounts.paiement >= 3, 'PAIEMENT outbox doit contenir tarifs, snapshot et override');

    // =========================================================================
    // TEST 2 : Saisies hors ligne API Express (Récolte, Heures/Tâches Supp, Contractuels, Stock Pro avec idempotence)
    // =========================================================================
    storage.addRecolteEntries(
      companyId,
      [
        {
          date: testDate,
          serre_id: 'serre_test_1',
          serre_nom: 'Serre Test 99',
          ouvrier_id: 'ouv_sync_101',
          numero_ouvrier: 101,
          nom_ouvrier: 'ALAMI RACHID',
          caisses: 25,
        },
      ],
      { id: adminUser.id, nom: adminUser.nom }
    );

    syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.SUPPLEMENTAIRES, {
      table: 'heures_supplementaires',
      entityId: 'hsup_off_1',
      action: 'upsert',
      companyId,
      data: {
        ouvrier_id: 'ouv_sync_101',
        numero_ouvrier: 101,
        nom_ouvrier: 'ALAMI RACHID',
        date: testDate,
        mode_calcul: 'heure',
        duree_heures: 2,
        nb_unites: 2,
        tarif_unitaire: 15,
        observation: 'HS hors ligne',
      },
    });

    syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.SUPPLEMENTAIRES, {
      table: 'taches_supplementaires',
      entityId: 'tsup_off_1',
      action: 'upsert',
      companyId,
      data: {
        ouvrier_id: 'ouv_sync_101',
        numero_ouvrier: 101,
        nom_ouvrier: 'ALAMI RACHID',
        date: testDate,
        nom_tache: 'Désherbage Allée',
        quantite: 4,
        unite: 'Lignes',
      },
    });

    syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.CONTRACTUELS, {
      table: 'contractuels_ouvriers',
      entityId: 'ouv_ctr_off_test_1',
      action: 'upsert',
      companyId,
      data: {
        company_id: companyId,
        nom: 'BENSAID',
        prenom: 'Karim',
        nom_complet: 'BENSAID Karim',
        matricule: 'CTR-901',
        domaine_id: 'dom_d2',
        mode_remuneration: 'JOUR',
        prix_convenu: 110,
        unite: 'JOUR',
      },
    });

    // Créer le produit stock au préalable pour disposer d'un produit_id valide
    const createProdRes = await fetch(`${baseUrl}/api/stock/produit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer dev_admin_token',
        'x-company-id': companyId,
      },
      body: JSON.stringify({
        nom: 'Engrais NPK Sync',
        unite: 'SAC',
        seuil_minimum: 5,
        stock_initial: 0,
      }),
    });
    const createProdJson = await createProdRes.json();
    assert.equal(createProdJson.success, true, `Création produit stock préalable réussie: ${JSON.stringify(createProdJson)}`);
    const stockProduitId = createProdJson.produit.id;

    syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.STOCK, {
      table: 'stock_mouvements',
      entityId: 'stk_off_entree_1',
      action: 'upsert',
      companyId,
      data: {
        endpoint: '/api/stock/entree',
        payload: {
          produit_id: stockProduitId,
          produit_nom: 'Engrais NPK Sync',
          unite: 'SAC',
          quantite: 20,
          date: testDate,
          tiers: 'Fournisseur Test',
          idempotencyKey: 'idem_stock_test_unique_1',
        },
      },
    });

    // Reconnexion réseau -> synchronisation bidirectionnelle complète
    setOnlineState(true);
    const syncReport1 = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });

    assert.equal(syncReport1.errors.length, 0, `Aucune erreur attendue au sync complet: ${JSON.stringify(syncReport1.errors)}`);
    const totalPendingAfterSync = Object.values(syncReport1.pendingCounts).reduce((sum, n) => sum + (n || 0), 0);
    assert.equal(totalPendingAfterSync, 0, 'Toutes les outboxes doivent être vidées après confirmation serveur');

    // Vérifier la persistance réelle dans MockSupabase
    assert.ok(mockSupabase.tables.domaines.some((d) => d.id === 'dom_test_1'), 'Domaine synchronisé vers Supabase');
    assert.ok(mockSupabase.tables.ouvriers.some((o) => o.id === 'ouv_sync_101'), 'Ouvrier synchronisé vers Supabase');
    assert.ok(mockSupabase.tables.pointages.some((p) => p.ouvrier_id === 'ouv_sync_101'), 'Pointage synchronisé vers Supabase');
    assert.ok(mockSupabase.tables.gazoil_mouvements.length >= 1, 'Mouvement gazoil synchronisé vers Supabase');
    assert.equal(mockSupabase.tables.paiement_tariffs[0]?.travail_normal_jour, 125, 'Tarifs Admin synchronisés');
    assert.equal(mockSupabase.tables.paiement_export_snapshots[0]?.id, 'snap_test_immutable_1', 'Snapshot figé synchronisé');
    assert.equal(mockSupabase.tables.paiement_day_overrides.length, 1, 'Override horaire synchronisé');

    // Vérifier idempotence Stock Pro : renvoyer exactement la même clé idempotence ne doit PAS doubler la quantité (20 reste 20)
    syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.STOCK, {
      table: 'stock_mouvements',
      entityId: 'stk_off_entree_dup',
      action: 'upsert',
      companyId,
      data: {
        endpoint: '/api/stock/entree',
        payload: {
          produit_id: stockProduitId,
          produit_nom: 'Engrais NPK Sync',
          unite: 'SAC',
          quantite: 20,
          date: testDate,
          tiers: 'Fournisseur Test',
          idempotencyKey: 'idem_stock_test_unique_1',
        },
      },
    });
    const syncIdemReport = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(syncIdemReport.pendingCounts.stock, 0);
    const stockCheckRes = await fetch(`${baseUrl}/api/stock`, {
      headers: { Authorization: 'Bearer dev_admin_token', 'x-company-id': companyId },
    });
    const stockJson = await stockCheckRes.json();
    const npkProd = (stockJson.produits || []).find(
      (p: any) => (p.produit?.nom || p.nom) === 'ENGRAIS NPK SYNC'
    );
    assert.ok(npkProd, 'Produit stock présent sur serveur');
    assert.equal(npkProd.stock_actuel, 20, 'IdempotencyKey doit empêcher la double incrémentation du stock');

    // =========================================================================
    // TEST 3 : Résistance du défilement atomique aux écritures concurrentes en cours de vol
    // =========================================================================
    const opA = syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.RECOLTE, {
      table: 'recolte_entries',
      entityId: 'rec_conc_a',
      action: 'upsert',
      companyId,
      data: { id: 'rec_conc_a' },
    });
    const batchSnapshot = syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.RECOLTE);
    // Écriture concurrente pendant que batchSnapshot est traité
    const opB = syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.RECOLTE, {
      table: 'recolte_entries',
      entityId: 'rec_conc_b',
      action: 'upsert',
      companyId,
      data: { id: 'rec_conc_b' },
    });
    syncOutbox.dequeueOutboxOpsById(syncOutbox.OUTBOX_KEYS.RECOLTE, batchSnapshot.map((o) => o.opId));
    const remainingConcurrent = syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.RECOLTE);
    assert.equal(remainingConcurrent.length, 1, 'L écriture concurrente ne doit pas être effacée par le défilement du lot');
    assert.equal(remainingConcurrent[0].opId, opB.opId);
    assert.notEqual(opA.opId, opB.opId);
    syncOutbox.dequeueOutboxOpsById(syncOutbox.OUTBOX_KEYS.RECOLTE, [opB.opId]);

    // =========================================================================
    // TEST 4 : Hydratation complète sur un NOUVEL APPAREIL (Device B avec localStorage vierge)
    //          + Purge automatique des ouvriers démo provisoires dès présence de vrais ouvriers
    // =========================================================================
    const deviceBStore: Record<string, string> = {};
    switchDeviceStorage(deviceBStore);
    // Simuler un appareil neuf contenant uniquement les ouvriers démo provisoires via initStorage() avant hydratation
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(adminUser);

    const hydrateReport = await globalSync.hydrateFreshDeviceFromRemote({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(hydrateReport.errors.length, 0, `Hydratation Device B sans erreur: ${JSON.stringify(hydrateReport.errors)}`);

    const bOuvriers = storage.getOuvriers(companyId);
    assert.ok(bOuvriers.some((o) => o.id === 'ouv_sync_101' && o.nom === 'ALAMI RACHID'), 'Ouvrier réel restauré sur Appareil B');
    assert.ok(!bOuvriers.some((o) => o.id === 'ouv_1' && o.nom === 'Mohammed Amine'), 'Ouvrier démo provisoire écarté');
    assert.ok(storage.getPointages(companyId, testDate).some((p) => p.ouvrier_id === 'ouv_sync_101'), 'Pointage matin restauré');
    assert.ok(storage.getHeuresSupplementaires(companyId, testDate).some((h) => h.numero_ouvrier === 101), 'Heures supp restaurées');
    assert.ok(
      storage.getTachesSupplementaires(companyId, testDate).some((t) => (t.nom_tache || '').toUpperCase() === 'DÉSHERBAGE ALLÉE'),
      'Tâches supp restaurées'
    );
    assert.equal(storage.calculerStockGazoil(companyId).stockActuel, 455, 'Calcul Gazoil 500 - 45 = 455L restauré sur Appareil B');
    assert.equal(paiementExp.loadPaiementTariffs(companyId).travailNormalJour, 125, 'Tarifs Paiement restaurés sur Appareil B');
    assert.equal(paiementExp.loadPaiementExportHistory(companyId).length, 1, 'Historique snapshot figé restauré sur Appareil B');
    assert.equal(paiementExp.loadHoursOverridesForDate(companyId, testDate).rk_101?.heureDeb, '07:30', 'Overrides horaires restaurés sur Appareil B');

    // =========================================================================
    // TEST 5 : Survie à déconnexion/reconnexion, redémarrage serveur & changement d'URL Cloud Run
    // =========================================================================
    setOnlineState(false);
    const offlineOuvRes = storage.saveOuvrier(companyId, {
      id: 'ouv_before_logout',
      numero: 102,
      nom: 'IDRISSI SALMA',
      actif: true,
    });
    assert.equal(offlineOuvRes.success, true);
    storage.logoutUser(); // Déconnexion locale

    // Vérifier que la file hors ligne n'est PAS supprimée au logout
    assert.ok(syncOutbox.getAllPendingOutboxCounts().referentiels > 0, 'La file outbox survit au logout');

    // Fermer server1 et redémarrer server2 sur un nouveau port (simule redéploiement / nouvelle URL Cloud Run)
    await new Promise<void>((resolve) => server1.close(() => resolve()));
    server1 = null;
    server2 = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}`;
    assert.notEqual(baseUrl, baseUrl2);

    // Reconnexion avec session & nouvelle URL
    storage.setCurrentUser(adminUser);
    setOnlineState(true);
    const syncAfterRestart = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(syncAfterRestart.errors.length, 0);
    assert.ok(mockSupabase.tables.ouvriers.some((o) => o.id === 'ouv_before_logout'), 'Donnée saisie avant logout poussée après reconnexion & changement URL');

    // =========================================================================
    // TEST 6 : Résilience aux pannes temporaires (retryCount++ sans perte ni écrasement)
    // =========================================================================
    mockSupabase.failWrites.add('pointages');
    storage.addPointage(companyId, 'ouv_before_logout', testDate, 'tch_sync_cerise', 'dom_test_1');

    const failedRun = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.ok(failedRun.errors.length >= 1, 'L erreur Supabase doit remonter explicitement');
    const queuedAfterFail = syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE);
    assert.equal(queuedAfterFail.length, 1, 'Opération en échec reste en file d attente');
    assert.ok((queuedAfterFail[0].retryCount || 0) >= 1, 'retryCount incrémenté');

    mockSupabase.failWrites.delete('pointages');
    const recoveredRun = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(recoveredRun.errors.length, 0);
    assert.equal(syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE).length, 0, 'Opération dépilée uniquement après confirmation');

    // =========================================================================
    // TEST 7 : Jamais de remise à zéro [] en cas d'erreur de lecture ou réponse distante vide
    // =========================================================================
    const countBeforeError = storage.getOuvriers(companyId).length;
    assert.ok(countBeforeError >= 2);
    mockSupabase.failReads.add('ouvriers');
    await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    mockSupabase.failReads.delete('ouvriers');
    assert.equal(storage.getOuvriers(companyId).length, countBeforeError, 'Erreur de lecture ne doit jamais vider les données locales');

    storage.reconcileOuvriersFromRemote(companyId, []);
    assert.equal(storage.getOuvriers(companyId).length, countBeforeError, 'Réponse vide [] ne doit jamais effacer des ouvriers non vides');

    // =========================================================================
    // TEST 8 : Conflit LWW déterministe + Journalisation des versions dans CONFLICTS
    // =========================================================================
    storage.saveOuvrier(companyId, {
      id: 'ouv_conflict_1',
      numero: 109,
      nom: 'LOCAL PLUS ANCIEN',
      actif: true,
      updated_at: '2026-11-18T11:00:00Z',
    });
    storage.reconcileOuvriersFromRemote(companyId, [
      {
        id: 'ouv_conflict_1',
        company_id: companyId,
        numero: 109,
        nom: 'DISTANT PLUS RECENT',
        actif: true,
        createdAt: '2026-11-18T11:05:00Z',
        updated_at: '2026-11-18T11:05:00Z',
      },
    ]);
    const winner = storage.getOuvriers(companyId).find((o) => o.id === 'ouv_conflict_1');
    assert.equal(winner?.nom, 'DISTANT PLUS RECENT', 'La version horodatée la plus récente doit gagner');
    const conflicts = syncOutbox.getSyncConflicts(companyId);
    assert.ok(
      conflicts.some((c) => c.table === 'ouvriers' && c.entityId === 'ouv_conflict_1' && c.resolvedWinner === 'remote'),
      'La version locale évincée doit être tracée dans le journal des conflits'
    );

    // =========================================================================
    // TEST 9 : Isolation stricte company_id & RBAC (Admin / Caporal Récolte / Tariq Contractuelles)
    // =========================================================================
    const scopeTariq = globalSync.getPermittedSyncScope(tariqUser);
    assert.equal(scopeTariq.isTariqOrContractuel, true);
    assert.equal(scopeTariq.canSyncPointage, false);
    assert.equal(scopeTariq.canSyncRecolte, false);
    assert.equal(scopeTariq.canSyncStock, false);
    assert.equal(scopeTariq.canSyncPaiement, false);
    assert.equal(scopeTariq.canSyncContractuels, true);
    assert.ok(scopeTariq.allowedCoreTables.has('serres'));
    assert.ok(!scopeTariq.allowedCoreTables.has('pointages'));

    const scopeCaporal = globalSync.getPermittedSyncScope(caporalRecolteUser);
    assert.equal(scopeCaporal.canSyncRecolte, true);
    assert.equal(scopeCaporal.canSyncSupplementaires, false);
    assert.equal(scopeCaporal.canPullSupplementaires, false);
    assert.equal(scopeCaporal.canSyncContractuels, false);
    assert.equal(scopeCaporal.canSyncPaiement, false);
    assert.equal(scopeCaporal.canSyncStock, false);

    // Vérifier que Tariq ne reçoit JAMAIS pointages/ouvriers/recoltes sur un appareil neuf
    const deviceTariqStore: Record<string, string> = {};
    switchDeviceStorage(deviceTariqStore);
    storage.setCurrentUser(tariqUser);
    storage.setActiveCompanyId(companyId);
    const tariqReport = await globalSync.syncBidirectionalAll({
      companyId,
      user: tariqUser,
      supabaseClient: mockSupabase as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_contractuel_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(tariqReport.pulled.core.pointages, undefined, 'Tariq ne doit jamais tirer pointages');
    assert.equal(tariqReport.pulled.paiementSnapshots, 0, 'Tariq ne doit jamais tirer snapshots paiement');

    // Rejet cross-tenant sur API Express
    const crossTenantRes = await fetch(`${baseUrl2}/api/stock`, {
      headers: { Authorization: 'Bearer dev_admin_token', 'x-company-id': 'cie_autre_entreprise' },
    });
    assert.equal(crossTenantRes.status, 400, 'Violation de cloisonnement x-company-id rejetée');

    // Caporal Récolte bloqué sur Contractuelles (HTTP 403)
    const caporalCtrRes = await fetch(`${baseUrl2}/api/contractuels/pointages`, {
      headers: { Authorization: 'Bearer dev_caporal_token', 'x-company-id': companyId },
    });
    assert.equal(caporalCtrRes.status, 403, 'Caporal Récolte bloqué sur Contractuelles');

    // =========================================================================
    // TEST 10 : Ordre strict FK Parents -> Enfants lors du tri Outbox
    // =========================================================================
    const mixedOps: Parameters<typeof supabaseSync.sortOutboxOpsByFkOrder>[0] = [
      {
        opId: 'op_child_ptg',
        table: 'pointages',
        action: 'upsert',
        companyId,
        entityId: 'ptg_fk_1',
        updatedAt: 1000,
        data: { id: 'ptg_fk_1', company_id: companyId },
        createdAt: 1000,
        retryCount: 0,
      },
      {
        opId: 'op_child_aff',
        table: 'affectations',
        action: 'upsert',
        companyId,
        entityId: 'aff_fk_1',
        updatedAt: 1001,
        data: { id: 'aff_fk_1', company_id: companyId },
        createdAt: 1001,
        retryCount: 0,
      },
      {
        opId: 'op_parent_dom',
        table: 'domaines',
        action: 'upsert',
        companyId,
        entityId: 'dom_fk_1',
        updatedAt: 1002,
        data: { id: 'dom_fk_1', company_id: companyId },
        createdAt: 1002,
        retryCount: 0,
      },
      {
        opId: 'op_parent_ouv',
        table: 'ouvriers',
        action: 'upsert',
        companyId,
        entityId: 'ouv_fk_1',
        updatedAt: 1003,
        data: { id: 'ouv_fk_1', company_id: companyId },
        createdAt: 1003,
        retryCount: 0,
      },
      {
        opId: 'op_parent_cie',
        table: 'companies',
        action: 'upsert',
        companyId,
        entityId: companyId,
        updatedAt: 1004,
        data: { id: companyId },
        createdAt: 1004,
        retryCount: 0,
      },
    ];
    const sortedOps = supabaseSync.sortOutboxOpsByFkOrder(mixedOps);
    assert.deepEqual(
      sortedOps.map((o) => o.table),
      ['companies', 'domaines', 'ouvriers', 'affectations', 'pointages'],
      'Ordre FK strict : companies -> domaines -> ouvriers -> affectations -> pointages'
    );

    // =========================================================================
    // TEST 11 : Erreurs classifiées (23503, 23505, 42501) & vérité d'état UI
    // =========================================================================
    const err23503 = syncOutbox.classifySyncError(
      { code: '23503', message: 'violates foreign key constraint' },
      { table: 'pointages', entityId: 'ptg_err' }
    );
    const err23505 = syncOutbox.classifySyncError(
      { code: '23505', message: 'duplicate key value violates unique constraint' },
      { table: 'ouvriers', entityId: 'ouv_dup' }
    );
    const err42501 = syncOutbox.classifySyncError(
      { code: '42501', message: 'new row violates row-level security policy' },
      { table: 'recolte_entries', entityId: 'rec_rls' }
    );
    assert.equal(err23503.code, 'FK_VIOLATION_23503');
    assert.equal(err23505.code, 'DUPLICATE_23505');
    assert.equal(err42501.code, 'RLS_FORBIDDEN_42501');

    const deviceErrStore: Record<string, string> = {};
    switchDeviceStorage(deviceErrStore);
    syncOutbox.resetSyncStatusStoreForTests();
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(adminUser);

    const ouvErrSave = storage.saveOuvrier(companyId, {
      id: 'ouv_err_1',
      numero: 901,
      nom: 'OUVRIER TEST ERREUR',
      actif: true,
    });
    assert.equal(ouvErrSave.success, true);

    mockSupabase.customWriteErrors.set('pointages', {
      code: '23503',
      message: 'insert or update on table "pointages" violates foreign key constraint',
    });
    const ptgErrRes = storage.addPointage(companyId, 'ouv_err_1', testDate, null, 'dom_d2');
    assert.equal(ptgErrRes.success, true);

    const errRun = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabase as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    mockSupabase.customWriteErrors.delete('pointages');
    assert.ok(errRun.errors.length >= 1);
    const errSnap = syncOutbox.getSyncStatusSnapshot();
    assert.notEqual(errSnap.summaryStatus, 'SYNCED', 'Ne doit JAMAIS afficher SYNCED si une erreur existe');
    assert.equal(errSnap.summaryStatus, 'ERROR');
    assert.ok(errSnap.failedCount >= 1);
    assert.ok(errSnap.errors.some((e) => e.code === 'FK_VIOLATION_23503'));

    // =========================================================================
    // TEST 12 : Backfill Admin local (65 ouvriers réels + tâches, sans démos ouv_1..15)
    //           + Visibilité partagée immédiate sur appareil Caporal
    // =========================================================================
    const deviceBackfillStore: Record<string, string> = {};
    switchDeviceStorage(deviceBackfillStore);
    syncOutbox.resetSyncStatusStoreForTests();
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(adminUser);

    // Remplir directement le cache local sans passer par enqueueOutboxOp pour simuler
    // les données historiques déjà présentes uniquement dans localStorage sur le téléphone Admin.
    const rawWorkers65 = Array.from({ length: 65 }, (_, i) => ({
      id: `ouv_real_backfill_${i + 1}`,
      company_id: companyId,
      numero: 200 + i + 1,
      nom: `OUVRIER BACKFILL ${i + 1}`,
      actif: true,
      createdAt: '2026-11-10T08:00:00Z',
      updated_at: '2026-11-10T08:00:00Z',
    }));
    // Inclure un ouvrier démo provisoire pour vérifier son exclusion du backfill
    rawWorkers65.push({
      id: 'ouv_1',
      company_id: companyId,
      numero: 1,
      nom: 'Mohammed Amine',
      actif: true,
      createdAt: '2026-11-10T08:00:00Z',
      updated_at: '2026-11-10T08:00:00Z',
    });
    deviceBackfillStore[storage.STORAGE_KEYS.OUVRIERS] = JSON.stringify(rawWorkers65);
    deviceBackfillStore[storage.STORAGE_KEYS.TACHES] = JSON.stringify([
      {
        id: 'tch_backfill_1',
        company_id: companyId,
        nom: 'PALISSAGE BACKFILL',
        remuneration_mode: 'NORMAL',
        tarif_heure: 11.875,
        actif: true,
        updated_at: '2026-11-10T08:00:00Z',
      },
    ]);

    const mockSupabaseBackfill = createMockSupabase();
    // Ajouter aussi une récolte créée par Admin pour vérifier qu'un Caporal la voit bien
    mockSupabaseBackfill.tables.recolte_entries.push({
      id: 'rec_admin_shared_1',
      company_id: companyId,
      date: testDate,
      ouvrier_id: 'ouv_real_backfill_1',
      nom_ouvrier: 'OUVRIER BACKFILL 1',
      numero_ouvrier: 201,
      serre_id: 'serre_test_999',
      serre_nom: 'SERRE 999',
      domaine_id: 'dom_d2',
      caisses: 48,
      created_by_id: adminUser.id,
      created_by_nom: adminUser.nom,
      created_at: '2026-11-18T10:00:00Z',
      updated_at: '2026-11-18T10:00:00Z',
    });

    const backfillSync = await globalSync.syncBidirectionalAll({
      companyId,
      user: adminUser,
      supabaseClient: mockSupabaseBackfill as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(backfillSync.errors.length, 0);
    assert.equal(
      mockSupabaseBackfill.tables.ouvriers.filter((o) => String(o.id).startsWith('ouv_real_backfill_')).length,
      65,
      'Les 65 ouvriers réels locaux non encore synchronisés doivent être poussés automatiquement vers Supabase'
    );
    assert.ok(
      !mockSupabaseBackfill.tables.ouvriers.some((o) => o.id === 'ouv_1' && o.nom === 'Mohammed Amine'),
      'Les ouvriers démo provisoires ne doivent pas être backfilled'
    );
    assert.ok(
      mockSupabaseBackfill.tables.taches.some((t) => t.id === 'tch_backfill_1'),
      'La tâche locale non synchronisée doit être backfilled'
    );

    // Appareil Caporal vierge tire les 65 ouvriers + tâches + toutes les récoltes de l'entreprise
    const deviceCaporalSharedStore: Record<string, string> = {};
    switchDeviceStorage(deviceCaporalSharedStore);
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(caporalRecolteUser);

    const caporalPullReport = await globalSync.syncBidirectionalAll({
      companyId,
      user: caporalRecolteUser,
      supabaseClient: mockSupabaseBackfill as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_caporal_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      dateIso: testDate,
    });
    assert.equal(caporalPullReport.errors.length, 0);
    const caporalWorkers = storage.getOuvriers(companyId);
    assert.equal(
      caporalWorkers.filter((o) => String(o.id).startsWith('ouv_real_backfill_')).length,
      65,
      'Le Caporal sur un autre téléphone doit voir exactement les 65 ouvriers enregistrés par Admin'
    );
    assert.ok(
      storage.getTaches(companyId).some((t) => t.id === 'tch_backfill_1'),
      'Le Caporal doit voir les tâches partagées de l entreprise'
    );
    assert.ok(
      storage.getRecoltes(companyId).some((r) => r.id === 'rec_admin_shared_1' && r.caisses === 48),
      'Le Caporal doit voir toutes les récoltes de son entreprise (sans filtre created_by_id)'
    );

    // =========================================================================
    // TEST 13 : Importateur de Récupération Vérifié (Dry-Run + LWW + Collisions + Push FK)
    // =========================================================================
    const deviceRecoveryStore: Record<string, string> = {};
    switchDeviceStorage(deviceRecoveryStore);
    syncOutbox.resetSyncStatusStoreForTests();
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(adminUser);

    // Pré-remplir un ouvrier local plus récent (LWW doit le protéger) et un autre avec numéro en collision
    storage.saveOuvrier(companyId, {
      id: 'ouv_lww_protected',
      numero: 401,
      nom: 'VERSION LOCALE PLUS RECENTE',
      actif: true,
      updated_at: '2026-11-20T12:00:00Z',
    });
    storage.saveOuvrier(companyId, {
      id: 'ouv_existing_num402',
      numero: 402,
      nom: 'OUVRIER EXISTANT NUM 402',
      actif: true,
      updated_at: '2026-11-18T08:00:00Z',
    });

    const mockSupabaseRecovery = createMockSupabase();
    const syntheticIntegralPayload = {
      format: 'LAHCEN_POINTEUR_SECURE_RECOVERY_V1',
      exportedAt: '2026-11-19T15:00:00Z',
      localStorage_raw: {
        [storage.STORAGE_KEYS.OUVRIERS]: JSON.stringify([
          {
            id: 'ouv_recov_uuid_500',
            company_id: companyId,
            numero: 500,
            nom: 'OUVRIER RECUPERE EXACT',
            actif: true,
            updated_at: '2026-11-19T14:00:00Z',
          },
          {
            id: 'ouv_lww_protected',
            company_id: companyId,
            numero: 401,
            nom: 'ANCIENNE VERSION FICHIER',
            actif: true,
            updated_at: '2026-11-18T10:00:00Z',
          },
          {
            id: 'ouv_collision_other_id',
            company_id: companyId,
            numero: 402,
            nom: 'DOUBLON NUMERO 402',
            actif: true,
            updated_at: '2026-11-19T14:00:00Z',
          },
          {
            id: 'ouv_foreign_company',
            company_id: 'cie_autre_entreprise',
            numero: 999,
            nom: 'ETRANGER EXCLU',
            actif: true,
          },
        ]),
        [storage.STORAGE_KEYS.GAZOIL_CONFIG]: JSON.stringify({
          [companyId]: {
            stockInitial: 12,
            initialSet: true,
            seuilAlerte: 50,
            updated_at: '2026-11-19T14:00:00Z',
          },
        }),
        [storage.STORAGE_KEYS.GAZOIL_MOUVEMENTS]: JSON.stringify([
          {
            id: 'gaz_recov_entree_1',
            company_id: companyId,
            date: '2026-11-19',
            type: 'entree',
            quantite: 1260,
            updated_at: '2026-11-19T14:00:00Z',
          },
          {
            id: 'gaz_recov_sortie_1',
            company_id: companyId,
            date: '2026-11-19',
            type: 'sortie',
            quantite: 1212,
            updated_at: '2026-11-19T14:05:00Z',
          },
        ]),
      },
    };
    const syntheticJson = JSON.stringify(syntheticIntegralPayload);

    const dryRun = await recoveryImporter.analyzeRecoveryImport(syntheticJson, companyId, {
      supabaseClient: mockSupabaseRecovery as any,
    });
    assert.equal(dryRun.valid, true);
    assert.equal(dryRun.format, 'INTEGRAL_LOCALSTORAGE_RAW');
    assert.ok(dryRun.crossCompanyExcludedCount >= 1, 'Les données étrangères doivent être exclues');
    assert.ok(dryRun.totals.skippedLww >= 1, 'L enregistrement plus récent doit être protégé par LWW');
    assert.ok(dryRun.totals.collisions >= 1, 'La collision de numéro ouvrier 402 doit être détectée');

    const execReport = await recoveryImporter.executeVerifiedRecoveryImport(syntheticJson, companyId, {
      user: adminUser,
      supabaseClient: mockSupabaseRecovery as any,
      baseUrl: baseUrl2,
      accessToken: 'dev_admin_token',
      ignoreNavigatorOnline: true,
      skipSessionCheck: true,
      runSync: true,
    });
    assert.equal(execReport.success, true);
    const recoveredWorkers = storage.getOuvriers(companyId);
    assert.ok(
      recoveredWorkers.some((o) => o.id === 'ouv_recov_uuid_500' && o.numero === 500),
      'UUID et numéro exact préservés après import'
    );
    assert.equal(
      recoveredWorkers.find((o) => o.id === 'ouv_lww_protected')?.nom,
      'VERSION LOCALE PLUS RECENTE',
      'LWW empêche l écrasement par une version plus ancienne du fichier'
    );
    assert.ok(
      !recoveredWorkers.some((o) => o.id === 'ouv_collision_other_id'),
      'Aucune collision de numéro ne doit écraser ou dupliquer sans résolution'
    );
    assert.equal(storage.calculerStockGazoil(companyId).stockActuel, 12 + 1260 - 1212, 'Quantités Gazoil exactes préservées (60 L)');
    assert.ok(
      mockSupabaseRecovery.tables.ouvriers.some((o) => o.id === 'ouv_recov_uuid_500'),
      'Données restaurées poussées dans Supabase'
    );

    // =========================================================================
    // TEST 14 : Rôle LECTEUR (Mahdi) — Consultation globale + Zéro écriture (Local + Serveur + Recovery)
    // =========================================================================
    const lecteurUser = {
      id: 'c7b0991c-7f2d-4021-ad90-10b741365b1e',
      username: 'mahdi@lecture.com',
      nom: 'Mahdi (Lecteur)',
      role: 'lecteur' as const,
      module_attribue: 'all' as const,
      company_id: companyId,
      actif: true,
      createdAt: '2026-11-18T08:00:00Z',
    };

    const scopeLecteur = globalSync.getPermittedSyncScope(lecteurUser);
    assert.equal(scopeLecteur.isReadOnly, true);
    assert.equal(scopeLecteur.canPullRecolte, true);
    assert.equal(scopeLecteur.canPullStock, true);
    assert.equal(scopeLecteur.canPullSupplementaires, true);
    assert.equal(scopeLecteur.canPullContractuels, true);
    assert.equal(scopeLecteur.canPullPaiement, true);
    assert.equal(scopeLecteur.allowedCorePushTables.size, 0, 'Lecteur ne doit avoir aucune table en écriture');
    assert.equal(scopeLecteur.canSyncPointage, false);
    assert.equal(scopeLecteur.canSyncReferentiels, false);
    assert.equal(scopeLecteur.canSyncGazoil, false);
    assert.equal(scopeLecteur.canSyncRecolte, false);
    assert.equal(scopeLecteur.canSyncSupplementaires, false);
    assert.equal(scopeLecteur.canSyncContractuels, false);
    assert.equal(scopeLecteur.canSyncStock, false);
    assert.equal(scopeLecteur.canSyncPaiement, false);

    const deviceLecteurStore: Record<string, string> = {};
    switchDeviceStorage(deviceLecteurStore);
    syncOutbox.resetSyncStatusStoreForTests();
    storage.initStorage();
    storage.setActiveCompanyId(companyId);
    storage.setCurrentUser(lecteurUser);

    // Vider d'abord la queue éventuellement créée par initStorage avant de fixer lecteur
    syncOutbox.dequeueOutboxOpsById(
      syncOutbox.OUTBOX_KEYS.REFERENTIELS,
      syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.REFERENTIELS).map((o) => o.opId)
    );
    assert.equal(syncOutbox.getTotalPendingOutboxCount(), 0);

    // 14a. Blocage de toutes les mutations locales + services métier
    const ouvLecteurRes = storage.saveOuvrier(companyId, { numero: 888, nom: 'INTERDIT', actif: true });
    assert.equal(ouvLecteurRes.success, false, 'Lecteur bloqué sur saveOuvrier');

    const ptgLecteurRes = storage.addPointage(companyId, 'ouv_1', testDate, 'tch_1', 'dom_d2');
    assert.equal(ptgLecteurRes.success, false, 'Lecteur bloqué sur addPointage');

    const recLecteurRes = storage.addRecolteEntries(
      companyId,
      [
        {
          date: testDate,
          ouvrier_id: 'ouv_1',
          nom_ouvrier: 'X',
          numero_ouvrier: 1,
          serre_id: 's1',
          serre_nom: 'Serre 1',
          caisses: 10,
        },
      ],
      { id: lecteurUser.id, nom: lecteurUser.nom }
    );
    assert.equal(recLecteurRes.success, false, 'Lecteur bloqué sur addRecolteEntries');

    const gazLecteurRes = storage.addGazoilMouvement(companyId, {
      date: testDate,
      type: 'entree',
      quantite: 100,
    });
    assert.equal(gazLecteurRes.success, false, 'Lecteur bloqué sur addGazoilMouvement');

    const stockLecteurRes = await stockService.createProduit('ENGRAIS INTERDIT', 'KG', 5, 10);
    assert.equal(stockLecteurRes.success, false, 'Lecteur bloqué sur stockService.createProduit');

    const ctrLecteurRes = await contractuelService.saveContractuelContrat({
      company_id: companyId,
      designation: 'CONTRAT INTERDIT',
      prix_unitaire: 100,
      unite: 'JOUR',
      mode_remuneration: 'JOUR',
    });
    assert.equal(ctrLecteurRes.success, false, 'Lecteur bloqué sur contractuelService.saveContractuelContrat');

    const hrsLecteurRes = await heuresSuppService.createHeureSupplementaireServer({
      ouvrier_id: 'ouv_1',
      numero_ouvrier: 1,
      date: testDate,
      heures: 2,
    });
    assert.equal(hrsLecteurRes.success, false, 'Lecteur bloqué sur createHeureSupplementaireServer');

    const tSupLecteurRes = await tachesSuppService.createTachesSupplementairesServer({
      ouvriers: [{ id: 'ouv_1', numero: 1 }],
      date: testDate,
      nom_tache: 'INTERDIT',
      quantite: 5,
      unite: 'KG',
    });
    assert.equal(tSupLecteurRes.success, false, 'Lecteur bloqué sur createTachesSupplementairesServer');

    const recovLecteurRes = await recoveryImporter.executeVerifiedRecoveryImport(syntheticJson, companyId, {
      user: lecteurUser,
      supabaseClient: mockSupabaseRecovery as any,
      runSync: false,
    });
    assert.equal(recovLecteurRes.success, false, 'Lecteur bloqué sur executeVerifiedRecoveryImport');

    assert.equal(
      syncOutbox.getTotalPendingOutboxCount(),
      0,
      'Aucune opération Outbox ne doit être mise en file pour le rôle lecteur'
    );

    // 14b. Endpoints Express : GET autorisés (200) sur tous les modules, écritures bloquées (403)
    const lecteurHeaders = {
      Authorization: 'Bearer dev_lecteur_token',
      'x-company-id': companyId,
    };

    const lecteurGetEndpoints = [
      `/api/recolte?company_id=${companyId}&date=${testDate}`,
      `/api/stock`,
      `/api/stock/mouvements`,
      `/api/heures-supplementaires?date=${testDate}`,
      `/api/taches-supplementaires?date=${testDate}`,
      `/api/supplementaires/recap?date=${testDate}`,
      `/api/contractuels/contrats`,
      `/api/contractuels/ouvriers`,
      `/api/contractuels/pointages?date=${testDate}`,
      `/api/users`,
    ];

    for (const endpoint of lecteurGetEndpoints) {
      const res = await fetch(`${baseUrl2}${endpoint}`, { headers: lecteurHeaders });
      assert.equal(res.status, 200, `GET ${endpoint} doit renvoyer 200 pour lecteur (reçu ${res.status})`);
    }

    const lecteurWriteChecks: Array<{ method: string; url: string; body?: any }> = [
      {
        method: 'POST',
        url: '/api/recolte',
        body: { date: testDate, ouvrier_id: 'ouv_1', serre_id: 's1', nombre_caisses: 10 },
      },
      {
        method: 'POST',
        url: '/api/stock/produit',
        body: { nom: 'TEST', unite: 'KG', stock_initial: 5 },
      },
      {
        method: 'POST',
        url: '/api/heures-supplementaires',
        body: { ouvrier_id: 'ouv_1', numero_ouvrier: 1, date: testDate, heures: 2 },
      },
      {
        method: 'POST',
        url: '/api/taches-supplementaires',
        body: { ouvriers: [{ id: 'ouv_1', numero: 1 }], date: testDate, nom_tache: 'T', quantite: 1, unite: 'KG' },
      },
      {
        method: 'POST',
        url: '/api/contractuels/contrats',
        body: { designation: 'TEST', prix_unitaire: 100, unite: 'JOUR' },
      },
      {
        method: 'POST',
        url: '/api/contractuels/pointages',
        body: { ouvrier_id: 'c_1', date: testDate },
      },
      {
        method: 'DELETE',
        url: `/api/recolte/rec_fake_id`,
      },
    ];

    for (const check of lecteurWriteChecks) {
      const res = await fetch(`${baseUrl2}${check.url}`, {
        method: check.method,
        headers: { ...lecteurHeaders, 'Content-Type': 'application/json' },
        body: check.body ? JSON.stringify(check.body) : undefined,
      });
      assert.equal(
        res.status,
        403,
        `${check.method} ${check.url} doit renvoyer HTTP 403 pour lecteur (reçu ${res.status})`
      );
    }

    console.log('✅ TOUS LES TESTS DE SYNCHRONISATION GLOBALE ONT RÉUSSI (14/14 scénarios vérifiés)');
  } finally {
    if (server1) await new Promise<void>((r) => server1.close(() => r()));
    if (server2) await new Promise<void>((r) => server2.close(() => r()));
    if (dbBackupRaw !== null) {
      fs.writeFileSync(dbFilePath, dbBackupRaw, 'utf-8');
    } else if (fs.existsSync(dbFilePath)) {
      fs.unlinkSync(dbFilePath);
    }
  }
}

runTests().catch((err) => {
  console.error('❌ ÉCHEC DES TESTS DE SYNCHRONISATION GLOBALE:', err);
  process.exit(1);
});
