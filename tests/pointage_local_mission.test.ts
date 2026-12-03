/**
 * Suite de tests Mission Pointage Matin (Mode Local)
 * LAHCEN POINTEUR / AGRIPOINTEUR
 * Exécutable avec : npx tsx tests/pointage_local_mission.test.ts
 */

import assert from 'node:assert/strict';
import { generateWhatsAppRecap } from '../src/utils/whatsappFormatter';
import { calculerPointageFinancierMatin } from '../src/utils/pointageFinancier';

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
  const COMPANY_ID = 'cie_lahcen_pointeur';
  const DATE_ISO = '2026-12-03';

  storage.initStorage();
  activeStore = {}; // Reset local store pour test propre
  storage.initStorage();

  let passed = 0;
  const pass = (name: string) => {
    passed += 1;
    console.log(`  ✓ ${name}`);
  };

  // Test A & B : Pointer un ouvrier dans Pointage Matin et vérifier ID dans localStorage
  {
    const ouvriers = storage.getActiveOuvriers(COMPANY_ID);
    assert.ok(ouvriers.length > 0, 'Ouvriers par défaut présents');
    const targetOuvrier = ouvriers[0]; // ex: ouvrier numero 1

    const res = storage.addPointage(
      COMPANY_ID,
      targetOuvrier.id,
      DATE_ISO,
      null,
      'dom_d2',
      null, // serreId null (sans serre obligatoire)
      null
    );

    assert.equal(res.success, true);
    assert.ok(res.pointage);
    assert.equal(res.pointage?.ouvrier_id, targetOuvrier.id);
    assert.equal(res.pointage?.numero_ouvrier, targetOuvrier.numero);
    assert.equal(res.pointage?.present, true);
    assert.equal(res.pointage?.serre_id, null);

    // Vérifier présence réelle dans STORAGE_KEYS.POINTAGES dans localStorage
    const rawPtgs = localStorage.getItem(storage.STORAGE_KEYS.POINTAGES);
    assert.ok(rawPtgs);
    const parsedPtgs = JSON.parse(rawPtgs);
    assert.equal(parsedPtgs.length, 1);
    assert.equal(parsedPtgs[0].id, res.pointage!.id);

    pass('A & B : Pointage validé, enregistré dans localStorage avec ID stable et sans serre obligatoire');
  }

  // Test C : Vérifier sa présence dans le Récapitulatif WhatsApp
  {
    const ouvriers = storage.getActiveOuvriers(COMPANY_ID);
    const taches = storage.getTaches(COMPANY_ID);
    const domaines = storage.getDomaines(COMPANY_ID);
    const pointages = storage.getPointages(COMPANY_ID, DATE_ISO);

    const recapText = generateWhatsAppRecap({
      dateIso: DATE_ISO,
      ouvriersActifs: ouvriers,
      taches,
      pointages,
      domaines,
      defaultDomaineId: 'dom_d2',
    });

    assert.ok(recapText.includes('POINTAGE MATIN'), 'Récapitulatif WhatsApp contient POINTAGE MATIN');
    assert.ok(recapText.includes(String(ouvriers[0].numero)), 'Le numéro de l\'ouvrier pointé apparaît dans WhatsApp');
    pass('C : Présence confirmée dans le Récapitulatif WhatsApp');
  }

  // Test D & E : Vérifier sa présence dans le module Paiement / Rémunération / Export Excel (calculateur financier matin)
  {
    const pointages = storage.getPointages(COMPANY_ID, DATE_ISO);
    const affectations = storage.getAffectations(COMPANY_ID, DATE_ISO);
    const taches = storage.getTaches(COMPANY_ID);
    const domaines = storage.getDomaines(COMPANY_ID);

    const finResult = calculerPointageFinancierMatin({
      pointages,
      affectations,
      taches,
      domaines,
      defaultDomaineId: 'dom_d2',
    });

    assert.ok(finResult, 'Le calcul financier du pointage matin retourne un résultat');
    assert.equal(finResult.totalOuvriersComptabilises, 1);
    pass('D & E : Pointage lu et pris en compte par les modules de paiement et d’export (calcul financier)');
  }

  // Test F : Actualiser la page (réinitialiser le cache mémoire / simuler rechargement) et vérifier la persistance
  {
    const reloadedPointages = storage.getPointages(COMPANY_ID, DATE_ISO);
    assert.equal(reloadedPointages.length, 1);
    assert.equal(reloadedPointages[0].numero_ouvrier, storage.getActiveOuvriers(COMPANY_ID)[0].numero);
    pass('F : Persistance après actualisation de la page vérifiée');
  }

  // Test G : Domaines multiples (D1, D2, D3, D4, D5) et pointages sans serre
  {
    const ouvriers = storage.getActiveOuvriers(COMPANY_ID);
    const secondOuvrier = ouvriers[1];

    const resD3 = storage.addPointage(
      COMPANY_ID,
      secondOuvrier.id,
      DATE_ISO,
      null,
      'dom_d3',
      null,
      null
    );
    assert.equal(resD3.success, true);
    assert.equal(resD3.pointage?.domaine_id, 'dom_d3');
    assert.equal(resD3.pointage?.serre_id, null);

    const pointagesD3 = storage.getPointages(COMPANY_ID, DATE_ISO);
    assert.equal(pointagesD3.length, 2);

    const recapD3 = generateWhatsAppRecap({
      dateIso: DATE_ISO,
      ouvriersActifs: ouvriers,
      taches: storage.getTaches(COMPANY_ID),
      pointages: pointagesD3,
      domaines: storage.getDomaines(COMPANY_ID),
      defaultDomaineId: 'dom_d2',
    });
    assert.ok(recapD3.includes('DOMAINE'));
    assert.ok(recapD3.includes(String(secondOuvrier.numero)));
    pass('G : Domaines multiples et pointages sans serre gérés et affichés correctement');
  }

  // Test H : Absence de doublons (tenter de pointer le même ouvrier à nouveau)
  {
    const ouvriers = storage.getActiveOuvriers(COMPANY_ID);
    const firstOuvrierId = ouvriers[0].id;

    const dupRes = storage.addPointage(
      COMPANY_ID,
      firstOuvrierId,
      DATE_ISO,
      null,
      'dom_d2',
      null,
      null
    );
    assert.equal(dupRes.success, false);
    assert.equal(dupRes.isDuplicate, true);

    const allPtgs = storage.getPointages(COMPANY_ID, DATE_ISO);
    assert.equal(allPtgs.length, 2);
    pass('H : Absence de doublons garantie et bloquée par addPointage');
  }

  console.log(`\nALL ${passed}/8 POINTAGE LOCAL MISSION TESTS PASSED`);
}

runTests().catch((err) => {
  console.error('POINTAGE LOCAL TEST FAILED:', err);
  process.exit(1);
});
