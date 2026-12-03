import {
  ContractuelActivite,
  ContractuelOuvrier,
  ContractuelPointage,
  ContractuelRemplacementDetail,
  ContractuelRoulementWorkerSummary,
  ContractuelSerreDetailedSummary,
  ContractuelSerreTaskBreakdown,
  ContractuelSerreTaskWorkerLine,
  Domaine,
  QuinzaineCode,
  RoulementDeductionMode,
  Serre,
  StatutValidationContractuel,
} from '../types';
import { getSerresForDomaine } from '../services/storage';
import { hydrateContractuelOuvrier, hydrateContractuelPointage } from './contractuelMeta';
import {
  getOfficialPointageMontant,
  getProposedPointageMontant,
  normalizeStatutValidation,
  roundAmount,
} from './contractuelWorkflow';
import { getTodayIsoDate } from './dateUtils';

function stripAccentsUpper(value?: string | null): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function getQuinzaineBounds(
  yearMonth: string,
  quinzaine: QuinzaineCode
): { startDate: string; endDate: string; label: string; ref: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(String(yearMonth || '').trim());
  const now = new Date();
  const year = m ? parseInt(m[1], 10) : now.getFullYear();
  const month = m ? parseInt(m[2], 10) : now.getMonth() + 1;
  const ym = `${year}-${String(month).padStart(2, '0')}`;

  if (quinzaine === 'Q1') {
    return {
      startDate: `${ym}-01`,
      endDate: `${ym}-15`,
      label: `1ère Quinzaine (${ym} : 01 → 15)`,
      ref: `${ym}-Q1`,
    };
  }

  const lastDay = new Date(year, month, 0).getDate();
  return {
    startDate: `${ym}-16`,
    endDate: `${ym}-${String(lastDay).padStart(2, '0')}`,
    label: `2ème Quinzaine (${ym} : 16 → ${lastDay})`,
    ref: `${ym}-Q2`,
  };
}

export function getQuinzaineFromDate(dateIso: string): {
  yearMonth: string;
  quinzaine: QuinzaineCode;
  ref: string;
  startDate: string;
  endDate: string;
} {
  const clean = String(dateIso || '').slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) {
    const today = getTodayIsoDate();
    return getQuinzaineFromDate(today);
  }
  const ym = `${m[1]}-${m[2]}`;
  const day = parseInt(m[3], 10);
  const q: QuinzaineCode = day <= 15 ? 'Q1' : 'Q2';
  const bounds = getQuinzaineBounds(ym, q);
  return {
    yearMonth: ym,
    quinzaine: q,
    ref: bounds.ref,
    startDate: bounds.startDate,
    endDate: bounds.endDate,
  };
}

export function normalizeContractuelTaskLabel(rawTask?: string | null): {
  key: string;
  label: string;
  isRoulement: boolean;
} {
  const raw = String(rawTask || '').trim();
  const upper = stripAccentsUpper(raw);

  if (!upper || upper === 'PRESTATION CONTRACTUELLE' || upper === 'TACHE CONTRACTUELLE') {
    return { key: 'TACHE_CONTRACTUELLE', label: 'Tâche contractuelle', isRoulement: false };
  }
  if (upper.includes('ROULEMENT') || upper.includes('ROUL')) {
    return { key: 'ROULEMENT', label: 'Roulement', isRoulement: true };
  }
  if (upper.includes('EBOURGEON') || upper.includes('EBOURGON') || upper.includes('EBOURG')) {
    return { key: 'EBOURGEONNAGE', label: 'Ébourgeonnage', isRoulement: false };
  }
  if (upper.includes('EFFEUIL')) {
    return { key: 'EFFEUILLAGE', label: 'Effeuillage', isRoulement: false };
  }
  if (upper.includes('ATTACH') || upper.includes('PALISS') || upper.includes('FICELL')) {
    return { key: 'ATTACHE_PALISSAGE', label: 'Attache / Palissage', isRoulement: false };
  }
  if (upper.includes('RECOLT')) {
    return { key: 'RECOLTE', label: 'Récolte', isRoulement: false };
  }
  if (upper.includes('TRAITEMENT') || /\bTTT\b/.test(upper)) {
    return { key: 'TRAITEMENT', label: 'Traitement (TTT)', isRoulement: false };
  }
  if (upper.includes('NETTOY')) {
    return { key: 'NETTOYAGE', label: 'Nettoyage', isRoulement: false };
  }
  if (upper.includes('PLANT')) {
    return { key: 'PLANTATION', label: 'Plantation', isRoulement: false };
  }

  return {
    key: upper.replace(/[^A-Z0-9]+/g, '_'),
    label: raw,
    isRoulement: false,
  };
}

/**
 * Répartition exacte au centime sans perte ni double-comptage sur N cibles.
 */
