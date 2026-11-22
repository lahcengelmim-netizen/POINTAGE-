import * as XLSX from 'xlsx';
import {
  Domaine,
  Ouvrier,
  OuvrierDomaineAffectation,
  Serre,
  Tache,
  UserAccount,
} from '../types';
import * as storage from '../services/storage';
import { syncPointageQueueToSupabase, syncReferentielsQueueToSupabase } from '../services/supabaseSync';

export type WorkerMatchStatus = 'EXISTING_MATCHED' | 'AMBIGUOUS_DUPLICATE' | 'NEW_WORKER';

export interface ParsedContractuelImportRow {
  rowIndex: number; // 1-indexed Excel row number
  rawNomPrenom: string;
  rawOuvrierId?: string;
  rawDateTrava?: string;
  rawDT: string;
  rawSerreID: string;
  rawTaches: string;
  rawPrix: string | number;

  // Résolution Domaine
  resolvedDomaine: Domaine | null;
  dtCode: string;

  // Résolution Serre(s)
  resolvedSerres: Serre[];
  isToutesSerres: boolean;
  serreIdText: string;

  // Résolution Tâche
  parsedTacheCode: string;
  parsedTacheNom: string;
  resolvedTache: Tache | null;
  needsNewTache: boolean;

  // Résolution Prix
  prix: number | null;

  // Résolution Ouvrier
  workerGroupKey: string;
  matchStatus: WorkerMatchStatus;
  matchedOuvrier: Ouvrier | null;
  candidateOuvriers: Ouvrier[];
  /** Choix utilisateur pour AMBIGUOUS_DUPLICATE: 'create_new' ou ouvrier.id */
  manualResolution?: string;

  // Validation
  errors: string[];
  warnings: string[];
  isValid: boolean;
  selected: boolean;
}

export interface ParsedContractuelExcelSummary {
  formatDetected: 'COMPACT_5_COLS' | 'EXPORT_PAIEMENT_21_COLS' | 'UNKNOWN';
  sheetName: string;
  rows: ParsedContractuelImportRow[];
  stats: {
    totalRows: number;
    validRows: number;
    invalidRows: number;
    existingMatchedCount: number;
    ambiguousCount: number;
    newWorkersRowsCount: number;
    uniqueNewWorkersCount: number;
    uniqueExistingWorkersCount: number;
    domainesDetected: string[];
  };
  globalError?: string;
}

export function normalizeImportText(value?: string | number | null): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompactKey(value?: string | null): string {
  return normalizeImportText(value).replace(/\s+/g, '');
}

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

export function formatDomaineToDT(dom?: Domaine | null): string {
  if (!dom) return '';
  const nom = String(dom.nom || dom.id || '').trim().toUpperCase();
  const match = nom.match(/D0*(\d+)/i);
  if (match?.[1]) {
    return `D${match[1].padStart(3, '0')}`;
  }
  return nom;
}

export function resolveDomaineFromDT(rawDT: string, domaines: Domaine[]): Domaine | null {
  const clean = String(rawDT || '').trim().toUpperCase();
  if (!clean) return null;

  // Match direct id ou nom
  const direct = domaines.find(
    (d) =>
      d.id.toUpperCase() === clean ||
      d.nom.trim().toUpperCase() === clean ||
      formatDomaineToDT(d) === clean
  );
  if (direct) return direct;

  // Match numérique (ex: D002 -> 2 -> D2 / dom_d2)
  const numMatch = clean.match(/(\d+)/);
  if (numMatch?.[1]) {
    const num = parseInt(numMatch[1], 10);
    const byNum = domaines.find((d) => {
      const dm = `${d.nom} ${d.id}`.match(/D0*(\d+)/i);
      return dm?.[1] && parseInt(dm[1], 10) === num;
    });
    if (byNum) return byNum;
  }

  return null;
}

function getSerresForDomaine(serres: Serre[], domaineId: string): Serre[] {
  return serres.filter((s) => s.actif !== false && (!s.domaine_id || s.domaine_id === domaineId));
}

