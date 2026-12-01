/**
 * Tests unitaires — Import Contractuelles (<Nom et Prénom> | <Domaine> | <Serre> | <Paiement>),
 * Moteur Roulement Quinzaine + Remplacements + Détail Serre par Tâche & Export 7 feuilles.
 * Exécution : npx tsx tests/contractuelles-roulement-serre.test.ts
 */

import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { DEFAULT_DOMAINES, DEFAULT_SERRES } from '../src/services/storage';
import { ContractuelOuvrier, ContractuelPointage } from '../src/types';
import {
  buildContractuelsImportTemplateWorkbook,
  buildOuvrierPayloadFromImportRow,
  detectContractuelImportColumns,
  parseContractuelOuvrierRows,
  resolveDomainFilteredSerres,
  splitNomEtPrenom,
} from '../src/utils/contractuelImportParser';
import {
  computePerSerreDetailedBreakdown,
  computeRoulementQuinzaineSummary,
  getQuinzaineBounds,
  getQuinzaineFromDate,
  normalizeContractuelTaskLabel,
  splitAmountExactCents,
} from '../src/utils/contractuelRoulementEngine';
import { buildContractuellesWorkbook } from '../src/utils/contractuelWorkflow';

function runTests() {
  console.log('=== TESTS IMPORT CONTRACTUELLES, ROULEMENT QUINZAINE & DÉTAIL SERRES ===');

  // ---------------------------------------------------------------------------
  // 1. PARSER D'IMPORT <Nom et Prénom> | <Domaine> | <Serre> | <Paiement>
  // ---------------------------------------------------------------------------
  const headers = ['Nom et Prénom', 'Domaine', 'Serre', 'Paiement'];
  const cols = detectContractuelImportColumns(headers);
  assert.equal(cols.colNomComplet, 'Nom et Prénom');
  assert.equal(cols.colDomaine, 'Domaine');
  assert.equal(cols.colSerre, 'Serre');
  assert.equal(cols.colPaiement, 'Paiement');

  assert.deepEqual(splitNomEtPrenom('ALAMI MOHAMED'), {
    nom: 'ALAMI',
    prenom: 'MOHAMED',
    nom_complet: 'ALAMI MOHAMED',
  });
  assert.deepEqual(splitNomEtPrenom('BENALI, Fatima Zahra'), {
    nom: 'BENALI',
    prenom: 'Fatima Zahra',
    nom_complet: 'BENALI Fatima Zahra',
  });

  // Vérifier filtrage strict des serres par domaine
  const resD2Multi = resolveDomainFilteredSerres(
    'S1, S2',
    DEFAULT_DOMAINES[0], // D2
    DEFAULT_SERRES,
    DEFAULT_DOMAINES
  );
  assert.deepEqual(
    resD2Multi.resolvedSerres.map((s) => s.id),
    ['serre_1', 'serre_2']
  );
  assert.equal(resD2Multi.wrongDomaineTokens.length, 0);

  const resD5 = resolveDomainFilteredSerres(
    'D5-S23, D5-S24',
    DEFAULT_DOMAINES[2], // D5
    DEFAULT_SERRES,
    DEFAULT_DOMAINES
  );
  assert.deepEqual(
    resD5.resolvedSerres.map((s) => s.id),
    ['serre_d5_23', 'serre_d5_24']
  );

  // Rejet d'une serre d'un autre domaine (S16 appartient à D3, pas à D2)
  const crossDom = resolveDomainFilteredSerres(
    'S16',
    DEFAULT_DOMAINES[0], // D2
    DEFAULT_SERRES,
    DEFAULT_DOMAINES
  );
  assert.equal(crossDom.resolvedSerres.length, 0);
  assert.equal(crossDom.wrongDomaineTokens.length, 1);
  assert.equal(crossDom.wrongDomaineTokens[0].actualDomaine, 'D3');

  // Plage S1-S3 et "Toutes les serres"
  const rangeRes = resolveDomainFilteredSerres(
    'S1-S3',
    DEFAULT_DOMAINES[0],
    DEFAULT_SERRES,
    DEFAULT_DOMAINES
  );
  assert.deepEqual(
    rangeRes.resolvedSerres.map((s) => s.id),
    ['serre_1', 'serre_2', 'serre_3']
  );

  const allD3 = resolveDomainFilteredSerres(
    'Toutes les serres',
    DEFAULT_DOMAINES[1], // D3
    DEFAULT_SERRES,
    DEFAULT_DOMAINES
  );
  assert.equal(allD3.isToutesSerres, true);
  assert.equal(allD3.resolvedSerres.length, 7);

  // Validation complète de lignes importées
  const parsedRows = parseContractuelOuvrierRows({
    rawData: [
      {
        'Nom et Prénom': 'ALAMI MOHAMED',
        Domaine: 'D2',
        Serre: 'S1, S2',
        Paiement: '120 DH',
      },
      {
        'Nom et Prénom': 'BENSAID FATIMA',
        Domaine: 'D3',
        Serre: 'S16',
        Paiement: 110,
      },
      {
        'Nom et Prénom': 'ERREUR CROSS DOMAINE',
        Domaine: 'D2',
        Serre: 'S17', // S17 appartient à D3
        Paiement: 100,
      },
    ],
    columns: cols,
    domaines: DEFAULT_DOMAINES,
    serres: DEFAULT_SERRES,
  });

  assert.equal(parsedRows[0].isValid, true);
  assert.equal(parsedRows[0].domaineId, 'dom_d2');
  assert.deepEqual(parsedRows[0].serreIds, ['serre_1', 'serre_2']);
  assert.equal(parsedRows[0].prix_convenu, 120);
  assert.equal(parsedRows[0].roulement_fixe, true);

  const payload0 = buildOuvrierPayloadFromImportRow(parsedRows[0], '2026-11-Q2');
  assert.equal(payload0.domaine_id, 'dom_d2');
  assert.equal(payload0.serre_id, 'serre_1');
  assert.deepEqual(payload0.serres_ids, ['serre_1', 'serre_2']);
  assert.equal(payload0.prix_convenu, 120);
  assert.equal(payload0.roulement_fixe, true);
  assert.ok(String(payload0.notes || '').includes('[CTRL_META:'));

  assert.equal(parsedRows[1].isValid, true);
  assert.equal(parsedRows[1].domaineId, 'dom_d3');
  assert.deepEqual(parsedRows[1].serreIds, ['serre_16']);

  assert.equal(parsedRows[2].isValid, false);
  assert.ok(parsedRows[2].errors.some((e) => e.includes('D3')));

  // Modèle Excel 2 feuilles
  const tpl = buildContractuelsImportTemplateWorkbook(DEFAULT_DOMAINES, DEFAULT_SERRES);
  assert.deepEqual(tpl.wb.SheetNames, ['Import Contractuelles', 'Serres par Domaine']);
  console.log('✓ Parser d’import <Nom et Prénom | Domaine | Serre | Paiement> & filtrage domaine OK');

  // ---------------------------------------------------------------------------
  // 2. QUINZAINE, RÉPARTITION CENTIMES & NORMALISATION DES TÂCHES
  // ---------------------------------------------------------------------------
  const q1 = getQuinzaineBounds('2026-11', 'Q1');
  assert.equal(q1.startDate, '2026-11-01');
  assert.equal(q1.endDate, '2026-11-15');
  const q2 = getQuinzaineBounds('2026-11', 'Q2');
  assert.equal(q2.startDate, '2026-11-16');
  assert.equal(q2.endDate, '2026-11-30');
  assert.equal(getQuinzaineFromDate('2026-11-18').quinzaine, 'Q2');

  const split3 = splitAmountExactCents(100, 3);
  assert.deepEqual(split3, [33.34, 33.33, 33.33]);
  assert.equal(
    Math.round(split3.reduce((s, v) => s + v, 0) * 100) / 100,
    100
  );

  assert.equal(normalizeContractuelTaskLabel('Ebourgonage').label, 'Ébourgeonnage');
  assert.equal(normalizeContractuelTaskLabel('roulement fixe').isRoulement, true);
  console.log('✓ Quinzaines, répartition au centime sans perte & normalisation tâches OK');

  // ---------------------------------------------------------------------------
  // 3. ROULEMENT QUINZAINE : ABSENCE TITULAIRE + REMPLAÇANT + DÉDUCTION
  // ---------------------------------------------------------------------------
  // Scénario :
  // - Worker T1 (ALAMI MOHAMED) : Titulaire Roulement fixe sur Serre 1 & Serre 2 (D2), tarif 100 DH/j
  //   - Jour 1 (2026-11-16) : Présent (Validé 100 DH)
  //   - Jour 2 (2026-11-17) : ABSENT (0 DH) -> remplacé par Worker R1 (KARIM OMAR) sur Serre 1 & Serre 2 (Validé 90 DH)
  // - Worker E1 (ZINEB SALMA) : Ébourgeonnage sur Serre 1 uniquement (Validé 80 DH)
  //
  // Mode DEDUCTION_BASE_QUINZAINE :
  // - Titulaire T1 base sur les 2 jours (1 travaillé + 1 jour remplacé) = 200 DH
  // - Payé au remplaçant R1 = 90 DH -> déduit du titulaire = 90 DH
  // - Net titulaire T1 = 200 - 90 = 110 DH
  // - Remplaçant R1 = 90 DH
  // - Ébourgeonnage E1 = 80 DH
  // => Paie totale nette entreprise = 110 + 90 + 80 = 280 DH
  // => Somme des coûts de Serre 1 + Serre 2 DOIT être exactement 280.00 DH (aucun double comptage)
  const ouvriers: ContractuelOuvrier[] = [
    {
      id: 'co_t1',
      company_id: 'cie_lahcen_pointeur',
      nom: 'ALAMI',
      prenom: 'MOHAMED',
      nom_complet: 'ALAMI MOHAMED',
      matricule: 'C-001',
      domaine_id: 'dom_d2',
      serre_id: 'serre_1',
      serres_ids: ['serre_1', 'serre_2'],
      serres_noms: ['Serre 1', 'Serre 2'],
      serres_texte: 'Serre 1, Serre 2',
      roulement_fixe: true,
      quinzaine_ref: '2026-11-Q2',
      tache_habituelle: 'Roulement',
      mode_remuneration: 'JOUR',
      prix_convenu: 100,
      unite: 'JOUR',
      actif: true,
      created_at: '2026-11-01T08:00:00.000Z',
    },
    {
      id: 'co_r1',
      company_id: 'cie_lahcen_pointeur',
      nom: 'KARIM',
      prenom: 'OMAR',
      nom_complet: 'KARIM OMAR',
      matricule: 'C-002',
      domaine_id: 'dom_d2',
      serre_id: 'serre_1',
      mode_remuneration: 'JOUR',
      prix_convenu: 90,
      unite: 'JOUR',
      actif: true,
      created_at: '2026-11-01T08:00:00.000Z',
    },
    {
      id: 'co_e1',
      company_id: 'cie_lahcen_pointeur',
      nom: 'ZINEB',
      prenom: 'SALMA',
      nom_complet: 'ZINEB SALMA',
      matricule: 'C-003',
      domaine_id: 'dom_d2',
      serre_id: 'serre_1',
      mode_remuneration: 'JOUR',
      prix_convenu: 80,
      unite: 'JOUR',
      actif: true,
      created_at: '2026-11-01T08:00:00.000Z',
    },
  ];

  const pointages: ContractuelPointage[] = [
    {
      id: 'ptg_t1_j1',
      company_id: 'cie_lahcen_pointeur',
      ouvrier_id: 'co_t1',
      matricule: 'C-001',
      nom_complet: 'ALAMI MOHAMED',
      date: '2026-11-16',
      present: true,
      domaine_id: 'dom_d2',
      taches_ids: ['tch_roulement'],
      taches_noms: ['Roulement'],
      taches_texte: 'Roulement',
      serres_ids: ['serre_1', 'serre_2'],
      serres_noms: ['Serre 1', 'Serre 2'],
      serres_texte: 'Serre 1, Serre 2',
      tarif_initial: 100,
      montant_propose: 100,
      montant_valide: 100,
      statut_validation: 'VALIDE',
      montant_total_jour: 100,
      created_by_id: 'usr_cap',
      created_by_nom: 'Caporal',
      created_at: '2026-11-16T08:00:00.000Z',
      activites: [],
    },
    {
      id: 'ptg_t1_j2_abs',
      company_id: 'cie_lahcen_pointeur',
      ouvrier_id: 'co_t1',
      matricule: 'C-001',
      nom_complet: 'ALAMI MOHAMED',
      date: '2026-11-17',
      present: false,
      domaine_id: 'dom_d2',
      tarif_initial: 100,
      montant_propose: 0,
      montant_valide: 0,
      statut_validation: 'VALIDE',
      montant_total_jour: 0,
      created_by_id: 'usr_cap',
      created_by_nom: 'Caporal',
      created_at: '2026-11-17T08:00:00.000Z',
      activites: [],
    },
    {
      id: 'ptg_r1_j2',
      company_id: 'cie_lahcen_pointeur',
      ouvrier_id: 'co_r1',
      matricule: 'C-002',
      nom_complet: 'KARIM OMAR',
      date: '2026-11-17',
      present: true,
      domaine_id: 'dom_d2',
      taches_ids: ['tch_roulement'],
      taches_noms: ['Roulement'],
      taches_texte: 'Roulement',
      serres_ids: ['serre_1', 'serre_2'],
      serres_noms: ['Serre 1', 'Serre 2'],
      serres_texte: 'Serre 1, Serre 2',
      est_remplacement_roulement: true,
      remplacement_de_ouvrier_id: 'co_t1',
      remplacement_de_nom: 'ALAMI MOHAMED',
      remplacement_serres_ids: ['serre_1', 'serre_2'],
      remplacement_serres_noms: ['Serre 1', 'Serre 2'],
      remplacement_charge_dh: 90,
      tarif_initial: 90,
      montant_propose: 90,
      montant_valide: 90,
      statut_validation: 'VALIDE',
      montant_total_jour: 90,
      created_by_id: 'usr_cap',
      created_by_nom: 'Caporal',
      created_at: '2026-11-17T08:00:00.000Z',
      activites: [],
    },
    {
      id: 'ptg_e1_j2',
      company_id: 'cie_lahcen_pointeur',
      ouvrier_id: 'co_e1',
      matricule: 'C-003',
      nom_complet: 'ZINEB SALMA',
      date: '2026-11-17',
      present: true,
      domaine_id: 'dom_d2',
      taches_ids: ['tch_ebourg'],
      taches_noms: ['Ebourgonage'],
      taches_texte: 'Ebourgonage',
      serres_ids: ['serre_1'],
      serres_noms: ['Serre 1'],
      serres_texte: 'Serre 1',
      tarif_initial: 80,
      montant_propose: 80,
      montant_valide: 80,
      statut_validation: 'VALIDE',
      montant_total_jour: 80,
      created_by_id: 'usr_cap',
      created_by_nom: 'Caporal',
      created_at: '2026-11-17T08:00:00.000Z',
      activites: [],
    },
  ];

  // 3A. Mode DEDUCTION_BASE_QUINZAINE
  const roulBase = computeRoulementQuinzaineSummary({
    ouvriers,
    pointages,
    domaines: DEFAULT_DOMAINES,
    serres: DEFAULT_SERRES,
    startDate: '2026-11-16',
    endDate: '2026-11-30',
    deductionMode: 'DEDUCTION_BASE_QUINZAINE',
  });
  assert.equal(roulBase.length, 1);
  assert.equal(roulBase[0].joursPresents, 1);
  assert.equal(roulBase[0].joursAbsents, 1);
  assert.equal(roulBase[0].joursAbsentsRemplaces, 1);
  assert.equal(roulBase[0].montantBrutTravaille, 100);
  assert.equal(roulBase[0].montantBrutBase, 200);
  assert.equal(roulBase[0].totalPayeAuxRemplacants, 90);
  assert.equal(roulBase[0].totalChargeRemplacementDeduit, 90);
  assert.equal(roulBase[0].montantNetTitulaire, 110);

  // 3B. Mode DEDUCTION_SUR_GAINS
  const roulSurGains = computeRoulementQuinzaineSummary({
    ouvriers,
    pointages,
    domaines: DEFAULT_DOMAINES,
    serres: DEFAULT_SERRES,
    startDate: '2026-11-16',
    endDate: '2026-11-30',
    deductionMode: 'DEDUCTION_SUR_GAINS',
  });
  assert.equal(roulSurGains[0].montantBrutBase, 100);
  assert.equal(roulSurGains[0].totalChargeRemplacementDeduit, 90);
  assert.equal(roulSurGains[0].montantNetTitulaire, 10);

  // 4. DÉTAIL PAR SERRE & TÂCHES + CONSERVATION EXACTE DES COÛTS
  const serreBreakdown = computePerSerreDetailedBreakdown({
    ouvriers,
    pointages,
    domaines: DEFAULT_DOMAINES,
    serres: DEFAULT_SERRES,
    startDate: '2026-11-16',
    endDate: '2026-11-30',
    deductionMode: 'DEDUCTION_BASE_QUINZAINE',
  });

  assert.equal(serreBreakdown.length, 2, 'Serre 1 et Serre 2 présentes');
  const s1 = serreBreakdown.find((s) => s.serreId === 'serre_1')!;
  const s2 = serreBreakdown.find((s) => s.serreId === 'serre_2')!;

  // Serre 1 doit contenir 2 tâches : Roulement (1er) et Ébourgeonnage
  assert.equal(s1.tasks.length, 2);
  assert.equal(s1.tasks[0].taskLabel, 'Roulement');
  assert.equal(s1.tasks[1].taskLabel, 'Ébourgeonnage');

  const s1Roulement = s1.tasks[0];
  assert.equal(s1Roulement.workerLines.length, 2); // Titulaire + Remplaçant
  assert.equal(s1Roulement.workerLines[0].roleType, 'TITULAIRE_ROULEMENT');
  assert.equal(s1Roulement.workerLines[0].deductionRemplacement, 45);
  assert.equal(s1Roulement.workerLines[0].montantNetSerre, 55); // (200-90)/2 = 55
  assert.equal(s1Roulement.workerLines[1].roleType, 'REMPLACANT_ROULEMENT');
  assert.equal(s1Roulement.workerLines[1].remplaceDeNom, 'ALAMI MOHAMED');
  assert.equal(s1Roulement.workerLines[1].montantNetSerre, 45);

  const s1Ebourg = s1.tasks[1];
  assert.equal(s1Ebourg.totalNet, 80);

  // Coût total Serre 1 = 55 + 45 + 80 = 180 DH
  assert.equal(s1.totalCoutSerre, 180);
  // Coût total Serre 2 = 55 + 45 = 100 DH
  assert.equal(s2.totalCoutSerre, 100);

  const grandTotalSerres = Math.round(
    serreBreakdown.reduce((sum, s) => sum + s.totalCoutSerre, 0) * 100
  ) / 100;
  const expectedNetPayroll = 110 + 90 + 80; // Titulaire net + Remplaçant + Ébourgeonnage
  assert.equal(
    grandTotalSerres,
    expectedNetPayroll,
    'Conservation stricte : somme des coûts par serre === paie nette totale (280 DH)'
  );
  console.log('✓ Roulement Quinzaine, déduction remplacement & coût détaillé par serre/tâche OK');

  // ---------------------------------------------------------------------------
  // 5. EXPORT EXCEL 7 FEUILLES (INCLUANT DÉTAIL SERRES PAR TÂCHE & ROULEMENT)
  // ---------------------------------------------------------------------------
  const { wb, officialTotalDH } = buildContractuellesWorkbook({
    pointages,
    allOuvriers: ouvriers,
    date: '2026-11-Q2',
    domaines: DEFAULT_DOMAINES,
    serres: DEFAULT_SERRES,
    deductionMode: 'DEDUCTION_BASE_QUINZAINE',
  });
  assert.equal(officialTotalDH, 270); // Somme pointages bruts validés (100 + 90 + 80)
  assert.deepEqual(wb.SheetNames, [
    '1. Récapitulatif',
    '2. Pointage Détaillé',
    '3. Rémunérations',
    '4. Récapitulatif Serres',
    '5. Historique Ouvrier',
    '6. Détail Serres par Tâche',
    '7. Roulement Quinzaine',
  ]);

  const sheet6 = XLSX.utils.sheet_to_json<Record<string, any>>(
    wb.Sheets['6. Détail Serres par Tâche']
  );
  assert.ok(sheet6.length >= 5, 'Feuille 6 contient les lignes détaillées par serre et tâche');
  assert.ok(sheet6.some((r) => r['Tâche'] === 'Ébourgeonnage' && r['Serre'] === 'Serre 1'));

  const sheet7 = XLSX.utils.sheet_to_json<Record<string, any>>(
    wb.Sheets['7. Roulement Quinzaine']
  );
  assert.equal(sheet7.length, 1);
  assert.equal(sheet7[0]['Net Titulaire (DH)'], 110);
  assert.equal(sheet7[0]['Déduction Remplacements (DH)'], 90);
  console.log('✓ Export Excel 7 feuilles (Détail Serres par Tâche + Roulement Quinzaine) OK');
  console.log('=== TOUS LES TESTS ROULEMENT / SERRE / IMPORT SONT PASSÉS ===');
}

runTests();
