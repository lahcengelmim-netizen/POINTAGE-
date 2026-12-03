/**
 * Suite de tests Phase 1 Locale — Module Suivi Gazoil
 * Exécutable avec : npx tsx tests/gazoil_local_phase1.test.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';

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

async function runTests() {
  const storage = await import('../src/services/storage');
  const syncOutbox = await import('../src/services/syncOutbox');
  const gazoilExporter = await import('../src/utils/gazoilExporter');

  const COMPANY_ID = 'cie_lahcen_pointeur';

  // Pré-remplir d'anciennes données historiques + une opération Outbox existante avant les tests
  const legacyMvt = {
    id: 'gz_legacy_001',
    company_id: COMPANY_ID,
    type: 'entree',
    date: '2026-11-28',
    quantite: 40.5,
    remarque: 'Ancien bon conservé',
    timestamp: 1764300000000,
  };
  const legacyOutboxOp = {
    opId: 'op_legacy_gz_1',
    table: 'gazoil_mouvements',
    entityId: 'gz_legacy_001',
    action: 'upsert',
    data: legacyMvt,
    companyId: COMPANY_ID,
    updatedAt: 1764300000000,
    createdAt: 1764300000000,
    retryCount: 0,
    lastError: null,
  };
  activeStore[storage.STORAGE_KEYS.GAZOIL_CONFIG] = JSON.stringify({
    [COMPANY_ID]: {
      stockInitial: 12.3,
      initialSet: true,
      seuilAlerte: 20,
      commandeActive: null,
      notifiedBelowThreshold: false,
    },
  });
  activeStore[storage.STORAGE_KEYS.GAZOIL_MOUVEMENTS] = JSON.stringify([legacyMvt]);
  activeStore[syncOutbox.OUTBOX_KEYS.GAZOIL] = JSON.stringify([legacyOutboxOp]);

  let passed = 0;
  const pass = (name: string) => {
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  // 1. Conservation des anciennes données & outbox préexistante
  {
    const mvts = storage.getGazoilMouvements(COMPANY_ID);
    assert.equal(mvts.length, 1);
    assert.equal(mvts[0].id, 'gz_legacy_001');
    const st = storage.calculerStockGazoil(COMPANY_ID);
    assert.equal(st.stockInitial, 12.3);
    assert.equal(st.totalEntrees, 40.5);
    assert.equal(st.stockActuel, 52.8);
    assert.ok(
      syncOutbox.getOutboxOps(syncOutbox.OUTBOX_KEYS.GAZOIL).some((o) => o.opId === 'op_legacy_gz_1')
    );
    pass('1. Conservation des anciennes données et opérations Outbox préexistantes');
  }

  // 2. Décimales précises (12.3 + 45.6 - 10.1 = 47.8, sans artefact flottant JS)
  {
    storage.setStockInitialGazoil(COMPANY_ID, 12.3);
    // Retirer temporairement ou tester avec un second tenant pour le test décimal pur
    const COMP_DEC = 'cie_decimal_test';
    storage.setStockInitialGazoil(COMP_DEC, 12.3);
    const e1 = storage.addGazoilMouvement(COMP_DEC, {
      type: 'entree',
      date: '2026-12-01',
      quantite: 45.6,
    });
    assert.equal(e1.success, true);
    const s1 = storage.addGazoilMouvement(COMP_DEC, {
      type: 'sortie',
      date: '2026-12-02',
      quantite: 10.1,
      engin_ou_tache: 'Tracteur 1',
    });
    assert.equal(s1.success, true);
    const stDec = storage.calculerStockGazoil(COMP_DEC);
    assert.equal(stDec.stockActuel, 47.8);
    assert.equal(String(stDec.stockActuel), '47.8');
    pass('2. Arrondi précis à 2 décimales sans artefact flottant (12.3 + 45.6 - 10.1 = 47.8)');
  }

  // 3. Commande WhatsApp valide & refus strict si quantité <= 0
  {
    const badZero = storage.lancerCommandeGazoil(COMPANY_ID, 0, '03/12/2026', '0612345678');
    assert.equal(badZero.success, false);
    const badNeg = storage.lancerCommandeGazoil(COMPANY_ID, -50, '03/12/2026');
    assert.equal(badNeg.success, false);

    const okCmd = storage.lancerCommandeGazoil(COMPANY_ID, 100, '03/12/2026', '0612345678');
    assert.equal(okCmd.success, true);
    assert.equal(storage.getGazoilConfig(COMPANY_ID).commandeActive?.quantite, 100);
    pass('3. Commande WhatsApp : quantité <= 0 refusée, commande valide enregistrée');
  }

  // 4. Création d'une entrée Gazoil (et clôture automatique de commande active)
  let addedEntreeId = '';
  {
    const res = storage.addGazoilMouvement(COMPANY_ID, {
      type: 'entree',
      date: '2026-12-03',
      quantite: 50.25,
      remarque: 'Bon livraison #88',
    });
    assert.equal(res.success, true);
    assert.ok(res.mvt?.id);
    addedEntreeId = res.mvt!.id;

    // La commande active doit se clôturer automatiquement lors d'une entrée
    assert.equal(storage.getGazoilConfig(COMPANY_ID).commandeActive, null);

    const st = storage.calculerStockGazoil(COMPANY_ID);
    assert.equal(st.totalEntrees, 90.75); // 40.5 + 50.25
    assert.equal(st.stockActuel, 103.05); // 12.3 + 90.75
    pass('4. Création entrée Gazoil, clôture commande et calcul exact du stock');
  }

  // 5. Création d'une sortie Gazoil & refus si sortie > stock disponible
  let addedSortieId = '';
  {
    const tooBig = storage.addGazoilMouvement(COMPANY_ID, {
      type: 'sortie',
      date: '2026-12-03',
      quantite: 500,
      engin_ou_tache: 'Pompe irrigation',
    });
    assert.equal(tooBig.success, false);
    assert.ok(tooBig.error?.includes('dépasse le stock disponible'));

    const res = storage.addGazoilMouvement(COMPANY_ID, {
      type: 'sortie',
      date: '2026-12-03',
      quantite: 33.05,
      engin_ou_tache: 'Tracteur 1',
      remarque: 'Labour',
    });
    assert.equal(res.success, true);
    addedSortieId = res.mvt!.id;

    const st = storage.calculerStockGazoil(COMPANY_ID);
    assert.equal(st.totalSorties, 33.05);
    assert.equal(st.stockActuel, 70);
    pass('5. Création sortie Gazoil + blocage dépassement de stock');
  }

  // 6. Tri historique (date DESC puis timestamp DESC)
  {
    const olderDateAddedLater = storage.addGazoilMouvement(COMPANY_ID, {
      type: 'sortie',
      date: '2026-11-30',
      quantite: 5,
      engin_ou_tache: 'Camionnette',
    });
    assert.equal(olderDateAddedLater.success, true);

    const list = storage.getGazoilMouvements(COMPANY_ID);
    assert.equal(list[0].date, '2026-12-03');
    assert.equal(list[list.length - 1].id, 'gz_legacy_001'); // 2026-11-28 tout en bas
    // Retirer ce mouvement temporaire via suppression propre
    storage.deleteGazoilMouvement(COMPANY_ID, olderDateAddedLater.mvt!.id);
    assert.equal(storage.calculerStockGazoil(COMPANY_ID).stockActuel, 70);
    pass('6. Tri strict par date décroissante puis timestamp décroissant');
  }

  // 7. Modification locale d'un mouvement avec validation & conservation de l'ID
  {
    // Tenter de modifier la sortie de 33.05 L en 500 L (doit échouer)
    const badEdit = storage.updateGazoilMouvement(COMPANY_ID, addedSortieId, {
      type: 'sortie',
      date: '2026-12-03',
      quantite: 500,
      engin_ou_tache: 'Tracteur 1',
    });
    assert.equal(badEdit.success, false);

    // Modification valide : 33.05 L -> 40 L sur Tracteur 2
    const okEdit = storage.updateGazoilMouvement(COMPANY_ID, addedSortieId, {
      type: 'sortie',
      date: '2026-12-02',
      quantite: 40,
      engin_ou_tache: 'Tracteur 2',
      remarque: 'Modifié',
    });
    assert.equal(okEdit.success, true);
    assert.equal(okEdit.mvt?.id, addedSortieId);
    assert.equal(okEdit.mvt?.engin_ou_tache, 'Tracteur 2');

    const st = storage.calculerStockGazoil(COMPANY_ID);
    assert.equal(st.totalSorties, 40);
    assert.equal(st.stockActuel, 63.05);
    pass("7. Modification locale d'un mouvement avec validation et conservation d'ID");
  }

  // 8. Anomalie stock négatif visible sans masquage
  {
    const COMP_NEG = 'cie_neg_test';
    storage.setStockInitialGazoil(COMP_NEG, 50);
    storage.addGazoilMouvement(COMP_NEG, {
      type: 'sortie',
      date: '2026-12-03',
      quantite: 40,
      engin_ou_tache: 'Tracteur 1',
    });
    // Abaissement ultérieur du stock initial -> stock calculé devient négatif (-30 L)
    storage.setStockInitialGazoil(COMP_NEG, 10);
    const stNeg = storage.calculerStockGazoil(COMP_NEG);
    assert.equal(stNeg.stockActuel, -30);
    assert.equal(stNeg.isStockNegatif, true);
    assert.equal(stNeg.isStockBas, true);
    pass('8. Stock négatif détecté et exposé explicitement sans masquage à 0');
  }

  // 9. Suppression d'un mouvement + recalcul + conservation des données historiques après relecture
  {
    storage.deleteGazoilMouvement(COMPANY_ID, addedEntreeId);
    // Relecture depuis localStorage (simulation actualisation de page)
    const rawMvtsAfterReload = JSON.parse(activeStore[storage.STORAGE_KEYS.GAZOIL_MOUVEMENTS]);
    assert.ok(rawMvtsAfterReload.some((m: any) => m.id === 'gz_legacy_001'));
    assert.ok(!rawMvtsAfterReload.some((m: any) => m.id === addedEntreeId));

    const stAfter = storage.calculerStockGazoil(COMPANY_ID);
    // 12.3 + 40.5 - 40 = 12.8
    assert.equal(stAfter.stockActuel, 12.8);
    pass('9. Suppression, recalcul du stock et conservation après actualisation');
  }

  // 10. Export Excel (feuilles Synthèse, Historique, Par Engin + filtre + Blob)
  {
    const st = storage.calculerStockGazoil(COMPANY_ID);
    const mvts = storage.getGazoilMouvements(COMPANY_ID);

    const wbAll = gazoilExporter.buildGazoilWorkbook({
      companyName: 'Lahcen Pointeur',
      gazoilStatus: st,
      allMouvements: mvts,
      historyFilter: 'tous',
      todayIso: '2026-12-03',
    });
    assert.deepEqual(wbAll.workbook.SheetNames, [
      'Synthèse Gazoil',
      'Historique Mouvements',
      'Par Engin',
    ]);
    assert.equal(wbAll.exportedRowsCount, 2);

    const wbEntreesOnly = gazoilExporter.buildGazoilWorkbook({
      companyName: 'Lahcen Pointeur',
      gazoilStatus: st,
      allMouvements: mvts,
      historyFilter: 'entree',
      todayIso: '2026-12-03',
    });
    assert.deepEqual(wbEntreesOnly.workbook.SheetNames, [
      'Synthèse Gazoil',
      'Historique Mouvements',
      'Par Engin',
    ]);
    const parEnginRows = XLSX.utils.sheet_to_json<any>(wbEntreesOnly.workbook.Sheets['Par Engin']);
    assert.ok(String(parEnginRows[0]['Engin / Matériel']).includes('Entrées uniquement'));

    // Test exportGazoilToExcel avec DOM minimal mocké (Blob + <a>.click)
    let clickedDownload = '';
    (globalThis as any).URL.createObjectURL = () => 'blob:mock-gazoil';
    (globalThis as any).URL.revokeObjectURL = () => {};
    (globalThis as any).document = {
      createElement: () => ({
        href: '',
        download: '',
        style: {},
        click() {
          clickedDownload = this.download;
        },
      }),
      body: {
        appendChild: () => {},
        removeChild: () => {},
      },
    };
    const exportRes = gazoilExporter.exportGazoilToExcel({
      companyName: 'Lahcen Pointeur',
      gazoilStatus: st,
      allMouvements: mvts,
      historyFilter: 'tous',
      todayIso: '2026-12-03',
    });
    assert.equal(exportRes.success, true);
    assert.equal(clickedDownload, 'suivi-gazoil-2026-12-03.xlsx');
    pass('10. Export Excel (Blob, 3 feuilles cohérentes, filtres et gestion erreurs)');
  }

  // 11. Vérification statique Phase 1 : zéro window.confirm / alert / window.open / XLSX.writeFile dans SuiviGazoil.tsx
  {
    const uiSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'SuiviGazoil.tsx'),
      'utf-8'
    );
    assert.equal(/window\.confirm\s*\(/.test(uiSrc), false, 'window.confirm interdit');
    assert.equal(/\balert\s*\(/.test(uiSrc), false, 'alert interdit');
    assert.equal(/window\.open\s*\(/.test(uiSrc), false, 'window.open interdit');
    assert.equal(/XLSX\.writeFile\s*\(/.test(uiSrc), false, 'XLSX.writeFile interdit');
    pass('11. Contrôle statique : zéro window.confirm / alert / window.open / XLSX.writeFile');
  }

  console.log(`\nALL ${passed}/11 GAZOIL PHASE 1 LOCAL TESTS PASSED`);
}

runTests().catch((err) => {
  console.error('GAZOIL TEST FAILED:', err);
  process.exit(1);
});