function parseSingleSerreToken(token: string, domaineSerres: Serre[]): Serre | null {
  const raw = token.trim().toUpperCase();
  if (!raw) return null;

  // Match direct code ou nom
  const direct = domaineSerres.find(
    (s) => s.code.trim().toUpperCase() === raw || s.nom.trim().toUpperCase() === raw
  );
  if (direct) return direct;

  // Extraire le numéro de serre après S / SERRE / D002S15 / D5-S23
  const sMatch = raw.match(/(?:^|[^A-Z])S(?:ERRE)?[\s_-]*0*(\d+)$/i) || raw.match(/(\d+)$/);
  if (sMatch?.[1]) {
    const targetNum = parseInt(sMatch[1], 10);
    const byNum = domaineSerres.find((s) => {
      const sm = `${s.code} ${s.nom}`.match(/(?:S|SERRE)[\s_-]*0*(\d+)/i) || s.code.match(/(\d+)$/);
      return sm?.[1] && parseInt(sm[1], 10) === targetNum;
    });
    if (byNum) return byNum;
  }

  return null;
}

export function resolveSerresInput(
  rawSerreID: string,
  domaine: Domaine | null,
  allSerres: Serre[]
): {
  resolvedSerres: Serre[];
  isToutesSerres: boolean;
  invalidTokens: string[];
  wrongDomaineTokens: string[];
} {
  const raw = String(rawSerreID || '').trim();
  if (!raw || !domaine) {
    return {
      resolvedSerres: [],
      isToutesSerres: false,
      invalidTokens: [],
      wrongDomaineTokens: [],
    };
  }

  const domaineSerres = getSerresForDomaine(allSerres, domaine.id);
  const norm = normalizeImportText(raw);
  if (norm === 'TOUTES LES SERRES' || norm === 'TOUTES SERRES' || norm === 'TOUTES') {
    return {
      resolvedSerres: domaineSerres,
      isToutesSerres: true,
      invalidTokens: [],
      wrongDomaineTokens: [],
    };
  }

  const tokens = raw
    .split(/[+,;/|]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const resolvedSerres: Serre[] = [];
  const seenIds = new Set<string>();
  const invalidTokens: string[] = [];
  const wrongDomaineTokens: string[] = [];

  for (const tok of tokens) {
    const matchedInDom = parseSingleSerreToken(tok, domaineSerres);
    if (matchedInDom) {
      if (!seenIds.has(matchedInDom.id)) {
        seenIds.add(matchedInDom.id);
        resolvedSerres.push(matchedInDom);
      }
      continue;
    }

    // Vérifier si la serre existe dans un AUTRE domaine pour donner un message explicite
    const otherDomMatch = parseSingleSerreToken(
      tok,
      allSerres.filter((s) => s.actif !== false)
    );
    if (otherDomMatch && otherDomMatch.domaine_id && otherDomMatch.domaine_id !== domaine.id) {
      wrongDomaineTokens.push(tok);
    } else {
      invalidTokens.push(tok);
    }
  }

  return {
    resolvedSerres,
    isToutesSerres: false,
    invalidTokens,
    wrongDomaineTokens,
  };
}

export function parseTacheInput(
  rawTaches: string,
  rawTacheTypeId: string,
  existingTaches: Tache[]
): {
  code: string;
  nom: string;
  resolvedTache: Tache | null;
  needsNewTache: boolean;
} {
  const cleanText = String(rawTaches || '').trim();
  const cleanTypeId = String(rawTacheTypeId || '').trim().toUpperCase();

  let code = cleanTypeId;
  let nom = cleanText;

  if (!code && cleanText) {
    // Pattern: "T3 - ROULEMENT TOMATE" ou "R01 : RECOLTE"
    const sepMatch = cleanText.match(/^([A-Za-z0-9_.-]{1,16})\s*[-–:|]\s*(.+)$/);
    if (sepMatch) {
      code = sepMatch[1].trim().toUpperCase();
      nom = sepMatch[2].trim();
    }
  }

  const nomUpper = nom.trim().toUpperCase();
  const codeUpper = code.trim().toUpperCase();

  const existing = existingTaches.find((t) => {
    const tCode = (t.code || '').trim().toUpperCase();
    const tNom = (t.nom || '').trim().toUpperCase();
    if (codeUpper && tCode && tCode === codeUpper) {
      if (!nomUpper || tNom === nomUpper || normalizeImportText(tNom) === normalizeImportText(nomUpper)) {
        return true;
      }
      // Si la colonne Taches ne contenait que le code ou correspond au même libellé
      if (tCode === nomUpper) return true;
    }
    if (nomUpper && normalizeImportText(tNom) === normalizeImportText(nomUpper)) {
      return true;
    }
    return false;
  });

  if (existing) {
    return {
      code: existing.code || codeUpper,
      nom: existing.nom,
      resolvedTache: existing,
      needsNewTache: false,
    };
  }

  return {
    code: codeUpper,
    nom: nomUpper || codeUpper,
    resolvedTache: null,
    needsNewTache: Boolean(nomUpper || codeUpper),
  };
}

export function parsePrixInput(rawPrix: unknown): number | null {
  if (rawPrix === null || rawPrix === undefined || rawPrix === '') return null;
  if (typeof rawPrix === 'number') {
    if (!Number.isFinite(rawPrix) || rawPrix < 0) return null;
    return Math.round(rawPrix * 100) / 100;
  }
  const str = String(rawPrix)
    .replace(/\u00A0/g, ' ')
    .replace(/DH|MAD|€/gi, '')
    .replace(/\s+/g, '')
    .replace(',', '.')
    .trim();
  if (!str) return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

export function matchWorkerAgainstList(
  rawNomPrenom: string,
  rawOuvrierId: string | undefined,
  ouvriers: Ouvrier[]
): {
  status: WorkerMatchStatus;
  matchedOuvrier: Ouvrier | null;
  candidates: Ouvrier[];
} {
  const normInput = normalizeImportText(rawNomPrenom);
  const compactInput = normalizeCompactKey(rawNomPrenom);

  // 1. Recherche par correspondance exacte normalisée du nom complet
  const exactNameMatches = ouvriers.filter(
    (o) => normalizeImportText(o.nom) === normInput || normalizeCompactKey(o.nom) === compactInput
  );

  if (exactNameMatches.length === 1) {
    return {
      status: 'EXISTING_MATCHED',
      matchedOuvrier: exactNameMatches[0],
      candidates: exactNameMatches,
    };
  }

  if (exactNameMatches.length > 1) {
    // Si rawOuvrierId contient un numéro exact qui désambiguïse sans ambiguïté
    if (rawOuvrierId) {
      const numMatch = String(rawOuvrierId).match(/^(\d+)/);
      if (numMatch?.[1]) {
        const targetNum = parseInt(numMatch[1], 10);
        const byNum = exactNameMatches.filter((o) => Number(o.numero) === targetNum);
        if (byNum.length === 1) {
          return {
            status: 'EXISTING_MATCHED',
            matchedOuvrier: byNum[0],
            candidates: exactNameMatches,
          };
        }
      }
    }
    return {
      status: 'AMBIGUOUS_DUPLICATE',
      matchedOuvrier: null,
      candidates: exactNameMatches,
    };
  }

  // 2. Recherche de doublons proches / similitudes (JAMAIS de fusion automatique!)
  const inputTokens = normInput.split(' ').filter((t) => t.length >= 2);
  const fuzzyCandidates: Ouvrier[] = [];

  for (const o of ouvriers) {
    const oNorm = normalizeImportText(o.nom);
    const oCompact = normalizeCompactKey(o.nom);
    if (!oCompact || !compactInput) continue;

    // Distance de Levenshtein faible sur nom complet
    const dist = levenshteinDistance(compactInput, oCompact);
    if (dist > 0 && dist <= 2 && Math.min(compactInput.length, oCompact.length) >= 5) {
      fuzzyCandidates.push(o);
      continue;
    }

    // Mêmes mots dans un ordre différent (ex: "BENALI AHMED" vs "AHMED BENALI")
    const oTokens = oNorm.split(' ').filter((t) => t.length >= 2);
    if (
      inputTokens.length >= 2 &&
      oTokens.length >= 2 &&
      inputTokens.length === oTokens.length &&
      inputTokens.every((t) => oTokens.includes(t))
    ) {
      fuzzyCandidates.push(o);
      continue;
    }

    // Sous-ensemble fort (>= 2 tokens identiques ou inclusion stricte nom >= 6 caractères)
    const sharedTokens = inputTokens.filter((t) => oTokens.includes(t));
    if (sharedTokens.length >= 2 && (inputTokens.length <= 2 || oTokens.length <= 2)) {
      fuzzyCandidates.push(o);
    }
  }

  if (fuzzyCandidates.length > 0) {
    return {
      status: 'AMBIGUOUS_DUPLICATE',
      matchedOuvrier: null,
      candidates: fuzzyCandidates,
    };
  }

  return {
    status: 'NEW_WORKER',
    matchedOuvrier: null,
    candidates: [],
  };
}

function normalizeHeaderKey(h: unknown): string {
  return String(h ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function buildRowsFromWorksheet(ws: XLSX.WorkSheet): {
  headerRowIdx: number;
  headers: string[];
  rawRows: Array<{ excelRow: number; cells: Record<string, any> }>;
} {
  const matrix = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
  if (!Array.isArray(matrix) || matrix.length === 0) {
    return { headerRowIdx: -1, headers: [], rawRows: [] };
  }

  // Chercher la ligne d'en-tête dans les 10 premières lignes
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(10, matrix.length); i++) {
    const rowKeys = (matrix[i] || []).map(normalizeHeaderKey);
    const hasNom = rowKeys.some((k) =>
      ['nomprenom', 'nomouvrier', 'ouvrier', 'nomcomplet', 'nom'].includes(k)
    );
    const hasDt = rowKeys.some((k) => ['dt', 'domaine', 'domaineid'].includes(k));
    if (hasNom && hasDt) {
      headerRowIdx = i;
      break;
    }
  }

  const headerCells = matrix[headerRowIdx] || [];
  const headers = headerCells.map((h) => normalizeHeaderKey(h));
  const rawRows: Array<{ excelRow: number; cells: Record<string, any> }> = [];

  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const rowArr = matrix[r] || [];
    const hasAnyValue = rowArr.some((v) => String(v ?? '').trim() !== '');
    if (!hasAnyValue) continue;
    const cells: Record<string, any> = {};
    for (let c = 0; c < headers.length; c++) {
      const k = headers[c];
      if (k) cells[k] = rowArr[c];
    }
    rawRows.push({ excelRow: r + 1, cells });
  }

  return { headerRowIdx, headers, rawRows };
}

export function parseContractuelExcelBuffer(
  buffer: ArrayBuffer | Uint8Array,
  context: {
    ouvriers: Ouvrier[];
    domaines: Domaine[];
    serres: Serre[];
    taches: Tache[];
  }
): ParsedContractuelExcelSummary {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    return {
      formatDetected: 'UNKNOWN',
      sheetName: '',
      rows: [],
      stats: {
        totalRows: 0,
        validRows: 0,
        invalidRows: 0,
        existingMatchedCount: 0,
        ambiguousCount: 0,
        newWorkersRowsCount: 0,
        uniqueNewWorkersCount: 0,
        uniqueExistingWorkersCount: 0,
        domainesDetected: [],
      },
      globalError: 'Le fichier Excel ne contient aucune feuille lisible.',
    };
  }

  const ws = wb.Sheets[sheetName];
  const { headers, rawRows } = buildRowsFromWorksheet(ws);

  const isExport21 =
    headers.includes('docid') ||
    headers.includes('ouvrierid') ||
    headers.includes('tachetypeid') ||
    headers.includes('tarifexcep');
  const isCompact5 =
    headers.some((h) => ['nomprenom', 'nomcomplet', 'ouvrier', 'nom'].includes(h)) &&
    headers.some((h) => ['dt', 'domaine', 'domaineid'].includes(h));

  if (!isExport21 && !isCompact5) {
    return {
      formatDetected: 'UNKNOWN',
      sheetName,
      rows: [],
      stats: {
        totalRows: 0,
        validRows: 0,
        invalidRows: 0,
        existingMatchedCount: 0,
        ambiguousCount: 0,
        newWorkersRowsCount: 0,
        uniqueNewWorkersCount: 0,
        uniqueExistingWorkersCount: 0,
        domainesDetected: [],
      },
      globalError:
        'Colonnes requises non détectées. Utilisez le modèle : Nom Prénom | DT | SerreID | Taches | Prix.',
    };
  }

  const formatDetected = isExport21 ? 'EXPORT_PAIEMENT_21_COLS' : 'COMPACT_5_COLS';
  const rows: ParsedContractuelImportRow[] = [];

  for (const raw of rawRows) {
    const c = raw.cells;
    const rawNomPrenom = String(
      c.nomprenom ?? c.nomouvrier ?? c.nomcomplet ?? c.ouvrier ?? c.nom ?? ''
    ).trim();
    const rawOuvrierId = c.ouvrierid ? String(c.ouvrierid).trim() : undefined;
    const rawDateTrava = c.datetrava ? String(c.datetrava).trim() : undefined;
    const rawDT = String(c.dt ?? c.domaine ?? c.domaineid ?? '').trim();
    const rawSerreID = String(c.serreid ?? c.serres ?? c.serre ?? '').trim();
    const rawTacheTypeId = String(c.tachetypeid ?? '').trim();
    const rawTaches = String(c.taches ?? c.tache ?? '').trim();
    const rawPrix = c.prix ?? c.tarifexcep ?? c.remuneration ?? c.tarif ?? c.montant ?? '';

    const errors: string[] = [];
    const warnings: string[] = [];

    if (!rawNomPrenom) {
      errors.push('Nom Prénom manquant.');
    }

    const resolvedDomaine = resolveDomaineFromDT(rawDT, context.domaines);
    if (!rawDT) {
      errors.push('Domaine (DT) manquant.');
    } else if (!resolvedDomaine) {
      errors.push(`Domaine inconnu : "${rawDT}".`);
    }

    const serreRes = resolveSerresInput(rawSerreID, resolvedDomaine, context.serres);
    if (serreRes.wrongDomaineTokens.length > 0) {
      errors.push(
        `Serre(s) n'appartenant pas au domaine ${rawDT} : ${serreRes.wrongDomaineTokens.join(', ')}.`
      );
    }
    if (serreRes.invalidTokens.length > 0) {
      errors.push(`Serre(s) introuvable(s) dans ${rawDT} : ${serreRes.invalidTokens.join(', ')}.`);
    }
    if (!rawSerreID) {
      warnings.push('Serre non renseignée.');
    }

    const tacheRes = parseTacheInput(rawTaches, rawTacheTypeId, context.taches);
    if (!tacheRes.nom && !tacheRes.code) {
      errors.push('Tâche manquante.');
    } else if (tacheRes.needsNewTache) {
      warnings.push(
        `Nouvelle tâche à créer : ${tacheRes.code ? `${tacheRes.code} - ` : ''}${tacheRes.nom}`
      );
    }

    const parsedPrix = parsePrixInput(rawPrix);
    if (String(rawPrix ?? '').trim() === '') {
      errors.push('Prix manquant.');
    } else if (parsedPrix === null) {
      errors.push(`Prix invalide : "${rawPrix}".`);
    }

    const workerMatch = rawNomPrenom
      ? matchWorkerAgainstList(rawNomPrenom, rawOuvrierId, context.ouvriers)
      : { status: 'NEW_WORKER' as WorkerMatchStatus, matchedOuvrier: null, candidates: [] };

    if (workerMatch.status === 'AMBIGUOUS_DUPLICATE') {
      warnings.push(
        `Correspondance multiple ou similaire (${workerMatch.candidates.length} candidat(s)) — sélection manuelle requise.`
      );
    }

    const workerGroupKey =
      workerMatch.matchedOuvrier?.id || `NEW__${normalizeImportText(rawNomPrenom) || raw.excelRow}`;

    const isValid =
      errors.length === 0 && workerMatch.status !== 'AMBIGUOUS_DUPLICATE';

    rows.push({
      rowIndex: raw.excelRow,
      rawNomPrenom,
      rawOuvrierId,
      rawDateTrava,
      rawDT,
      rawSerreID,
      rawTaches: rawTaches || (rawTacheTypeId ? `${rawTacheTypeId}` : ''),
      rawPrix,
      resolvedDomaine,
      dtCode: resolvedDomaine ? formatDomaineToDT(resolvedDomaine) : rawDT.toUpperCase(),
      resolvedSerres: serreRes.resolvedSerres,
      isToutesSerres: serreRes.isToutesSerres,
      serreIdText: serreRes.isToutesSerres
        ? 'TOUTES LES SERRES'
        : serreRes.resolvedSerres.map((s) => s.code).join('+'),
      parsedTacheCode: tacheRes.code,
      parsedTacheNom: tacheRes.nom,
      resolvedTache: tacheRes.resolvedTache,
      needsNewTache: tacheRes.needsNewTache,
      prix: parsedPrix,
      workerGroupKey,
      matchStatus: workerMatch.status,
      matchedOuvrier: workerMatch.matchedOuvrier,
      candidateOuvriers: workerMatch.candidates,
      errors,
      warnings,
      isValid,
      selected: errors.length === 0,
    });
  }

  return computeContractuelSummaryStats(formatDetected, sheetName, rows);
}

export function recomputeRowValidation(
  row: ParsedContractuelImportRow,
  ouvriers: Ouvrier[]
): ParsedContractuelImportRow {
  const isResolvedDuplicate =
    row.matchStatus !== 'AMBIGUOUS_DUPLICATE' || Boolean(row.manualResolution);

  let resolvedMatched = row.matchedOuvrier;
  if (row.matchStatus === 'AMBIGUOUS_DUPLICATE') {
    if (row.manualResolution === 'create_new') {
      resolvedMatched = null;
    } else if (row.manualResolution) {
      resolvedMatched =
        row.candidateOuvriers.find((o) => o.id === row.manualResolution) ||
        ouvriers.find((o) => o.id === row.manualResolution) ||
        null;
    } else {
      resolvedMatched = null;
    }
  }

  const workerGroupKey =
    resolvedMatched?.id || `NEW__${normalizeImportText(row.rawNomPrenom) || row.rowIndex}`;

  return {
    ...row,
    matchedOuvrier: resolvedMatched,
    workerGroupKey,
    isValid: row.errors.length === 0 && isResolvedDuplicate,
  };
}

export function computeContractuelSummaryStats(
  formatDetected: ParsedContractuelExcelSummary['formatDetected'],
  sheetName: string,
  rows: ParsedContractuelImportRow[]
): ParsedContractuelExcelSummary {
  const validRows = rows.filter((r) => r.isValid).length;
  const invalidRows = rows.length - validRows;
  const existingMatchedCount = rows.filter(
    (r) =>
      r.matchStatus === 'EXISTING_MATCHED' ||
      (r.matchStatus === 'AMBIGUOUS_DUPLICATE' &&
        r.manualResolution &&
        r.manualResolution !== 'create_new')
  ).length;
  const ambiguousCount = rows.filter(
    (r) => r.matchStatus === 'AMBIGUOUS_DUPLICATE' && !r.manualResolution
  ).length;

  const newWorkerRows = rows.filter(
    (r) =>
      r.matchStatus === 'NEW_WORKER' ||
      (r.matchStatus === 'AMBIGUOUS_DUPLICATE' && r.manualResolution === 'create_new')
  );
  const uniqueNewKeys = new Set(newWorkerRows.map((r) => r.workerGroupKey));
  const uniqueExistingIds = new Set(
    rows.filter((r) => r.matchedOuvrier?.id).map((r) => r.matchedOuvrier!.id)
  );
  const domainesDetected = Array.from(new Set(rows.map((r) => r.dtCode).filter(Boolean)));

  return {
    formatDetected,
    sheetName,
    rows,
    stats: {
      totalRows: rows.length,
      validRows,
      invalidRows,
      existingMatchedCount,
      ambiguousCount,
      newWorkersRowsCount: newWorkerRows.length,
      uniqueNewWorkersCount: uniqueNewKeys.size,
      uniqueExistingWorkersCount: uniqueExistingIds.size,
      domainesDetected,
    },
  };
}

let importCommitInFlight = false;

export interface CommitContractuelImportResult {
  success: boolean;
  createdWorkersCount: number;
  reusedWorkersCount: number;
  createdTachesCount: number;
  savedDomaineAffectationsCount: number;
  createdPointagesCount: number;
  createdAffectationsCount: number;
  skippedCount: number;
  errors: string[];
}

export function commitContractuelExcelImport(params: {
  companyId: string;
  rows: ParsedContractuelImportRow[];
  targetDate: string;
  createDailyPointage?: boolean;
  author?: UserAccount | null;
}): CommitContractuelImportResult {
  const { companyId, rows, targetDate, createDailyPointage = true, author } = params;

  if (importCommitInFlight) {
    return {
      success: false,
      createdWorkersCount: 0,
      reusedWorkersCount: 0,
      createdTachesCount: 0,
      savedDomaineAffectationsCount: 0,
      createdPointagesCount: 0,
      createdAffectationsCount: 0,
      skippedCount: 0,
      errors: ['Un enregistrement est déjà en cours. Patientez...'],
    };
  }

  const selectedRows = rows.filter((r) => r.selected);
  if (selectedRows.length === 0) {
    return {
      success: false,
      createdWorkersCount: 0,
      reusedWorkersCount: 0,
      createdTachesCount: 0,
      savedDomaineAffectationsCount: 0,
      createdPointagesCount: 0,
      createdAffectationsCount: 0,
      skippedCount: 0,
      errors: ['Aucune ligne sélectionnée pour confirmation.'],
    };
  }

  const unresolvedAmbiguous = selectedRows.filter(
    (r) => r.matchStatus === 'AMBIGUOUS_DUPLICATE' && !r.manualResolution
  );
  if (unresolvedAmbiguous.length > 0) {
    return {
      success: false,
      createdWorkersCount: 0,
      reusedWorkersCount: 0,
      createdTachesCount: 0,
      savedDomaineAffectationsCount: 0,
      createdPointagesCount: 0,
      createdAffectationsCount: 0,
      skippedCount: 0,
      errors: [
        `${unresolvedAmbiguous.length} doublon(s) ou nom(s) ambigu(s) doivent être résolus manuellement avant confirmation.`,
      ],
    };
  }

  const invalidRows = selectedRows.filter((r) => !r.isValid);
  if (invalidRows.length > 0) {
    return {
      success: false,
      createdWorkersCount: 0,
      reusedWorkersCount: 0,
      createdTachesCount: 0,
      savedDomaineAffectationsCount: 0,
      createdPointagesCount: 0,
      createdAffectationsCount: 0,
      skippedCount: 0,
      errors: [
        `${invalidRows.length} ligne(s) sélectionnée(s) contiennent des erreurs bloquantes.`,
      ],
    };
  }

  importCommitInFlight = true;
  try {
    const errors: string[] = [];
    const createdWorkerMap = new Map<string, Ouvrier>();
    const reusedWorkerIds = new Set<string>();
    const createdTacheMap = new Map<string, Tache>();
    let createdWorkersCount = 0;
    let createdTachesCount = 0;
    let savedDomaineAffectationsCount = 0;
    let createdPointagesCount = 0;
    let createdAffectationsCount = 0;
    let skippedCount = 0;

    // 1. Résoudre/créer chaque ouvrier UNE SEULE FOIS par workerGroupKey
    const currentTaches = storage.getAllTaches(companyId);

    for (const row of selectedRows) {
      let worker: Ouvrier | null = row.matchedOuvrier;
      if (!worker) {
        const cached = createdWorkerMap.get(row.workerGroupKey);
        if (cached) {
          worker = cached;
        } else {
          const addRes = storage.addCaporalContractuelOuvrier(companyId, {
            nom: row.rawNomPrenom,
          });
          if (!addRes.success || !addRes.ouvrier) {
            errors.push(`Ligne ${row.rowIndex} (${row.rawNomPrenom}) : ${addRes.error}`);
            continue;
          }
          worker = addRes.ouvrier;
          createdWorkerMap.set(row.workerGroupKey, worker);
          createdWorkersCount += 1;
        }
      } else {
        reusedWorkerIds.add(worker.id);
      }

      // 2. Résoudre/créer la tâche si nécessaire
      let tache = row.resolvedTache;
      const tacheCacheKey = `${row.parsedTacheCode}::${normalizeImportText(row.parsedTacheNom)}`;
      if (!tache && (row.parsedTacheCode || row.parsedTacheNom)) {
        const existingInList = currentTaches.find(
          (t) =>
            (row.parsedTacheCode && t.code?.trim().toUpperCase() === row.parsedTacheCode) ||
            normalizeImportText(t.nom) === normalizeImportText(row.parsedTacheNom)
        );
        if (existingInList) {
          tache = existingInList;
        } else if (createdTacheMap.has(tacheCacheKey)) {
          tache = createdTacheMap.get(tacheCacheKey)!;
        } else {
          const uniqueId = `tch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const tRes = storage.saveTache(companyId, {
            id: uniqueId,
            code: row.parsedTacheCode || undefined,
            nom: row.parsedTacheNom || row.parsedTacheCode,
            actif: true,
          });
          if (tRes.success && tRes.tache) {
            tache = tRes.tache;
            createdTacheMap.set(tacheCacheKey, tache);
            currentTaches.push(tache);
            createdTachesCount += 1;
          } else {
            errors.push(`Ligne ${row.rowIndex} (tâche ${row.rawTaches}) : ${tRes.error}`);
            continue;
          }
        }
      }

      if (!row.resolvedDomaine) {
        errors.push(`Ligne ${row.rowIndex} : domaine introuvable.`);
        continue;
      }

      // 3. Sauvegarder l'affectation multi-domaines de référence
      const serreIds = row.resolvedSerres.map((s) => s.id);
      const serreNoms = row.resolvedSerres.map((s) => s.code);
      const affRes = storage.saveOuvrierDomaineAffectation(companyId, {
        ouvrier_id: worker.id,
        numero_ouvrier: worker.numero,
        domaine_id: row.resolvedDomaine.id,
        serre_ids: serreIds,
        serre_noms: serreNoms,
        tache_id: tache?.id || null,
        prix_convenu: row.prix,
        actif: true,
        source: 'excel_import',
        created_by_id: author?.id || null,
        created_by_nom: author?.nom || null,
      });
      if (affRes.success) {
        savedDomaineAffectationsCount += 1;
      }

      // 4. Créer le pointage & l'affectation du jour (optionnel, activé par défaut)
      if (createDailyPointage) {
        const ptgDate =
          row.rawDateTrava && /^\d{4}-\d{2}-\d{2}$/.test(row.rawDateTrava)
            ? row.rawDateTrava
            : targetDate;
        const batchRes = storage.batchSimultaneousPointage(companyId, {
          date: ptgDate,
          domaineId: row.resolvedDomaine.id,
          serreIds,
          serreNoms,
          tacheId: tache?.id || null,
          prix: row.prix,
          workers: [{ ouvrierId: worker.id, prixOverride: row.prix }],
          author: {
            id: author?.id || null,
            nom: author?.nom || null,
            role: author?.role || 'caporal_contractuel',
          },
        });
        createdPointagesCount += batchRes.createdCount;
        createdAffectationsCount += batchRes.affectationsAddedCount;
        skippedCount += batchRes.skippedCount;
      }
    }

    syncReferentielsQueueToSupabase().catch(() => {});
    syncPointageQueueToSupabase().catch(() => {});

    return {
      success: errors.length === 0 || savedDomaineAffectationsCount > 0,
      createdWorkersCount,
      reusedWorkersCount: reusedWorkerIds.size,
      createdTachesCount,
      savedDomaineAffectationsCount,
      createdPointagesCount,
      createdAffectationsCount,
      skippedCount,
      errors,
    };
  } finally {
    importCommitInFlight = false;
  }
}

export function generateContractuelTemplateXlsx(): Uint8Array {
  const rows = [
    ['Nom Prénom', 'DT', 'SerreID', 'Taches', 'Prix'],
    ['AHMED BENALI', 'D002', 'D002S15', 'T3 - ROULEMENT TOMATE', 183.2],
    ['AHMED BENALI', 'D003', 'D003S16+D003S17', 'T4 - PALISSAGE', 145.0],
    ['FATIMA ZAHRA', 'D005', 'TOUTES LES SERRES', 'T5 - EBOURGEONNAGE', 150.0],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 24 }, { wch: 10 }, { wch: 22 }, { wch: 26 }, { wch: 12 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Import Contractuels');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return new Uint8Array(out);
}
