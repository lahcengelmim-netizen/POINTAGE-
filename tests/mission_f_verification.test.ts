/**
 * Suite de tests de vérification — Mission F (LAHCEN POINTEUR / AGRIPOINTEUR)
 * Exécutable avec : npx tsx tests/mission_f_verification.test.ts
 *
 * Vérifie sans toucher à Supabase production ni modifier /data/recolte_db.json :
 * 1. Alignement strict SyncStatusModal (8 queues) <-> getAllPendingOutboxCounts()
 * 2. Backoff exponentiel de retry Outbox & contournement explicite avec force=true / resetOutboxOpRetry
 * 3. Export Sauvegarde Locale : purge stricte de tout token/session Auth Supabase
 * 4. Unification RBAC : aucune exception codée en dur sur username ('tariq'), rôle explicite prioritaire
 * 5. Endpoint Admin-only lecture seule GET /api/sync-diagnostics (401/403/200, 28 tables + 2 RPCs, zéro secret)
 * 6. Audit statique du pack SQL /data/migrations_f/*.sql (zéro 'tariq', zéro '||' en RLS, zéro (company_id, date) invalide, zéro DROP/TRUNCATE)
 * 7. Non-régression Paiement (-D2 fixe, DT domaine réel, validation manuelle obligatoire ouvrier n°35)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.SKIP_AUTO_START = 'true';
process.env.ALLOW_DEV_TOKENS = 'true';

let activeStore: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (k: string) => (k in activeStore ? activeStore[k] : null),
  setItem: (k: string, v: string) => {
    activeStore[k] = String(v);
  },
  removeItem: (k: string) => {
    delete activeStore[k];
  },
  clear: () => {
    activeStore = {};
  },
  key: (idx: number) => Object.keys(activeStore)[idx] ?? null,
  get length() {
    return Object.keys(activeStore).length;
  },
};

Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true },
  configurable: true,
  writable: true,
});

const dbFilePath = path.join(process.cwd(), 'data', 'recolte_db.json');
const dbBackupRaw = fs.existsSync(dbFilePath) ? fs.readFileSync(dbFilePath, 'utf-8') : null;

async function runTests() {
  const { app } = await import('../server');
  const syncOutbox = await import('../src/services/syncOutbox');
  const supabaseSync = await import('../src/services/supabaseSync');
  const globalSync = await import('../src/services/globalSyncService');
  const syncModal = await import('../src/components/SyncStatusModal');
  const paiementExp = await import('../src/utils/paiementExporter');

  const server = await new Promise<any>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const companyId = 'cie_lahcen_pointeur';

    // =========================================================================
    // TEST 1 : SyncStatusModal <-> getAllPendingOutboxCounts() (8 queues alignées)
    // =========================================================================
    {
      activeStore = {};
      syncOutbox.resetSyncStatusStoreForTests();

      const emptyCounts = syncOutbox.getAllPendingOutboxCounts();
      const modalKeys = syncModal.SYNC_QUEUE_DISPLAY_LIST.map((item) => item.key).sort();
      const outboxKeys = Object.keys(emptyCounts).sort();
      assert.deepEqual(
        modalKeys,
        outboxKeys,
        'Les 8 clés affichées dans SyncStatusModal doivent correspondre exactement à getAllPendingOutboxCounts()'
      );
      assert.equal(modalKeys.length, 8);

      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.REFERENTIELS, { table: 'ouvriers', entityId: 'o1', data: { id: 'o1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.POINTAGE, { table: 'pointages', entityId: 'p1', data: { id: 'p1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.RECOLTE, { table: 'recolte_entries', entityId: 'r1', data: { id: 'r1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.GAZOIL, { table: 'gazoil_mouvements', entityId: 'g1', data: { id: 'g1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.SUPPLEMENTAIRES, { table: 'heures_supplementaires', entityId: 's1', data: { id: 's1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.CONTRACTUELS, { table: 'contractuels_ouvriers', entityId: 'c1', data: { id: 'c1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.STOCK, { table: 'stock_mouvements', entityId: 'st1', data: { id: 'st1', company_id: companyId }, companyId });
      syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.PAIEMENT, { table: 'paiement_tariffs', entityId: 'pa1', data: { id: 'pa1', company_id: companyId }, companyId });

      const populatedCounts = syncOutbox.getAllPendingOutboxCounts();
      for (const item of syncModal.SYNC_QUEUE_DISPLAY_LIST) {
        assert.equal(populatedCounts[item.key], 1, `La file '${item.key}' doit refléter 1 opération en attente`);
      }
      console.log('✓ Test 1 OK : Alignement strict des 8 files Outbox dans SyncStatusModal & getAllPendingOutboxCounts()');
    }

    // =========================================================================
    // TEST 2 : Backoff exponentiel de retry & contournement par force=true / resetOutboxOpRetry
    // =========================================================================
    {
      activeStore = {};
      syncOutbox.resetSyncStatusStoreForTests();

      assert.equal(syncOutbox.computeRetryBackoffMs(0), 0);
      assert.equal(syncOutbox.computeRetryBackoffMs(1), 0);
      assert.equal(syncOutbox.computeRetryBackoffMs(2), 2_000);
      assert.equal(syncOutbox.computeRetryBackoffMs(3), 4_000);
      assert.equal(syncOutbox.computeRetryBackoffMs(4), 8_000);
      assert.equal(syncOutbox.computeRetryBackoffMs(15), 300_000);

      let shouldFail = true;
      let upsertAttempts = 0;
      const mockClient = {
        auth: {
          getSession: async () => ({
            data: { session: { access_token: 'mock', user: { id: 'usr_admin' } } },
            error: null,
          }),
        },
        from: () => ({
          upsert: async () => {
            upsertAttempts += 1;
            if (shouldFail) {
              return { data: null, error: { code: '503', message: 'Temporary outage' } };
            }
            return { data: {}, error: null };
          },
        }),
      };

      const op = syncOutbox.enqueueOutboxOp(syncOutbox.OUTBOX_KEYS.POINTAGE, {
        table: 'pointages',
        entityId: 'ptg_backoff_1',
        companyId,
        data: { id: 'ptg_backoff_1', company_id: companyId, ouvrier_id: 'ouv_1', date: '2026-11-25', present: true },
      });

      // Tentative 1 -> échec, retryCount=1, pas encore de backoff bloquant
      const r1 = await supabaseSync.syncPointageQueueToSupabase({
        client: mockClient,
        skipSessionCheck: true,
        ignoreNavigatorOnline: true,
        force: false,
      });
      assert.equal(r1.failedCount, 1);
      assert.equal(upsertAttempts, 1);
      let queued = syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE);
      assert.equal(queued[0].retryCount, 1);
      assert.equal(queued[0].nextRetryAt, undefined);

      // Tentative 2 -> échec, retryCount=2 => nextRetryAt >= now + 1500ms
      const r2 = await supabaseSync.syncPointageQueueToSupabase({
        client: mockClient,
        skipSessionCheck: true,
        ignoreNavigatorOnline: true,
        force: false,
      });
      assert.equal(r2.failedCount, 1);
      assert.equal(upsertAttempts, 2);
      queued = syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE);
      assert.equal(queued[0].retryCount, 2);
      assert.ok(queued[0].nextRetryAt && queued[0].nextRetryAt > Date.now(), 'nextRetryAt doit repousser la prochaine tentative auto');

      // Réseau rétabli mais force=false => l'opération en backoff doit être ignorée automatiquement
      shouldFail = false;
      const rSkipped = await supabaseSync.syncPointageQueueToSupabase({
        client: mockClient,
        skipSessionCheck: true,
        ignoreNavigatorOnline: true,
        force: false,
      });
      assert.equal(rSkipped.pushedCount, 0);
      assert.equal(upsertAttempts, 2, 'Le backoff doit éviter un spam immédiat sans force=true');

      // Réinitialisation ciblée par opId
      const wasReset = syncOutbox.resetOutboxOpRetry(syncOutbox.OUTBOX_KEYS.POINTAGE, op.opId);
      assert.equal(wasReset, true);
      queued = syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE);
      assert.equal(queued[0].retryCount, 0);
      assert.equal(queued[0].nextRetryAt, undefined);
      assert.equal(queued[0].lastError, null);

      // Re-créer un état en backoff et tester force=true
      shouldFail = true;
      await supabaseSync.syncPointageQueueToSupabase({ client: mockClient, skipSessionCheck: true, ignoreNavigatorOnline: true, force: false });
      await supabaseSync.syncPointageQueueToSupabase({ client: mockClient, skipSessionCheck: true, ignoreNavigatorOnline: true, force: false });
      assert.ok(syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE)[0].nextRetryAt! > Date.now());

      shouldFail = false;
      const rForced = await supabaseSync.syncPointageQueueToSupabase({
        client: mockClient,
        skipSessionCheck: true,
        ignoreNavigatorOnline: true,
        force: true,
      });
      assert.equal(rForced.pushedCount, 1);
      assert.equal(syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.POINTAGE).length, 0, 'force=true doit contourner le backoff et dépiler après succès');
      console.log('✓ Test 2 OK : Backoff exponentiel (0 / 2s / 4s / 8s / max 300s) + resetOutboxOpRetry + force=true');
    }

    // =========================================================================
    // TEST 3 : buildLocalStorageBackupPayload purge strictement les clés Auth/JWT
    // =========================================================================
    {
      activeStore = {};
      localStorage.setItem('agripointage_ouvriers_v1', JSON.stringify([{ id: 'ouv_1', nom: 'TEST' }]));
      localStorage.setItem('sb-kqlksjvtwcwovfgxijab-auth-token', JSON.stringify({ access_token: 'SECRET_JWT', refresh_token: 'SECRET_REF' }));
      localStorage.setItem('supabase.auth.token', 'SECRET_LEGACY');
      localStorage.setItem('my_access_token_cache', 'SECRET_ACCESS');
      localStorage.setItem('refresh_token', 'SECRET_REFRESH');
      localStorage.setItem('app_user_session_secret', 'SECRET_SESSION');

      const backup = syncOutbox.buildLocalStorageBackupPayload(companyId);
      assert.ok('agripointage_ouvriers_v1' in backup.storageKeys, 'Les données métier locales doivent être conservées');
      assert.ok(!('sb-kqlksjvtwcwovfgxijab-auth-token' in backup.storageKeys));
      assert.ok(!('supabase.auth.token' in backup.storageKeys));
      assert.ok(!('my_access_token_cache' in backup.storageKeys));
      assert.ok(!('refresh_token' in backup.storageKeys));
      assert.ok(!('app_user_session_secret' in backup.storageKeys));

      const serialized = JSON.stringify(backup);
      assert.ok(!serialized.includes('SECRET_JWT'));
      assert.ok(!serialized.includes('SECRET_REF'));
      assert.ok(!serialized.includes('SECRET_LEGACY'));
      assert.ok(!serialized.includes('SECRET_ACCESS'));
      assert.ok(!serialized.includes('SECRET_REFRESH'));
      assert.ok(!serialized.includes('SECRET_SESSION'));
      console.log('✓ Test 3 OK : Sauvegarde locale exportée sans aucun token/session Supabase');
    }

    // =========================================================================
    // TEST 4 : RBAC unifié sans exception codée en dur sur le nom d'utilisateur ('tariq')
    // =========================================================================
    {
      const adminNamedTariq: any = {
        id: 'u_admin_tariq',
        username: 'tariq',
        nom: 'Tariq Promu Admin',
        role: 'admin',
        module_attribue: 'contractuelles', // volontairement obsolète pour vérifier priorité au rôle explicite
        company_id: companyId,
        actif: true,
        createdAt: '2026-11-01T00:00:00Z',
      };
      const contractuelTariq: any = {
        id: 'u_ctr_tariq',
        username: 'tariq',
        nom: 'Tariq Contractuelles',
        role: 'caporal_contractuelles',
        module_attribue: 'contractuelles',
        company_id: companyId,
        actif: true,
        createdAt: '2026-11-01T00:00:00Z',
      };
      const lecteurUser: any = {
        id: 'u_lecteur',
        username: 'mahdi',
        nom: 'Mahdi Lecteur',
        role: 'lecteur',
        module_attribue: 'all',
        company_id: companyId,
        actif: true,
        createdAt: '2026-11-01T00:00:00Z',
      };

      assert.equal(paiementExp.isAdminPaiementAuthorized(adminNamedTariq), true, 'Un Admin nommé tariq ne doit plus être bloqué par hardcode');
      assert.equal(paiementExp.isAdminPaiementAuthorized(contractuelTariq), false);
      assert.equal(paiementExp.isAdminPaiementAuthorized(lecteurUser), false);

      const scopeAdminTariq = globalSync.getPermittedSyncScope(adminNamedTariq);
      assert.equal(scopeAdminTariq.isAdmin, true);
      assert.equal(scopeAdminTariq.isTariqOrContractuel, false);
      assert.equal(scopeAdminTariq.isReadOnly, false);
      assert.equal(scopeAdminTariq.canSyncPointage, true);
      assert.equal(scopeAdminTariq.canSyncPaiement, true);

      const scopeCtrTariq = globalSync.getPermittedSyncScope(contractuelTariq);
      assert.equal(scopeCtrTariq.isAdmin, false);
      assert.equal(scopeCtrTariq.isTariqOrContractuel, true);
      assert.equal(scopeCtrTariq.canSyncPointage, false);
      assert.equal(scopeCtrTariq.canSyncContractuels, true);

      const scopeLecteur = globalSync.getPermittedSyncScope(lecteurUser);
      assert.equal(scopeLecteur.isReadOnly, true);
      assert.equal(scopeLecteur.allowedCorePushTables.size, 0);
      assert.equal(scopeLecteur.canSyncPointage, false);
      assert.equal(scopeLecteur.canSyncPaiement, false);
      assert.equal(scopeLecteur.canPullPaiement, true);
      console.log('✓ Test 4 OK : RBAC unifié basé uniquement sur le rôle (aucune exception sur username)');
    }

    // =========================================================================
    // TEST 5 : GET /api/sync-diagnostics (Admin-only, 28 tables, 2 RPCs, zéro secret)
    // =========================================================================
    {
      const unauthRes = await fetch(`${baseUrl}/api/sync-diagnostics`);
      assert.equal(unauthRes.status, 401);

      const capRes = await fetch(`${baseUrl}/api/sync-diagnostics`, {
        headers: { Authorization: 'Bearer dev_caporal_token', 'x-company-id': companyId },
      });
      assert.equal(capRes.status, 403);

      const lecRes = await fetch(`${baseUrl}/api/sync-diagnostics`, {
        headers: { Authorization: 'Bearer dev_lecteur_token', 'x-company-id': companyId },
      });
      assert.equal(lecRes.status, 403);

      const admRes = await fetch(`${baseUrl}/api/sync-diagnostics`, {
        headers: { Authorization: 'Bearer dev_admin_token', 'x-company-id': companyId },
      });
      assert.equal(admRes.status, 200);
      const diagJson = await admRes.json();
      assert.equal(diagJson.success, true);
      assert.equal(diagJson.companyId, companyId);
      assert.equal(diagJson.tables.length, 28, 'Doit sonder les 28 tables métier attendues');
      assert.deepEqual(
        diagJson.rpcs.map((r: any) => r.name),
        ['commit_recolte_photo_import', 'void_recolte_photo_batches_if_empty']
      );
      assert.equal(typeof diagJson.supabase.hasSupabaseUrl, 'boolean');
      assert.equal(typeof diagJson.supabase.hasAnonKey, 'boolean');
      assert.equal(typeof diagJson.supabase.hasServiceRoleKey, 'boolean');
      assert.equal(typeof diagJson.supabase.hasGeminiKey, 'boolean');

      const rawDiag = JSON.stringify(diagJson);
      assert.ok(!rawDiag.includes('eyJ'), 'Aucun token JWT ne doit fuiter dans /api/sync-diagnostics');
      assert.ok(!rawDiag.includes('AIza'), 'Aucune clé API Gemini ne doit fuiter dans /api/sync-diagnostics');
      console.log('✓ Test 5 OK : GET /api/sync-diagnostics sécurisé Admin-only (401/403/200, 28 tables + 2 RPCs, 0 secret)');
    }

    // =========================================================================
    // TEST 6 : Audit statique du pack SQL /data/migrations_f/*.sql
    // =========================================================================
    {
      const migDir = path.join(process.cwd(), 'data', 'migrations_f');
      const expectedFiles = [
        '00_prechecks_readonly.sql',
        '01_schema_core_and_referentiels.sql',
        '02_profiles_rbac_and_helpers.sql',
        '03_recolte_photo_import_and_rpcs.sql',
        '04_supplementaires_gazoil_and_stock.sql',
        '05_contractuels_and_paiement.sql',
        '06_rls_shared_company_and_lecteur_readonly.sql',
        '07_postchecks_and_rollback.sql',
        'README_EXECUTION_ORDRE.md',
      ];
      for (const f of expectedFiles) {
        assert.ok(fs.existsSync(path.join(migDir, f)), `Fichier attendu absent : ${f}`);
      }

      const sqlFiles = expectedFiles.filter((f) => f.endsWith('.sql'));
      for (const f of sqlFiles) {
        const content = fs.readFileSync(path.join(migDir, f), 'utf-8');
        const executableSql = content
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/--.*$/gm, '');
        assert.ok(!/['"]tariq['"]/i.test(content), `${f} ne doit contenir aucune exception hardcodée 'tariq'`);
        assert.ok(!/\bDROP\s+TABLE\b/i.test(executableSql), `${f} ne doit contenir aucun DROP TABLE exécutable`);
        assert.ok(!/\bTRUNCATE\b/i.test(executableSql), `${f} ne doit contenir aucun TRUNCATE exécutable`);
        assert.ok(
          !/ouvrier_domaine_affectations\s*\([^)]*\bdate\b/i.test(executableSql),
          `${f} ne doit pas créer d'index inexistant (company_id, date) sur ouvrier_domaine_affectations`
        );

        // Vérifier que les blocs CREATE POLICY n'utilisent aucun opérateur booléen C '||'
        const policyMatches = executableSql.match(/CREATE\s+POLICY[\s\S]*?;/gi) || [];
        for (const p of policyMatches) {
          assert.ok(!p.includes('||'), `Opérateur '||' interdit dans CREATE POLICY (${f}): ${p.slice(0, 120)}`);
        }
      }
      console.log('✓ Test 6 OK : Audit statique de /data/migrations_f/* conforme (0 tariq, 0 || en RLS, 0 DROP/TRUNCATE)');
    }

    // =========================================================================
    // TEST 7 : Non-régression Paiement (-D2 fixe, DT domaine réel, validation manuelle ouvrier n°35)
    // =========================================================================
    {
      activeStore = {};
      assert.equal(paiementExp.formatPaiementOuvrierId(126, 'D5'), '126-D2');
      assert.equal(paiementExp.formatPaiementOuvrierId(60, 'D3'), '60-D2');
      assert.equal(paiementExp.formatPaiementOuvrierId(35, 'D5'), '35-D2');

      const preview = paiementExp.buildPaiementRows({
        companyId,
        dateIso: '2026-11-25',
        ouvriers: [
          { id: 'o126', company_id: companyId, numero: 126, nom: 'Ouvrier 126', actif: true, createdAt: '' },
          { id: 'o60', company_id: companyId, numero: 60, nom: 'Ouvrier 60', actif: true, createdAt: '' },
          { id: 'o35', company_id: companyId, numero: 35, nom: 'Ouvrier 35', actif: true, createdAt: '' },
        ],
        taches: [
          { id: 't1', company_id: companyId, code: 'N1', nom: 'TRAVAIL NORMAL', ouvriers_autorises: 'tous', createdAt: '' },
        ],
        domaines: [
          { id: 'dom_d3', nom: 'D3', ordre: 3 },
          { id: 'dom_d5', nom: 'D5', ordre: 5 },
        ],
        serres: [],
        pointages: [
          { id: 'p126', company_id: companyId, ouvrier_id: 'o126', numero_ouvrier: 126, date: '2026-11-25', present: true, tache_id: 't1', domaine_id: 'dom_d5', heure: '07:00', timestamp: 1 },
          { id: 'p60', company_id: companyId, ouvrier_id: 'o60', numero_ouvrier: 60, date: '2026-11-25', present: true, tache_id: 't1', domaine_id: 'dom_d3', heure: '07:00', timestamp: 2 },
          { id: 'p35', company_id: companyId, ouvrier_id: 'o35', numero_ouvrier: 35, date: '2026-11-25', present: true, tache_id: 't1', domaine_id: 'dom_d5', heure: '07:00', timestamp: 3 },
        ],
        affectations: [],
        recoltes: [],
        tariffs: paiementExp.createDefaultPaiementTariffs(),
        respectFrozenSnapshot: false,
      });

      const r126 = preview.rows.find((r) => r.numeroOuvrier === 126)!;
      const r60 = preview.rows.find((r) => r.numeroOuvrier === 60)!;
      const r35 = preview.rows.find((r) => r.numeroOuvrier === 35)!;

      assert.equal(r126.ouvrierId, '126-D2');
      assert.equal(r126.DT, 'D005');
      assert.equal(r60.ouvrierId, '60-D2');
      assert.equal(r60.DT, 'D003');
      assert.equal(r35.ouvrierId, '35-D2');
      assert.equal(r35.DT, 'D005');
      assert.equal(r35.requiresManualPaymentValidation, true);
      assert.equal(r35.manualPaymentBlocked, true, 'Ouvrier 35 doit rester bloqué tant que son montant n est pas validé manuellement');
      console.log('✓ Test 7 OK : Règles Paiement (-D2, DT domaine réel, blocage validation manuelle ouvrier 35) préservées');
    }

    console.log('\n✅ TOUS LES TESTS DE VÉRIFICATION MISSION F SONT PASSÉS (7/7).');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (dbBackupRaw !== null) {
      fs.writeFileSync(dbFilePath, dbBackupRaw, 'utf-8');
    } else if (fs.existsSync(dbFilePath)) {
      fs.unlinkSync(dbFilePath);
    }
  }
}

runTests().catch((err) => {
  console.error('❌ Échec suite de tests Mission F:', err);
  if (dbBackupRaw !== null) {
    fs.writeFileSync(dbFilePath, dbBackupRaw, 'utf-8');
  }
  process.exit(1);
});