export function splitAmountExactCents(totalDH: number, count: number): number[] {
  if (count <= 0) return [];
  const totalCents = Math.round(Math.max(0, Number(totalDH) || 0) * 100);
  if (count === 1) return [totalCents / 100];
  const baseCents = Math.floor(totalCents / count);
  let remainder = totalCents - baseCents * count;
  const res: number[] = [];
  for (let i = 0; i < count; i++) {
    const extra = remainder > 0 ? 1 : 0;
    if (remainder > 0) remainder--;
    res.push((baseCents + extra) / 100);
  }
  return res;
}

export function resolveEffectivePointageAmount(
  ptg: Partial<ContractuelPointage>,
  includeUnvalidated: boolean = false
): number {
  if (!ptg || !ptg.present) return 0;
  const statut = normalizeStatutValidation(ptg.statut_validation);
  if (statut === 'VALIDE') {
    return getOfficialPointageMontant(ptg);
  }
  if (!includeUnvalidated || statut === 'REFUSE') {
    return 0;
  }
  return getProposedPointageMontant(ptg, Number(ptg.tarif_initial) || 0);
}

export function isWorkerFixedRoulement(worker: ContractuelOuvrier): boolean {
  const h = hydrateContractuelOuvrier(worker);
  if (h.roulement_fixe) return true;
  const tache = stripAccentsUpper(h.tache_habituelle || h.notes || '');
  return tache.includes('ROULEMENT');
}

function getDomaineCode(domaineId: string, domaines: Domaine[]): string {
  const dom = domaines.find((d) => d.id === domaineId);
  if (dom?.nom) return dom.nom.toUpperCase();
  return String(domaineId || 'dom_d2').replace(/^dom_/i, '').toUpperCase();
}

export function resolveSerresForIdsOrNames(
  ids: string[] | undefined,
  names: string[] | undefined,
  textFallback: string | null | undefined,
  domaineId: string,
  serres: Serre[],
  domaines: Domaine[]
): Serre[] {
  const domainSerres = getSerresForDomaine(serres, domaineId, domaines);
  const allActive = (serres || []).filter((s) => s.actif !== false);
  const matched: Serre[] = [];
  const seen = new Set<string>();

  const pushMatch = (s?: Serre | null) => {
    if (s && !seen.has(s.id)) {
      seen.add(s.id);
      matched.push(s);
    }
  };

  if (Array.isArray(ids) && ids.length > 0) {
    ids.forEach((rawId) => {
      const id = String(rawId || '').trim();
      if (!id) return;
      const found =
        domainSerres.find((s) => s.id === id) ||
        allActive.find((s) => s.id === id);
      pushMatch(found);
    });
  }

  if (matched.length === 0 && Array.isArray(names) && names.length > 0) {
    names.forEach((rawName) => {
      const clean = stripAccentsUpper(rawName);
      if (!clean || clean === 'NON AFFECTEE') return;
      if (clean === 'TOUTES LES SERRES') {
        domainSerres.forEach(pushMatch);
        return;
      }
      const found = domainSerres.find(
        (s) => stripAccentsUpper(s.nom) === clean || stripAccentsUpper(s.code) === clean
      );
      if (found) {
        pushMatch(found);
      } else {
        const numM = clean.match(/(?:S|SERRE)[_\s-]*0*(\d+)$/) || clean.match(/0*(\d+)$/);
        if (numM?.[1]) {
          const n = parseInt(numM[1], 10);
          const byNum = domainSerres.find((s) => {
            const sm = stripAccentsUpper(s.code).match(/(?:S|SERRE)[_\s-]*0*(\d+)$/);
            return sm?.[1] && parseInt(sm[1], 10) === n;
          });
          pushMatch(byNum);
        }
      }
    });
  }

  if (matched.length === 0 && textFallback) {
    const cleanText = stripAccentsUpper(textFallback);
    if (cleanText === 'TOUTES LES SERRES' || cleanText === 'TOUTES SERRES') {
      domainSerres.forEach(pushMatch);
    } else {
      const tokens = String(textFallback)
        .split(/[,;+/&|]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      tokens.forEach((tok) => {
        const normTok = stripAccentsUpper(tok);
        const direct = domainSerres.find(
          (s) => stripAccentsUpper(s.nom) === normTok || stripAccentsUpper(s.code) === normTok
        );
        if (direct) {
          pushMatch(direct);
          return;
        }
        const numM = normTok.match(/(?:S|SERRE)[_\s-]*0*(\d+)$/) || normTok.match(/0*(\d+)$/);
        if (numM?.[1]) {
          const n = parseInt(numM[1], 10);
          const byNum = domainSerres.find((s) => {
            const sm = stripAccentsUpper(s.code).match(/(?:S|SERRE)[_\s-]*0*(\d+)$/);
            return sm?.[1] && parseInt(sm[1], 10) === n;
          });
          pushMatch(byNum);
        }
      });
    }
  }

  return matched;
}

export function getWorkerFixedSerres(
  ouvrier: ContractuelOuvrier,
  domaines: Domaine[],
  serres: Serre[]
): Serre[] {
  const h = hydrateContractuelOuvrier(ouvrier);
  const ids =
    Array.isArray(h.serres_ids) && h.serres_ids.length > 0
      ? h.serres_ids
      : h.serre_id
      ? [h.serre_id]
      : [];
  return resolveSerresForIdsOrNames(
    ids,
    h.serres_noms,
    h.serres_texte,
    h.domaine_id,
    serres,
    domaines
  );
}

export interface RoulementEngineParams {
  ouvriers: ContractuelOuvrier[];
  pointages: ContractuelPointage[];
  domaines: Domaine[];
  serres: Serre[];
  startDate?: string;
  endDate?: string;
  deductionMode?: RoulementDeductionMode;
  includeUnvalidated?: boolean;
}

function filterPointagesByRange(
  pointages: ContractuelPointage[],
  startDate?: string,
  endDate?: string
): ContractuelPointage[] {
  return (pointages || [])
    .map((p) => hydrateContractuelPointage(p))
    .filter((p) => {
      const d = String(p.date || '').slice(0, 10);
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    });
}

function getPointageReplacementCharge(
  repPtg: ContractuelPointage,
  includeUnvalidated: boolean
): number {
  const effectivePay = resolveEffectivePointageAmount(repPtg, includeUnvalidated);
  if (effectivePay <= 0) return 0;
  if (
    repPtg.remplacement_charge_dh !== undefined &&
    repPtg.remplacement_charge_dh !== null &&
    Number(repPtg.remplacement_charge_dh) > 0
  ) {
    return roundAmount(Math.min(effectivePay, Number(repPtg.remplacement_charge_dh)));
  }
  return roundAmount(effectivePay);
}

/**
 * Calcule le bilan Roulement sur la quinzaine (ou plage de dates) :
 * - Titulaires fixes de serres
 * - Jours présents / absents / remplacements
 * - Montants payés aux remplaçants et déductions appliquées au titulaire
 */
export function computeRoulementQuinzaineSummary(
  params: RoulementEngineParams
): ContractuelRoulementWorkerSummary[] {
  const {
    ouvriers,
    pointages,
    domaines,
    serres,
    startDate,
    endDate,
    deductionMode = 'DEDUCTION_BASE_QUINZAINE',
    includeUnvalidated = false,
  } = params;

  const periodPointages = filterPointagesByRange(pointages, startDate, endDate);
  const hydratedOuvriers = (ouvriers || []).map((o) => hydrateContractuelOuvrier(o));

  // Indexer les remplacements déclarés par titulaire remplacé
  const replacementsByTitulaire = new Map<string, ContractuelPointage[]>();
  const roulementParticipantIds = new Set<string>();

  for (const ptg of periodPointages) {
    if (ptg.present && ptg.est_remplacement_roulement && ptg.remplacement_de_ouvrier_id) {
      roulementParticipantIds.add(ptg.remplacement_de_ouvrier_id);
      const list = replacementsByTitulaire.get(ptg.remplacement_de_ouvrier_id) || [];
      list.push(ptg);
      replacementsByTitulaire.set(ptg.remplacement_de_ouvrier_id, list);
    }
    const taskNorm = normalizeContractuelTaskLabel(
      ptg.taches_texte || ptg.taches_noms?.join(', ') || ptg.activites?.[0]?.tache_nom
    );
    if (taskNorm.isRoulement && ptg.ouvrier_id && !ptg.est_remplacement_roulement) {
      roulementParticipantIds.add(ptg.ouvrier_id);
    }
  }

  const targetTitulaires = hydratedOuvriers.filter(
    (o) => isWorkerFixedRoulement(o) || roulementParticipantIds.has(o.id)
  );

  return targetTitulaires.map((ouvrier) => {
    const fixedSerres = getWorkerFixedSerres(ouvrier, domaines, serres);
    const workerPtgs = periodPointages.filter((p) => p.ouvrier_id === ouvrier.id);
    const presentPtgs = workerPtgs.filter((p) => p.present);
    const absentPtgs = workerPtgs.filter((p) => !p.present);

    const presentDates = new Set(presentPtgs.map((p) => p.date));
    const absentDates = new Set(absentPtgs.map((p) => p.date));

    const repPtgs = replacementsByTitulaire.get(ouvrier.id) || [];
    const remplacements: ContractuelRemplacementDetail[] = [];
    const replacedDates = new Set<string>();
    const replacedOnlyNotPresentDates = new Set<string>();

    let totalPayeAuxRemplacants = 0;

    for (const repPtg of repPtgs) {
      const charge = getPointageReplacementCharge(repPtg, includeUnvalidated);
      const repStatut: StatutValidationContractuel = normalizeStatutValidation(repPtg.statut_validation);
      const repSerresResolved = resolveSerresForIdsOrNames(
        repPtg.remplacement_serres_ids?.length ? repPtg.remplacement_serres_ids : repPtg.serres_ids,
        repPtg.remplacement_serres_noms?.length ? repPtg.remplacement_serres_noms : repPtg.serres_noms,
        repPtg.serres_texte,
        repPtg.domaine_id,
        serres,
        domaines
      );
      const effectiveSerres = repSerresResolved.length > 0 ? repSerresResolved : fixedSerres;

      remplacements.push({
        date: repPtg.date,
        pointage_id: repPtg.id,
        remplacant_id: repPtg.ouvrier_id,
        remplacant_nom: repPtg.nom_complet,
        remplacant_matricule: repPtg.matricule,
        serres_ids: effectiveSerres.map((s) => s.id),
        serres_noms: effectiveSerres.map((s) => s.nom),
        montant_paye: charge,
        statut_validation: repStatut,
      });

      totalPayeAuxRemplacants = roundAmount(totalPayeAuxRemplacants + charge);
      replacedDates.add(repPtg.date);
      if (!presentDates.has(repPtg.date)) {
        replacedOnlyNotPresentDates.add(repPtg.date);
      }
      absentDates.add(repPtg.date);
    }

    const tarifJour = roundAmount(Number(ouvrier.prix_convenu) || 0);
    const forfaitQuinzaine =
      ouvrier.quinzaine_montant_forfait !== undefined &&
      ouvrier.quinzaine_montant_forfait !== null &&
      Number(ouvrier.quinzaine_montant_forfait) > 0
        ? roundAmount(Number(ouvrier.quinzaine_montant_forfait))
        : null;

    const montantBrutTravaille = roundAmount(
      presentPtgs.reduce((sum, p) => sum + resolveEffectivePointageAmount(p, includeUnvalidated), 0)
    );

    let montantBrutBase = montantBrutTravaille;
    let totalChargeRemplacementDeduit = 0;
    let montantNetTitulaire = montantBrutTravaille;

    if (deductionMode === 'DEDUCTION_BASE_QUINZAINE') {
      montantBrutBase =
        forfaitQuinzaine !== null
          ? forfaitQuinzaine
          : roundAmount(montantBrutTravaille + replacedOnlyNotPresentDates.size * tarifJour);
      totalChargeRemplacementDeduit = Math.min(montantBrutBase, totalPayeAuxRemplacants);
      montantNetTitulaire = roundAmount(Math.max(0, montantBrutBase - totalChargeRemplacementDeduit));
    } else if (deductionMode === 'DEDUCTION_SUR_GAINS') {
      montantBrutBase = montantBrutTravaille;
      totalChargeRemplacementDeduit = Math.min(montantBrutTravaille, totalPayeAuxRemplacants);
      montantNetTitulaire = roundAmount(Math.max(0, montantBrutTravaille - totalChargeRemplacementDeduit));
    } else {
      // JOURNALIER_SANS_DOUBLE_DEDUCTION : les jours absents valent déjà 0 DH sur le pointage
      montantBrutBase = montantBrutTravaille;
      totalChargeRemplacementDeduit = 0;
      montantNetTitulaire = montantBrutTravaille;
    }

    return {
      ouvrier,
      domaineId: ouvrier.domaine_id,
      domaineCode: getDomaineCode(ouvrier.domaine_id, domaines),
      fixedSerres: fixedSerres.map((s) => ({ id: s.id, nom: s.nom, code: s.code })),
      tarifJour,
      forfaitQuinzaine,
      joursPresents: presentDates.size,
      joursAbsents: absentDates.size,
      joursAbsentsRemplaces: replacedDates.size,
      montantBrutTravaille,
      montantBrutBase,
      totalChargeRemplacementDeduit: roundAmount(totalChargeRemplacementDeduit),
      montantNetTitulaire,
      totalPayeAuxRemplacants,
      remplacements: remplacements.sort((a, b) => a.date.localeCompare(b.date)),
    };
  });
}

interface InternalSerreBucket {
  serreId: string;
  serreNom: string;
  serreCode: string;
  serreOrdre: number;
  domaineId: string;
  domaineCode: string;
  titulairesMap: Map<string, { id: string; nom: string }>;
  tasksMap: Map<
    string,
    {
      taskKey: string;
      taskLabel: string;
      isRoulement: boolean;
      linesMap: Map<
        string,
        {
          workerId: string;
          nomComplet: string;
          matricule: string;
          roleType: 'TITULAIRE_ROULEMENT' | 'REMPLACANT_ROULEMENT' | 'STANDARD';
          remplaceDeNom?: string | null;
          dates: Set<string>;
          heuresCount: number;
          montantBrut: number;
          deductionRemplacement: number;
          montantNetSerre: number;
        }
      >;
    }
  >;
}

/**
 * Calcule le détail par Serre puis par Tâche (Roulement, Ébourgeonnage, etc.)
 * avec chaque ouvrier (Titulaire, Remplaçant de X, Standard) et le coût réel final par Serre.
 */
export function computePerSerreDetailedBreakdown(
  params: RoulementEngineParams
): ContractuelSerreDetailedSummary[] {
  const {
    ouvriers,
    pointages,
    domaines,
    serres,
    startDate,
    endDate,
    deductionMode = 'DEDUCTION_BASE_QUINZAINE',
    includeUnvalidated = false,
  } = params;

  const periodPointages = filterPointagesByRange(pointages, startDate, endDate);
  const hydratedOuvriers = (ouvriers || []).map((o) => hydrateContractuelOuvrier(o));
  const workerMap = new Map<string, ContractuelOuvrier>(hydratedOuvriers.map((o) => [o.id, o]));
  const roulementSummaries = computeRoulementQuinzaineSummary({
    ouvriers: hydratedOuvriers,
    pointages: periodPointages,
    domaines,
    serres,
    startDate,
    endDate,
    deductionMode,
    includeUnvalidated,
  });
  const roulementSummaryMap = new Map(roulementSummaries.map((r) => [r.ouvrier.id, r]));

  const serreBuckets = new Map<string, InternalSerreBucket>();

  const ensureSerreBucket = (
    serreId: string,
    serreNom: string,
    serreCode: string,
    serreOrdre: number,
    domaineId: string
  ): InternalSerreBucket => {
    const existing = serreBuckets.get(serreId);
    if (existing) return existing;
    const created: InternalSerreBucket = {
      serreId,
      serreNom,
      serreCode,
      serreOrdre,
      domaineId,
      domaineCode: getDomaineCode(domaineId, domaines),
      titulairesMap: new Map(),
      tasksMap: new Map(),
    };
    serreBuckets.set(serreId, created);
    return created;
  };

  const addSerreLine = (p: {
    serre: Serre | { id: string; nom: string; code: string; ordre: number; domaine_id?: string };
    domaineId: string;
    taskKey: string;
    taskLabel: string;
    isRoulement: boolean;
    workerId: string;
    nomComplet: string;
    matricule: string;
    roleType: 'TITULAIRE_ROULEMENT' | 'REMPLACANT_ROULEMENT' | 'STANDARD';
    remplaceDeNom?: string | null;
    date: string;
    heures: number;
    brut: number;
    deduction: number;
    net: number;
  }) => {
    const bucket = ensureSerreBucket(
      p.serre.id,
      p.serre.nom,
      p.serre.code,
      p.serre.ordre ?? 999,
      p.serre.domaine_id || p.domaineId
    );
    let taskEntry = bucket.tasksMap.get(p.taskKey);
    if (!taskEntry) {
      taskEntry = {
        taskKey: p.taskKey,
        taskLabel: p.taskLabel,
        isRoulement: p.isRoulement,
        linesMap: new Map(),
      };
      bucket.tasksMap.set(p.taskKey, taskEntry);
    }
    const lineKey = `${p.workerId}__${p.roleType}__${p.remplaceDeNom || ''}`;
    let line = taskEntry.linesMap.get(lineKey);
    if (!line) {
      line = {
        workerId: p.workerId,
        nomComplet: p.nomComplet,
        matricule: p.matricule,
        roleType: p.roleType,
        remplaceDeNom: p.remplaceDeNom || null,
        dates: new Set<string>(),
        heuresCount: 0,
        montantBrut: 0,
        deductionRemplacement: 0,
        montantNetSerre: 0,
      };
      taskEntry.linesMap.set(lineKey, line);
    }
    if (p.date) line.dates.add(p.date);
    line.heuresCount = roundAmount(line.heuresCount + (Number(p.heures) || 0));
    line.montantBrut = roundAmount(line.montantBrut + p.brut);
    line.deductionRemplacement = roundAmount(line.deductionRemplacement + p.deduction);
    line.montantNetSerre = roundAmount(line.montantNetSerre + p.net);
  };

  // Enregistrer les titulaires fixes sur leurs serres fixes (même s'il n'y a pas encore de pointage ou en cas d'absence totale)
  for (const rSum of roulementSummaries) {
    if (!isWorkerFixedRoulement(rSum.ouvrier)) continue;
    const fSerres = getWorkerFixedSerres(rSum.ouvrier, domaines, serres);
    fSerres.forEach((s) => {
      const b = ensureSerreBucket(s.id, s.nom, s.code, s.ordre, s.domaine_id || rSum.domaineId);
      b.titulairesMap.set(rSum.ouvrier.id, {
        id: rSum.ouvrier.id,
        nom: rSum.ouvrier.nom_complet,
      });
    });
  }

  // Allouer la contribution Roulement de chaque titulaire ayant un delta base/déduction ou forfait
  // Principe comptable exact :
  // - Pour chaque pointage présent : on répartit ses activités sur leurs tâches & serres.
  // - Si le titulaire a une différence (montantNetTitulaire - montantBrutTravaille != 0, par ex. forfait quinzaine ou déduction remplacement sur base),
  //   on injecte l'ajustement net sur ses serres fixes en tâche "Roulement" afin que la somme sur les serres corresponde exactement à sa paie nette.
  const allocatedTitulaireRoulementCash = new Map<string, number>();

  for (const ptg of periodPointages) {
    if (!ptg.present) continue;
    const effectivePtgAmount = resolveEffectivePointageAmount(ptg, includeUnvalidated);
    if (effectivePtgAmount <= 0) continue;

    const worker = workerMap.get(ptg.ouvrier_id);
    const isReplacement = Boolean(ptg.est_remplacement_roulement && ptg.remplacement_de_ouvrier_id);
    const titulaireReplaced = isReplacement
      ? workerMap.get(ptg.remplacement_de_ouvrier_id!)
      : undefined;

    const acts = Array.isArray(ptg.activites) && ptg.activites.length > 0 ? ptg.activites : null;

    if (acts) {
      // S'assurer que le total des activités respecte exactement effectivePtgAmount (au prorata si modifié par Admin)
      const rawActsSum = acts.reduce((s, a) => s + (Number(a.montant_total) || 0), 0);
      const actAmounts =
        rawActsSum > 0
          ? acts.map((a) => roundAmount(((Number(a.montant_total) || 0) / rawActsSum) * effectivePtgAmount))
          : splitAmountExactCents(effectivePtgAmount, acts.length);

      // Corriger l'écart d'arrondi sur la dernière activité
      const currentActTotal = actAmounts.reduce((s, v) => s + v, 0);
      const diff = roundAmount(effectivePtgAmount - currentActTotal);
      if (Math.abs(diff) >= 0.01 && actAmounts.length > 0) {
        actAmounts[actAmounts.length - 1] = roundAmount(actAmounts[actAmounts.length - 1] + diff);
      }

      acts.forEach((act, idx) => {
        const actAmount = actAmounts[idx] ?? 0;
        const rawTaskLabel = isReplacement
          ? 'Roulement'
          : act.tache_nom || ptg.taches_texte || ptg.taches_noms?.[0] || worker?.tache_habituelle || 'Tâche contractuelle';
        const taskNorm = normalizeContractuelTaskLabel(rawTaskLabel);

        const targetSerres = resolveSerresForIdsOrNames(
          isReplacement && ptg.remplacement_serres_ids?.length
            ? ptg.remplacement_serres_ids
            : act.serres_ids?.length
            ? act.serres_ids
            : act.serre_id
            ? [act.serre_id]
            : ptg.serres_ids,
          isReplacement && ptg.remplacement_serres_noms?.length
            ? ptg.remplacement_serres_noms
            : act.serres_noms?.length
            ? act.serres_noms
            : ptg.serres_noms,
          act.serres_texte || act.serre_nom || ptg.serres_texte,
          act.domaine_id || ptg.domaine_id,
          serres,
          domaines
        );

        const fallbackSerres =
          targetSerres.length > 0
            ? targetSerres
            : [
                {
                  id: `non_affectee_${ptg.domaine_id}`,
                  nom: 'Non affectée',
                  code: 'N/A',
                  ordre: 9999,
                  domaine_id: ptg.domaine_id,
                },
              ];

        const shares = splitAmountExactCents(actAmount, fallbackSerres.length);
        const hoursSplit = ptg.duree_heures
          ? roundAmount(ptg.duree_heures / (acts.length * fallbackSerres.length))
          : 0;

        fallbackSerres.forEach((s, sIdx) => {
          const shareAmount = shares[sIdx] ?? 0;
          const roleType: 'TITULAIRE_ROULEMENT' | 'REMPLACANT_ROULEMENT' | 'STANDARD' = isReplacement
            ? 'REMPLACANT_ROULEMENT'
            : taskNorm.isRoulement && worker && isWorkerFixedRoulement(worker)
            ? 'TITULAIRE_ROULEMENT'
            : 'STANDARD';

          if (roleType === 'TITULAIRE_ROULEMENT') {
            allocatedTitulaireRoulementCash.set(
              ptg.ouvrier_id,
              roundAmount((allocatedTitulaireRoulementCash.get(ptg.ouvrier_id) || 0) + shareAmount)
            );
          }

          addSerreLine({
            serre: s,
            domaineId: act.domaine_id || ptg.domaine_id,
            taskKey: taskNorm.key,
            taskLabel: taskNorm.label,
            isRoulement: taskNorm.isRoulement,
            workerId: ptg.ouvrier_id,
            nomComplet: ptg.nom_complet || worker?.nom_complet || 'Ouvrier',
            matricule: ptg.matricule || worker?.matricule || '',
            roleType,
            remplaceDeNom: isReplacement
              ? ptg.remplacement_de_nom || titulaireReplaced?.nom_complet || 'Titulaire absent'
              : null,
            date: ptg.date,
            heures: hoursSplit,
            brut: shareAmount,
            deduction: 0,
            net: shareAmount,
          });
        });
      });
    } else {
      const taskNames =
        isReplacement
          ? ['Roulement']
          : Array.isArray(ptg.taches_noms) && ptg.taches_noms.length > 0
          ? ptg.taches_noms
          : ptg.taches_texte
          ? ptg.taches_texte.split(/[,;]+/).map((t) => t.trim()).filter(Boolean)
          : [worker?.tache_habituelle || 'Tâche contractuelle'];

      const taskShares = splitAmountExactCents(effectivePtgAmount, taskNames.length);
      const targetSerres = resolveSerresForIdsOrNames(
        isReplacement && ptg.remplacement_serres_ids?.length ? ptg.remplacement_serres_ids : ptg.serres_ids,
        isReplacement && ptg.remplacement_serres_noms?.length ? ptg.remplacement_serres_noms : ptg.serres_noms,
        ptg.serres_texte,
        ptg.domaine_id,
        serres,
        domaines
      );

      const fallbackSerres =
        targetSerres.length > 0
          ? targetSerres
          : worker
          ? getWorkerFixedSerres(worker, domaines, serres)
          : [];

      const effectiveSerres =
        fallbackSerres.length > 0
          ? fallbackSerres
          : [
              {
                id: `non_affectee_${ptg.domaine_id}`,
                nom: 'Non affectée',
                code: 'N/A',
                ordre: 9999,
                domaine_id: ptg.domaine_id,
              },
            ];

      taskNames.forEach((rawTaskName, tIdx) => {
        const taskNorm = normalizeContractuelTaskLabel(rawTaskName);
        const serreShares = splitAmountExactCents(taskShares[tIdx] ?? 0, effectiveSerres.length);
        const hoursSplit = ptg.duree_heures
          ? roundAmount(ptg.duree_heures / (taskNames.length * effectiveSerres.length))
          : 0;

        effectiveSerres.forEach((s, sIdx) => {
          const shareAmount = serreShares[sIdx] ?? 0;
          const roleType: 'TITULAIRE_ROULEMENT' | 'REMPLACANT_ROULEMENT' | 'STANDARD' = isReplacement
            ? 'REMPLACANT_ROULEMENT'
            : taskNorm.isRoulement && worker && isWorkerFixedRoulement(worker)
            ? 'TITULAIRE_ROULEMENT'
            : 'STANDARD';

          if (roleType === 'TITULAIRE_ROULEMENT') {
            allocatedTitulaireRoulementCash.set(
              ptg.ouvrier_id,
              roundAmount((allocatedTitulaireRoulementCash.get(ptg.ouvrier_id) || 0) + shareAmount)
            );
          }

          addSerreLine({
            serre: s,
            domaineId: ptg.domaine_id,
            taskKey: taskNorm.key,
            taskLabel: taskNorm.label,
            isRoulement: taskNorm.isRoulement,
            workerId: ptg.ouvrier_id,
            nomComplet: ptg.nom_complet || worker?.nom_complet || 'Ouvrier',
            matricule: ptg.matricule || worker?.matricule || '',
            roleType,
            remplaceDeNom: isReplacement
              ? ptg.remplacement_de_nom || titulaireReplaced?.nom_complet || 'Titulaire absent'
              : null,
            date: ptg.date,
            heures: hoursSplit,
            brut: shareAmount,
            deduction: 0,
            net: shareAmount,
          });
        });
      });
    }
  }

  // Appliquer l'impact net Roulement (forfait quinzaine / base remplacée moins déductions de remplacement)
  // sur les serres fixes des titulaires afin que les montants affichés par serre reflètent la déduction exacte
  for (const rSum of roulementSummaries) {
    if (!isWorkerFixedRoulement(rSum.ouvrier)) continue;
    const fSerres = getWorkerFixedSerres(rSum.ouvrier, domaines, serres);
    if (fSerres.length === 0) continue;

    const netDelta = Math.round((rSum.montantNetTitulaire - rSum.montantBrutTravaille) * 100) / 100;
    const deductionTotal = rSum.totalChargeRemplacementDeduit;
    if (Math.abs(netDelta) < 0.01 && deductionTotal <= 0) continue;

    const brutExtra = Math.round((rSum.montantBrutBase - rSum.montantBrutTravaille) * 100) / 100;
    const brutExtraShares =
      brutExtra >= 0
        ? splitAmountExactCents(brutExtra, fSerres.length)
        : splitAmountExactCents(-brutExtra, fSerres.length).map((v) => -v);
    const dedShares = splitAmountExactCents(deductionTotal, fSerres.length);

    fSerres.forEach((s, idx) => {
      const bExtra = brutExtraShares[idx] ?? 0;
      const dShare = dedShares[idx] ?? 0;
      const netShare = Math.round((bExtra - dShare) * 100) / 100;

      const bucket = ensureSerreBucket(s.id, s.nom, s.code, s.ordre, s.domaine_id || rSum.domaineId);
      let taskEntry = bucket.tasksMap.get('ROULEMENT');
      if (!taskEntry) {
        taskEntry = {
          taskKey: 'ROULEMENT',
          taskLabel: 'Roulement',
          isRoulement: true,
          linesMap: new Map(),
        };
        bucket.tasksMap.set('ROULEMENT', taskEntry);
      }

      const lineKey = `${rSum.ouvrier.id}__TITULAIRE_ROULEMENT__`;
      let line = taskEntry.linesMap.get(lineKey);
      if (!line) {
        line = {
          workerId: rSum.ouvrier.id,
          nomComplet: rSum.ouvrier.nom_complet,
          matricule: rSum.ouvrier.matricule,
          roleType: 'TITULAIRE_ROULEMENT',
          remplaceDeNom: null,
          dates: new Set<string>(),
          heuresCount: 0,
          montantBrut: 0,
          deductionRemplacement: 0,
          montantNetSerre: 0,
        };
        taskEntry.linesMap.set(lineKey, line);
      }
      line.montantBrut = Math.round((line.montantBrut + bExtra) * 100) / 100;
      line.deductionRemplacement = roundAmount(line.deductionRemplacement + dShare);
      line.montantNetSerre = Math.round((line.montantNetSerre + netShare) * 100) / 100;
    });
  }

  const summaries: ContractuelSerreDetailedSummary[] = Array.from(serreBuckets.values()).map((b) => {
    const tasks: ContractuelSerreTaskBreakdown[] = Array.from(b.tasksMap.values())
      .map((t) => {
        const workerLines: ContractuelSerreTaskWorkerLine[] = Array.from(t.linesMap.values())
          .map((l) => ({
            workerId: l.workerId,
            nomComplet: l.nomComplet,
            matricule: l.matricule,
            roleType: l.roleType,
            remplaceDeNom: l.remplaceDeNom,
            joursCount: l.dates.size,
            heuresCount: l.heuresCount,
            montantBrut: roundAmount(l.montantBrut),
            deductionRemplacement: roundAmount(l.deductionRemplacement),
            montantNetSerre: Math.round(l.montantNetSerre * 100) / 100,
            dates: Array.from(l.dates).sort(),
          }))
          .sort((a, z) => {
            // Titulaire d'abord, puis remplaçants, puis standard
            const rank = { TITULAIRE_ROULEMENT: 0, REMPLACANT_ROULEMENT: 1, STANDARD: 2 };
            if (rank[a.roleType] !== rank[z.roleType]) return rank[a.roleType] - rank[z.roleType];
            return a.nomComplet.localeCompare(z.nomComplet);
          });

        const totalBrut = roundAmount(workerLines.reduce((s, l) => s + l.montantBrut, 0));
        const totalDeductions = roundAmount(
          workerLines.reduce((s, l) => s + l.deductionRemplacement, 0)
        );
        const totalNet = Math.round(
          workerLines.reduce((s, l) => s + l.montantNetSerre, 0) * 100
        ) / 100;

        return {
          taskKey: t.taskKey,
          taskLabel: t.taskLabel,
          isRoulement: t.isRoulement,
          totalBrut,
          totalDeductions,
          totalNet,
          workerLines,
        };
      })
      .sort((a, z) => {
        if (a.isRoulement !== z.isRoulement) return a.isRoulement ? -1 : 1;
        return z.totalNet - a.totalNet;
      });

    const distinctWorkers = new Set<string>();
    let interventions = 0;
    tasks.forEach((t) => {
      t.workerLines.forEach((l) => {
        distinctWorkers.add(l.workerId);
        interventions += Math.max(1, l.joursCount);
      });
    });

    const totalCoutSerre = roundAmount(tasks.reduce((s, t) => s + t.totalNet, 0));

    return {
      serreId: b.serreId,
      serreNom: b.serreNom,
      serreCode: b.serreCode,
      domaineId: b.domaineId,
      domaineCode: b.domaineCode,
      titulairesRoulement: Array.from(b.titulairesMap.values()),
      tasks,
      nbOuvriersDistincts: distinctWorkers.size,
      nbInterventions: interventions,
      totalCoutSerre,
    };
  });

  // Tri par ordre de domaine (D2, D3, D5, D1, D4) puis par numéro de serre
  const domOrderMap = new Map(domaines.map((d, idx) => [d.id, d.ordre ?? idx + 1]));
  return summaries.sort((a, b) => {
    const domA = domOrderMap.get(a.domaineId) ?? 99;
    const domB = domOrderMap.get(b.domaineId) ?? 99;
    if (domA !== domB) return domA - domB;
    const numA = parseInt((a.serreCode.match(/(\d+)$/)?.[1] || '9999'), 10);
    const numB = parseInt((b.serreCode.match(/(\d+)$/)?.[1] || '9999'), 10);
    if (numA !== numB) return numA - numB;
    return a.serreNom.localeCompare(b.serreNom);
  });
}
