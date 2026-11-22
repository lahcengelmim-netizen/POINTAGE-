import type { Domaine, Ouvrier, RecolteEntry, RecolteOperationType, Serre } from '../types';

export interface CompressedNotebookPhoto {
  id: string;
  name: string;
  mimeType: string;
  base64: string;
  dataUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  rawHash?: string;
}

export type WorkerMatchConfidence = 'exact' | 'uncertain' | 'unknown';

export interface OcrSerreColumnRaw {
  columnKey: string;
  labelRaw: string;
  serreNumber: number | null;
  handwrittenTotal: number | null;
  totalUncertain: boolean;
}

export interface OcrQuantityCellRaw {
  columnKey: string;
  caisses: number | null;
  rawText: string;
  uncertain: boolean;
}

export interface OcrExtractedRowRaw {
  pageIndex: number;
  rowIndex: number;
  rawWorkerName: string;
  rawWorkerNumber?: string | null;
  matchedOuvrierId: string | null;
  matchConfidence: WorkerMatchConfidence;
  matchReason?: string;
  quantities: OcrQuantityCellRaw[];
  handwrittenRowTotal: number | null;
  handwrittenRowTotalUncertain?: boolean;
}

export interface OcrNotebookExtractionResult {
  dateDetected: string | null;
  dateRaw: string | null;
  domaineDetected: string | null;
  matchedDomaineId: string | null;
  serresDetected: OcrSerreColumnRaw[];
  rows: OcrExtractedRowRaw[];
  handwrittenGrandTotal: number | null;
  handwrittenGrandTotalUncertain: boolean;
  handwrittenWorkersCount: number | null;
  pageWarnings: string[];
}

export interface ValidationSerreColumn {
  columnKey: string;
  labelRaw: string;
  serreNumber: number | null;
  serreId: string;
  handwrittenTotal: number | null;
  totalUncertain: boolean;
}

export interface ValidationCellState {
  caisses: number;
  rawText: string;
  uncertain: boolean;
  edited: boolean;
}

export interface ValidationRowState {
  rowId: string;
  pageIndex: number;
  rawWorkerName: string;
  rawWorkerNumber?: string | null;
  ouvrierId: string;
  matchConfidence: WorkerMatchConfidence;
  matchReason?: string;
  handwrittenRowTotal: number | null;
  cells: Record<string, ValidationCellState>;
}

export interface PhotoImportValidationState {
  /** Empreinte brute complémentaire des fichiers photos originaux (SHA-256). */
  rawFilesHash: string;
  /** Compatibilité brouillons existants. */
  fingerprint?: string;
  date: string;
  dateRaw: string | null;
  domaineId: string;
  domaineRaw: string | null;
  operationType: RecolteOperationType;
  adminId: string;
  adminNom: string;
  columns: ValidationSerreColumn[];
  rows: ValidationRowState[];
  handwrittenGrandTotal: number | null;
  handwrittenGrandTotalUncertain: boolean;
  handwrittenWorkersCount: number | null;
  pageWarnings: string[];
  globalNotes: string;
}

export interface RecordedPhotoImport {
  batchId?: string;
  contentSignature: string;
  shortContentHash: string;
  rawFilesHash: string;
  shortRawHash: string;
  /** Rétrocompatibilité éventuelle avec d'anciens enregistrements locaux */
  fingerprint?: string;
  shortHash?: string;
  companyId: string;
  date: string;
  domaineId?: string;
  operationType?: RecolteOperationType;
  totalCaisses: number;
  workersCount: number;
  entriesCount: number;
  importedAt: string;
  importedById: string;
  importedByNom: string;
}

export interface ValidationSummary {
  rowTotals: Record<string, number>;
  rowDiscrepancies: Record<string, number | null>;
  columnTotals: Record<string, number>;
  columnDiscrepancies: Record<string, number | null>;
  calculatedGrandTotal: number;
  handwrittenGrandTotal: number | null;
  grandTotalDiscrepancy: number | null;
  distinctWorkersCount: number;
  duplicateWorkerIds: string[];
  uncertainCellsCount: number;
  unknownWorkersRowsCount: number;
  uncertainWorkersRowsCount: number;
  unmappedSerresCount: number;
  blockingErrors: string[];
  reviewWarnings: string[];
  canConfirm: boolean;
}

export interface DuplicatePhotoImportResult {
  isDuplicate: boolean;
  matchType?: 'content_signature' | 'raw_files_hash';
  source?: 'recolte_entries' | 'recolte_notes' | 'reconstructed_group' | 'local_registry';
  previousImport?: RecordedPhotoImport;
  matchingEntriesCount?: number;
  existingDate?: string;
  existingTotalCaisses?: number;
}

const PHOTO_IMPORTS_REGISTRY_KEY = 'agripointage_recolte_photo_imports_v1';
const PHOTO_IMPORT_DRAFT_KEY_PREFIX = 'agripointage_recolte_photo_draft_v1_';

// ------------------------- SHA-256 DÉTERMINISTE PUR TS (NAVIGATEUR + NODE) -------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256BytesSync(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      W[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let a = H[0];
    let b = H[1];
    let c = H[2];
    let d = H[3];
    let e = H[4];
    let f = H[5];
    let g = H[6];
    let h = H[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  return sha256BytesSync(bytes);
}

// ------------------------- NORMALISATION TEXTE & CORRESPONDANCE -------------------------

export function normalizeMatchText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function similarityScore(a: string, b: string): number {
  const na = normalizeMatchText(a);
  const nb = normalizeMatchText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 0;
  return Math.max(0, 1 - levenshteinDistance(na, nb) / maxLen);
}

/**
 * Fait correspondre un nom/numéro manuscrit à un ouvrier ACTIF existant.
 * Ne crée jamais de nouvel ouvrier.
 */
export function matchWorkerAgainstActiveList(
  rawName: string,
  rawNumber: string | null | undefined,
  activeWorkers: Ouvrier[],
  aiCandidateId?: string | null
): {
  ouvrierId: string;
  confidence: WorkerMatchConfidence;
  reason?: string;
} {
  const activePool = activeWorkers.filter((w) => w && w.actif !== false && w.id && w.nom);
  if (activePool.length === 0) {
    return { ouvrierId: '', confidence: 'unknown', reason: 'Aucun ouvrier actif disponible' };
  }

  const byId = new Map(activePool.map((w) => [w.id, w]));
  const normalizedName = normalizeMatchText(rawName);

  const numCandidateRaw =
    rawNumber ||
    (rawName.match(/(?:^|\s|#|\bn[°o]?\s*)(\d{1,4})(?:\s|$|-)/i)?.[1] ?? null);
  const parsedNum = numCandidateRaw ? parseInt(String(numCandidateRaw).replace(/\D/g, ''), 10) : NaN;

  if (!isNaN(parsedNum) && parsedNum > 0) {
    const byNumero = activePool.find((w) => Number(w.numero) === parsedNum);
    if (byNumero) {
      if (!normalizedName || normalizedName === String(parsedNum)) {
        return {
          ouvrierId: byNumero.id,
          confidence: 'exact',
          reason: `Correspondance exacte par n° #${byNumero.numero}`,
        };
      }
      const sim = similarityScore(normalizedName.replace(/\b\d+\b/g, '').trim(), byNumero.nom);
      if (sim >= 0.45) {
        return {
          ouvrierId: byNumero.id,
          confidence: 'exact',
          reason: `Correspondance n° #${byNumero.numero} + nom`,
        };
      }
      return {
        ouvrierId: byNumero.id,
        confidence: 'uncertain',
        reason: `Numéro #${parsedNum} reconnu (${byNumero.nom}), nom manuscrit à vérifier`,
      };
    }
  }

  if (normalizedName) {
    const exactByName = activePool.filter((w) => normalizeMatchText(w.nom) === normalizedName);
    if (exactByName.length === 1) {
      return {
        ouvrierId: exactByName[0].id,
        confidence: 'exact',
        reason: 'Nom exact',
      };
    }
    if (exactByName.length > 1) {
      return {
        ouvrierId: exactByName[0].id,
        confidence: 'uncertain',
        reason: 'Plusieurs ouvriers portent ce nom',
      };
    }
  }

  if (aiCandidateId && byId.has(aiCandidateId)) {
    const aiWorker = byId.get(aiCandidateId)!;
    const aiSim = normalizedName ? similarityScore(normalizedName, aiWorker.nom) : 0;
    if (aiSim >= 0.85) {
      return {
        ouvrierId: aiWorker.id,
        confidence: 'exact',
        reason: `Correspondance forte (${Math.round(aiSim * 100)}%)`,
      };
    }
    if (aiSim >= 0.5) {
      return {
        ouvrierId: aiWorker.id,
        confidence: 'uncertain',
        reason: `Correspondance IA à confirmer (${Math.round(aiSim * 100)}%)`,
      };
    }
  }

  if (normalizedName.length >= 2) {
    const inputTokens = normalizedName.split(' ').filter((t) => t.length >= 2);
    let bestWorker: Ouvrier | null = null;
    let bestScore = 0;
    let secondBestScore = 0;

    for (const w of activePool) {
      const wNorm = normalizeMatchText(w.nom);
      const wTokens = wNorm.split(' ').filter((t) => t.length >= 2);

      let score = similarityScore(normalizedName, wNorm);

      if (inputTokens.length > 0 && wTokens.length > 0) {
        let matchedTokens = 0;
        for (const it of inputTokens) {
          if (wTokens.some((wt) => wt === it || similarityScore(it, wt) >= 0.85)) {
            matchedTokens += 1;
          }
        }
        const tokenRatio = matchedTokens / Math.max(inputTokens.length, wTokens.length);
        score = Math.max(score, tokenRatio * 0.92);
      }

      if (score > bestScore) {
        secondBestScore = bestScore;
        bestScore = score;
        bestWorker = w;
      } else if (score > secondBestScore) {
        secondBestScore = score;
      }
    }

    if (bestWorker && bestScore >= 0.88 && bestScore - secondBestScore >= 0.1) {
      return {
        ouvrierId: bestWorker.id,
        confidence: 'exact',
        reason: `Correspondance forte (${Math.round(bestScore * 100)}%)`,
      };
    }

    if (bestWorker && bestScore >= 0.55) {
      return {
        ouvrierId: bestWorker.id,
        confidence: 'uncertain',
        reason: `Proche de "${bestWorker.nom}" (${Math.round(bestScore * 100)}%) — à vérifier`,
      };
    }
  }

  return {
    ouvrierId: '',
    confidence: 'unknown',
    reason: rawName ? `Nom "${rawName}" non reconnu dans la liste active` : 'Nom illisible ou vide',
  };
}

export function extractSerreNumber(label: string): number | null {
  const m = String(label || '').match(/(\d+)/g);
  if (!m || m.length === 0) return null;
  const parsed = parseInt(m[m.length - 1], 10);
  return isNaN(parsed) || parsed <= 0 ? null : parsed;
}

export function isSerreCompatibleWithDomaine(serre: Serre | undefined | null, domaineId?: string | null): boolean {
  if (!serre) return false;
  const cleanDom = String(domaineId || '').trim().toLowerCase();
  if (!cleanDom) return true;
  const rawSerreDom = String(serre.domaine_id || '').trim().toLowerCase();
  if (!rawSerreDom) {
    return cleanDom === 'dom_d2' || cleanDom === 'd2';
  }
  return (
    rawSerreDom === cleanDom ||
    `dom_${rawSerreDom}` === cleanDom ||
    rawSerreDom === `dom_${cleanDom}`
  );
}

function roundFloatNoise(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function hasAtMostTwoDecimals(n: number): boolean {
  return Number.isFinite(n) && n >= 0 && Math.abs(n - Math.round(n * 100) / 100) <= 1e-9;
}

function formatCanonicalCaisses(qty: number): string {
  const oneDec = Math.round(qty * 10) / 10;
  if (Math.abs(qty - oneDec) <= 1e-9) {
    return oneDec.toFixed(1);
  }
  const twoDec = Math.round(qty * 100) / 100;
  if (Math.abs(qty - twoDec) <= 1e-9) {
    return twoDec.toFixed(2);
  }
  return String(roundFloatNoise(qty));
}

export function matchSerreFromHint(
  labelRaw: string,
  serreNumberHint: number | null,
  serres: Serre[],
  domaineId?: string
): Serre | null {
  const active = serres.filter((s) => s && s.actif !== false);
  const pool = active.length > 0 ? active : serres;
  if (pool.length === 0) return null;

  const cleanDom = (domaineId || '').trim().toLowerCase();
  const domaineScoped = cleanDom ? pool.filter((s) => isSerreCompatibleWithDomaine(s, cleanDom)) : pool;

  const searchIn = (candidates: Serre[]): Serre | null => {
    const normLabel = normalizeMatchText(labelRaw);
    if (normLabel) {
      const exact = candidates.find(
        (s) => normalizeMatchText(s.nom) === normLabel || normalizeMatchText(s.code) === normLabel
      );
      if (exact) return exact;
    }

    const num = serreNumberHint ?? extractSerreNumber(labelRaw);
    if (num !== null) {
      const byNum = candidates.find((s) => {
        const sNum = extractSerreNumber(s.nom) ?? extractSerreNumber(s.code);
        return sNum === num;
      });
      if (byNum) return byNum;
    }
    return null;
  };

  return searchIn(domaineScoped);
}

export function matchDomaineFromHint(rawDomaine: string | null | undefined, domaines: Domaine[]): string {
  if (!rawDomaine) return '';
  const norm = normalizeMatchText(rawDomaine);
  if (!norm) return '';

  for (const d of domaines) {
    const dNorm = normalizeMatchText(d.nom);
    const idNorm = normalizeMatchText(d.id);
    if (norm === dNorm || norm === idNorm || norm.includes(dNorm)) {
      return d.id;
    }
  }
  const numMatch = norm.match(/\bd?\s*0*(\d+)\b/);
  if (numMatch) {
    const num = numMatch[1];
    const found = domaines.find((d) => normalizeMatchText(d.nom).includes(num));
    if (found) return found.id;
  }
  return '';
}

export function buildValidationStateFromExtraction(params: {
  extraction: OcrNotebookExtractionResult;
  rawFilesHash?: string;
  /** Rétrocompatibilité si appelé avec fingerprint */
  fingerprint?: string;
  fallbackDate: string;
  fallbackDomaineId: string;
  adminUser?: { id: string; nom: string };
  /** Rétrocompatibilité éventuelle avec anciens appels */
  defaultCaporal?: { id: string; nom: string };
  operationType?: RecolteOperationType;
  activeOuvriers: Ouvrier[];
  serres: Serre[];
  domaines: Domaine[];
}): PhotoImportValidationState {
  const {
    extraction,
    rawFilesHash,
    fingerprint,
    fallbackDate,
    fallbackDomaineId,
    adminUser,
    defaultCaporal,
    operationType = 'RECOLTE',
    activeOuvriers,
    serres,
    domaines,
  } = params;

  const author = adminUser || defaultCaporal || { id: '', nom: 'Administrateur' };
  const cleanRawHash = rawFilesHash || fingerprint || '';

  const resolvedDomaineId =
    (extraction.matchedDomaineId && domaines.some((d) => d.id === extraction.matchedDomaineId)
      ? extraction.matchedDomaineId
      : matchDomaineFromHint(extraction.domaineDetected, domaines)) ||
    fallbackDomaineId ||
    domaines[0]?.id ||
    'dom_d2';

  const validIsoDate =
    extraction.dateDetected && /^\d{4}-\d{2}-\d{2}$/.test(extraction.dateDetected)
      ? extraction.dateDetected
      : fallbackDate;

  const rawCols =
    Array.isArray(extraction.serresDetected) && extraction.serresDetected.length > 0
      ? extraction.serresDetected
      : [{ columnKey: 'col_1', labelRaw: 'Serre 1', serreNumber: 1, handwrittenTotal: null, totalUncertain: false }];

  const columns: ValidationSerreColumn[] = rawCols.map((col, idx) => {
    const key = col.columnKey || `col_${idx + 1}`;
    const matchedSerre = matchSerreFromHint(col.labelRaw, col.serreNumber, serres, resolvedDomaineId);
    return {
      columnKey: key,
      labelRaw: col.labelRaw || `Serre ${col.serreNumber || idx + 1}`,
      serreNumber: col.serreNumber ?? extractSerreNumber(col.labelRaw),
      serreId: matchedSerre?.id || '',
      handwrittenTotal:
        col.handwrittenTotal !== null && col.handwrittenTotal !== undefined && !isNaN(Number(col.handwrittenTotal))
          ? Number(col.handwrittenTotal)
          : null,
      totalUncertain: Boolean(col.totalUncertain),
    };
  });

  const rows: ValidationRowState[] = (extraction.rows || []).map((r, idx) => {
    const workerMatch = matchWorkerAgainstActiveList(
      r.rawWorkerName || '',
      r.rawWorkerNumber,
      activeOuvriers,
      r.matchedOuvrierId
    );

    const cells: Record<string, ValidationCellState> = {};
    for (const col of columns) {
      const found = (r.quantities || []).find((q) => q.columnKey === col.columnKey);
      const val =
        found && found.caisses !== null && !isNaN(Number(found.caisses))
          ? Math.max(0, roundFloatNoise(Number(found.caisses)))
          : 0;
      cells[col.columnKey] = {
        caisses: val,
        rawText: found?.rawText || '',
        uncertain: Boolean(found?.uncertain),
        edited: false,
      };
    }

    let confidence = workerMatch.confidence;
    if (r.matchConfidence === 'unknown' && confidence === 'exact' && !r.rawWorkerNumber) {
      confidence = 'uncertain';
    }

    return {
      rowId: `row_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      pageIndex: r.pageIndex || 0,
      rawWorkerName: r.rawWorkerName || '',
      rawWorkerNumber: r.rawWorkerNumber || null,
      ouvrierId: workerMatch.ouvrierId,
      matchConfidence: confidence,
      matchReason: workerMatch.reason || r.matchReason,
      handwrittenRowTotal:
        r.handwrittenRowTotal !== null && r.handwrittenRowTotal !== undefined && !isNaN(Number(r.handwrittenRowTotal))
          ? Number(r.handwrittenRowTotal)
          : null,
      cells,
    };
  });

  return {
    rawFilesHash: cleanRawHash,
    fingerprint: cleanRawHash,
    date: validIsoDate,
    dateRaw: extraction.dateRaw || null,
    domaineId: resolvedDomaineId,
    domaineRaw: extraction.domaineDetected || null,
    operationType,
    adminId: author.id,
    adminNom: author.nom,
    columns,
    rows,
    handwrittenGrandTotal:
      extraction.handwrittenGrandTotal !== null &&
      extraction.handwrittenGrandTotal !== undefined &&
      !isNaN(Number(extraction.handwrittenGrandTotal))
        ? Number(extraction.handwrittenGrandTotal)
        : null,
    handwrittenGrandTotalUncertain: Boolean(extraction.handwrittenGrandTotalUncertain),
    handwrittenWorkersCount:
      extraction.handwrittenWorkersCount !== null &&
      extraction.handwrittenWorkersCount !== undefined &&
      !isNaN(Number(extraction.handwrittenWorkersCount))
        ? Number(extraction.handwrittenWorkersCount)
        : null,
    pageWarnings: Array.isArray(extraction.pageWarnings) ? extraction.pageWarnings : [],
    globalNotes: '',
  };
}

export function computeValidationSummary(
  state: PhotoImportValidationState,
  activeOuvriers: Ouvrier[],
  serres: Serre[]
): ValidationSummary {
  const activeOuvrierIds = new Set(activeOuvriers.filter((o) => o.actif !== false).map((o) => o.id));
  const serreById = new Map(serres.map((s) => [s.id, s]));

  const rowTotals: Record<string, number> = {};
  const rowDiscrepancies: Record<string, number | null> = {};
  const columnTotals: Record<string, number> = {};
  const columnDiscrepancies: Record<string, number | null> = {};

  for (const col of state.columns) {
    columnTotals[col.columnKey] = 0;
  }

  let calculatedGrandTotal = 0;
  let uncertainCellsCount = 0;
  let unknownWorkersRowsCount = 0;
  let uncertainWorkersRowsCount = 0;
  let invalidPrecisionCellsCount = 0;
  const workerRowCounts = new Map<string, number>();
  const distinctWorkers = new Set<string>();

  for (const row of state.rows) {
    let rSum = 0;
    for (const col of state.columns) {
      const cell = row.cells[col.columnKey];
      const rawQty = Number(cell?.caisses) || 0;
      const qty = Math.max(0, roundFloatNoise(rawQty));
      if (qty > 0 && !hasAtMostTwoDecimals(qty)) {
        invalidPrecisionCellsCount += 1;
      }
      rSum += qty;
      columnTotals[col.columnKey] = roundFloatNoise((columnTotals[col.columnKey] || 0) + qty);
      if (cell?.uncertain && !cell?.edited) {
        uncertainCellsCount += 1;
      }
    }
    rSum = roundFloatNoise(rSum);
    rowTotals[row.rowId] = rSum;
    calculatedGrandTotal = roundFloatNoise(calculatedGrandTotal + rSum);

    if (row.handwrittenRowTotal !== null && Math.abs(rSum - row.handwrittenRowTotal) > 0.001) {
      rowDiscrepancies[row.rowId] = roundFloatNoise(rSum - row.handwrittenRowTotal);
    } else {
      rowDiscrepancies[row.rowId] = null;
    }

    const hasValidWorker = Boolean(row.ouvrierId && activeOuvrierIds.has(row.ouvrierId));
    if (!hasValidWorker && rSum > 0) {
      unknownWorkersRowsCount += 1;
    } else if (!hasValidWorker && row.rawWorkerName.trim()) {
      unknownWorkersRowsCount += 1;
    }

    if (hasValidWorker && rSum > 0) {
      distinctWorkers.add(row.ouvrierId);
      workerRowCounts.set(row.ouvrierId, (workerRowCounts.get(row.ouvrierId) || 0) + 1);
    }

    if (hasValidWorker && row.matchConfidence === 'uncertain') {
      uncertainWorkersRowsCount += 1;
    }
  }

  for (const col of state.columns) {
    const calcCol = columnTotals[col.columnKey] || 0;
    if (col.handwrittenTotal !== null && Math.abs(calcCol - col.handwrittenTotal) > 0.001) {
      columnDiscrepancies[col.columnKey] = roundFloatNoise(calcCol - col.handwrittenTotal);
    } else {
      columnDiscrepancies[col.columnKey] = null;
    }
  }

  const unmappedSerresCount = state.columns.filter(
    (col) => (columnTotals[col.columnKey] || 0) > 0 && (!col.serreId || !serreById.has(col.serreId))
  ).length;

  const crossDomaineSerresCount = state.columns.filter((col) => {
    if ((columnTotals[col.columnKey] || 0) <= 0 || !col.serreId) return false;
    const s = serreById.get(col.serreId);
    if (!s) return false;
    return !isSerreCompatibleWithDomaine(s, state.domaineId);
  }).length;

  const duplicateWorkerIds = Array.from(workerRowCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id);

  const grandTotalDiscrepancy =
    state.handwrittenGrandTotal !== null && Math.abs(calculatedGrandTotal - state.handwrittenGrandTotal) > 0.001
      ? roundFloatNoise(calculatedGrandTotal - state.handwrittenGrandTotal)
      : null;

  const blockingErrors: string[] = [];
  if (!state.date || !/^\d{4}-\d{2}-\d{2}$/.test(state.date)) {
    blockingErrors.push('La date de récolte est obligatoire.');
  }
  if (!state.adminId) {
    blockingErrors.push('Compte Administrateur requis pour valider l\'import.');
  }
  if (calculatedGrandTotal <= 0) {
    blockingErrors.push('Aucune caisse (> 0) saisie dans le tableau.');
  }
  if (invalidPrecisionCellsCount > 0) {
    blockingErrors.push(
      `${invalidPrecisionCellsCount} cellule(s) ont plus de 2 décimales : aucun arrondi automatique n'est effectué, veuillez corriger la quantité.`
    );
  }
  if (unknownWorkersRowsCount > 0) {
    blockingErrors.push(
      `${unknownWorkersRowsCount} ligne(s) ont un ouvrier inconnu ou non associé. Associez chaque ouvrier à un ouvrier actif ou supprimez la ligne.`
    );
  }
  if (unmappedSerresCount > 0) {
    blockingErrors.push(
      `${unmappedSerresCount} colonne(s) de serre avec des caisses ne sont pas associées à une serre officielle.`
    );
  }
  if (crossDomaineSerresCount > 0) {
    blockingErrors.push(
      `${crossDomaineSerresCount} colonne(s) utilisent une serre qui n'appartient pas au domaine sélectionné (${state.domaineId}).`
    );
  }

  const reviewWarnings: string[] = [];
  if (grandTotalDiscrepancy !== null) {
    reviewWarnings.push(
      `Écart avec le total manuscrit du carnet : calculé ${calculatedGrandTotal} c. vs carnet ${state.handwrittenGrandTotal} c. (${grandTotalDiscrepancy > 0 ? '+' : ''}${grandTotalDiscrepancy}).`
    );
  }
  const colMismatches = state.columns.filter((c) => columnDiscrepancies[c.columnKey] !== null);
  if (colMismatches.length > 0) {
    reviewWarnings.push(
      `${colMismatches.length} serre(s) présentent un écart entre le total calculé et le total manuscrit.`
    );
  }
  if (uncertainCellsCount > 0) {
    reviewWarnings.push(`${uncertainCellsCount} chiffre(s) manuscrit(s) incertain(s) à vérifier.`);
  }
  if (uncertainWorkersRowsCount > 0) {
    reviewWarnings.push(`${uncertainWorkersRowsCount} correspondance(s) de nom d'ouvrier incertaine(s).`);
  }
  if (duplicateWorkerIds.length > 0) {
    reviewWarnings.push(
      `${duplicateWorkerIds.length} ouvrier(s) apparaissent sur plusieurs lignes — leurs caisses par serre seront cumulées proprement.`
    );
  }

  return {
    rowTotals,
    rowDiscrepancies,
    columnTotals,
    columnDiscrepancies,
    calculatedGrandTotal,
    handwrittenGrandTotal: state.handwrittenGrandTotal,
    grandTotalDiscrepancy,
    distinctWorkersCount: distinctWorkers.size,
    duplicateWorkerIds,
    uncertainCellsCount,
    unknownWorkersRowsCount,
    uncertainWorkersRowsCount,
    unmappedSerresCount,
    blockingErrors,
    reviewWarnings,
    canConfirm: blockingErrors.length === 0,
  };
}

export function getShortImportHash(hash: string, length = 12): string {
  return String(hash || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, length).toUpperCase();
}

function sanitizeIdPart(value: string): string {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 36);
}

/**
 * RÉFÉRENCE PRINCIPALE ANTI-DOUBLON :
 * Calcule une signature métier SHA-256 canonique et déterministe du carnet validé
 * à partir de (companyId, date, domaineId, operationType, tuples triés ouvrier_id|serre_id|caisses).
 * Identique quel que soit l'appareil, l'angle ou la recompression de la photo.
 */
export function computeNotebookContentSignature(params: {
  companyId: string;
  date: string;
  domaineId?: string | null;
  operationType?: RecolteOperationType;
  items: Array<{
    ouvrier_id: string;
    serre_id: string;
    caisses: number;
  }>;
}): string {
  const cleanCompany = String(params.companyId || '').trim();
  const cleanDate = String(params.date || '').trim().slice(0, 10);
  const cleanDomaine = String(params.domaineId || 'dom_d2').trim() || 'dom_d2';
  const cleanOp = String(params.operationType || 'RECOLTE').trim().toUpperCase();

  // Agréger les doublons éventuels (ouvrier_id, serre_id) avant tri canonique sans arrondi silencieux
  const agg = new Map<string, number>();
  for (const item of params.items || []) {
    const oid = String(item.ouvrier_id || '').trim();
    const sid = String(item.serre_id || '').trim();
    const qty = roundFloatNoise(Number(item.caisses) || 0);
    if (!oid || !sid || qty <= 0) continue;
    const key = `${oid}__${sid}`;
    agg.set(key, roundFloatNoise((agg.get(key) || 0) + qty));
  }

  const tuples = Array.from(agg.entries())
    .sort(([k1], [k2]) => k1.localeCompare(k2))
    .map(([key, qty]) => {
      const [oid, sid] = key.split('__');
      return `${oid}|${sid}|${formatCanonicalCaisses(qty)}`;
    });

  const canonical = `v1_nb|${cleanCompany}|${cleanDate}|${cleanDomaine}|${cleanOp}|${tuples.join(';')}`;
  return sha256HexSync(canonical);
}

export function extractAggregatedItemsFromValidationState(
  state: PhotoImportValidationState,
  activeOuvriers: Ouvrier[],
  serres: Serre[]
): Array<{
  ouvrier: Ouvrier;
  serre: Serre;
  caisses: number;
}> {
  const ouvrierById = new Map(activeOuvriers.filter((o) => o.actif !== false).map((o) => [o.id, o]));
  const serreById = new Map(serres.map((s) => [s.id, s]));

  const aggregated = new Map<
    string,
    {
      ouvrier: Ouvrier;
      serre: Serre;
      caisses: number;
    }
  >();

  for (const row of state.rows) {
    const worker = ouvrierById.get(row.ouvrierId);
    if (!worker) continue;

    for (const col of state.columns) {
      const qty = roundFloatNoise(Number(row.cells[col.columnKey]?.caisses) || 0);
      if (qty <= 0) continue;
      const serre = serreById.get(col.serreId);
      if (!serre) continue;

      const key = `${worker.id}__${serre.id}`;
      const existing = aggregated.get(key);
      if (existing) {
        existing.caisses = roundFloatNoise(existing.caisses + qty);
      } else {
        aggregated.set(key, { ouvrier: worker, serre, caisses: qty });
      }
    }
  }

  return Array.from(aggregated.values()).sort((a, b) =>
    `${a.ouvrier.id}__${a.serre.id}`.localeCompare(`${b.ouvrier.id}__${b.serre.id}`)
  );
}

export function computeValidationStateContentSignature(
  companyId: string,
  state: PhotoImportValidationState,
  activeOuvriers: Ouvrier[],
  serres: Serre[]
): string {
  const aggregated = extractAggregatedItemsFromValidationState(state, activeOuvriers, serres);
  if (aggregated.length === 0) return '';
  return computeNotebookContentSignature({
    companyId,
    date: state.date,
    domaineId: state.domaineId || 'dom_d2',
    operationType: state.operationType || 'RECOLTE',
    items: aggregated.map((x) => ({
      ouvrier_id: x.ouvrier.id,
      serre_id: x.serre.id,
      caisses: x.caisses,
    })),
  });
}

export function generatePhotoImportBatchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `batch_ph_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `batch_ph_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Construit les entrées RécolteEntry unitaires par (ouvrier, serre),
 * avec IDs déterministes et signature métier principale.
 * Préserve la séparation par serre et reste 100% compatible avec Export Paiement & Récolte.
 */
export function buildRecolteEntriesForConfirmation(
  companyId: string,
  state: PhotoImportValidationState,
  activeOuvriers: Ouvrier[],
  serres: Serre[],
  options?: { batchId?: string }
): {
  batchId: string;
  contentSignature: string;
  rawFilesHash: string;
  entries: Array<{
    id: string;
    date: string;
    serre_id: string;
    serre_nom: string;
    ouvrier_id: string;
    numero_ouvrier: number;
    nom_ouvrier: string;
    caisses: number;
    notes?: string;
    type_operation: RecolteOperationType;
    domaine_id: string;
    import_source: 'photo_ocr';
    import_batch_id: string;
    photo_content_signature: string;
    photo_raw_hash?: string;
  }>;
} {
  const aggregated = extractAggregatedItemsFromValidationState(state, activeOuvriers, serres);
  const resolvedDomaineId = state.domaineId || 'dom_d2';
  const opType: RecolteOperationType = state.operationType || 'RECOLTE';

  const contentSignature = computeNotebookContentSignature({
    companyId,
    date: state.date,
    domaineId: resolvedDomaineId,
    operationType: opType,
    items: aggregated.map((x) => ({
      ouvrier_id: x.ouvrier.id,
      serre_id: x.serre.id,
      caisses: x.caisses,
    })),
  });

  const rawFilesHash = String(state.rawFilesHash || state.fingerprint || '').trim();
  const sigShort = getShortImportHash(contentSignature, 12);
  const rawShort = rawFilesHash ? getShortImportHash(rawFilesHash, 8) : '';
  const batchId = options?.batchId || generatePhotoImportBatchId();

  const tags = [
    sigShort ? `[CARNET-SIG:${sigShort}]` : '[CARNET-SIG]',
    rawShort ? `[CARNET-RAW:${rawShort}]` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const combinedNote = state.globalNotes.trim()
    ? `${state.globalNotes.trim()} ${tags}`
    : `Import carnet photo ${tags}`;

  const entries = aggregated.map(({ ouvrier, serre, caisses }) => ({
    id: `rec_ph_${sigShort}_${sanitizeIdPart(ouvrier.id)}_${sanitizeIdPart(serre.id)}`,
    date: state.date,
    serre_id: serre.id,
    serre_nom: serre.nom,
    ouvrier_id: ouvrier.id,
    numero_ouvrier: Number(ouvrier.numero),
    nom_ouvrier: ouvrier.nom,
    caisses,
    notes: combinedNote,
    type_operation: opType,
    domaine_id: resolvedDomaineId,
    import_source: 'photo_ocr' as const,
    import_batch_id: batchId,
    photo_content_signature: contentSignature,
    photo_raw_hash: rawFilesHash || undefined,
  }));

  return {
    batchId,
    contentSignature,
    rawFilesHash,
    entries,
  };
}

/**
 * Empreinte brute complémentaire des fichiers photos originaux AVANT recompression Canvas.
 * Reste identique si le même fichier image est sélectionné à nouveau.
 */
export async function computeRawFilesFingerprint(
  files: Array<File | { arrayBuffer?: () => Promise<ArrayBuffer>; base64?: string }>
): Promise<string> {
  if (!Array.isArray(files) || files.length === 0) return '';
  const parts: string[] = [];

  for (const f of files) {
    if (f && typeof (f as File).arrayBuffer === 'function') {
      const buf = await (f as File).arrayBuffer();
      const bytes = new Uint8Array(buf);
      parts.push(`${bytes.length}:${sha256BytesSync(bytes)}`);
    } else if (f && 'base64' in f && typeof f.base64 === 'string') {
      parts.push(`b64:${f.base64.length}:${sha256HexSync(f.base64)}`);
    }
  }

  return parts.length > 0 ? sha256HexSync(`v1_raw|${parts.join('|')}`) : '';
}

export async function computeImagesFingerprint(images: Array<{ base64?: string; rawHash?: string }>): Promise<string> {
  const combined = images.map((i) => i.rawHash || i.base64 || '').filter(Boolean).join('|');
  return combined ? sha256HexSync(`v1_img|${combined}`) : '';
}

export async function compressNotebookImageFile(
  file: File,
  maxDimension = 1800,
  quality = 0.85
): Promise<CompressedNotebookPhoto> {
  // Calculer d'abord le hash SHA-256 des octets bruts du fichier d'origine (avant Canvas)
  let rawHash = '';
  try {
    if (typeof file.arrayBuffer === 'function') {
      const buf = await file.arrayBuffer();
      rawHash = sha256BytesSync(new Uint8Array(buf));
    }
  } catch {
    rawHash = '';
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Impossible de lire l'image "${file.name}".`));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Format d'image invalide pour "${file.name}".`));
    image.src = dataUrl;
  });

  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;
  if (width > maxDimension || height > maxDimension) {
    const scale = maxDimension / Math.max(width, height);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D indisponible dans le navigateur.');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const outputDataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = outputDataUrl.split(',')[1] || '';
  const sizeBytes = Math.round((base64.length * 3) / 4);

  return {
    id: `photo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || 'carnet.jpg',
    mimeType: 'image/jpeg',
    base64,
    dataUrl: outputDataUrl,
    width,
    height,
    sizeBytes,
    rawHash: rawHash || sha256HexSync(base64),
  };
}

export async function computePhotosRawFingerprint(photos: Array<{ rawHash?: string; base64?: string }>): Promise<string> {
  const parts = photos
    .map((p) => (p.rawHash ? `raw:${p.rawHash}` : p.base64 ? `b64:${sha256HexSync(p.base64)}` : ''))
    .filter(Boolean);
  return parts.length > 0 ? sha256HexSync(`v1_raw_set|${parts.join('|')}`) : '';
}

// ------------------------- REGISTRE LOCAL & DÉTECTION ANTI-DOUBLON -------------------------

export function getRecordedPhotoImports(companyId: string): RecordedPhotoImport[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(PHOTO_IMPORTS_REGISTRY_KEY);
    if (!raw) return [];
    const all: RecordedPhotoImport[] = JSON.parse(raw);
    return Array.isArray(all) ? all.filter((x) => x.companyId === companyId) : [];
  } catch {
    return [];
  }
}

export function recordPhotoImport(entry: RecordedPhotoImport): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(PHOTO_IMPORTS_REGISTRY_KEY);
    const all: RecordedPhotoImport[] = raw ? JSON.parse(raw) : [];
    const filtered = all.filter(
      (x) =>
        !(
          x.companyId === entry.companyId &&
          ((entry.contentSignature && x.contentSignature === entry.contentSignature) ||
            (entry.batchId && x.batchId === entry.batchId))
        )
    );
    filtered.unshift(entry);
    localStorage.setItem(PHOTO_IMPORTS_REGISTRY_KEY, JSON.stringify(filtered.slice(0, 300)));
  } catch {
    // Ignorer erreur quota mineure
  }
}

export function unrecordPhotoImport(
  companyId: string,
  criteria: { contentSignature?: string; shortContentHash?: string; rawFilesHash?: string; batchId?: string }
): void {
  try {
    if (typeof localStorage === 'undefined' || !companyId) return;
    const raw = localStorage.getItem(PHOTO_IMPORTS_REGISTRY_KEY);
    if (!raw) return;
    const all: RecordedPhotoImport[] = JSON.parse(raw);
    const next = all.filter((x) => {
      if (x.companyId !== companyId) return true;
      if (criteria.batchId && x.batchId === criteria.batchId) return false;
      if (criteria.contentSignature && x.contentSignature === criteria.contentSignature) return false;
      if (criteria.shortContentHash && x.shortContentHash === criteria.shortContentHash) return false;
      if (criteria.rawFilesHash && x.rawFilesHash === criteria.rawFilesHash) return false;
      return true;
    });
    localStorage.setItem(PHOTO_IMPORTS_REGISTRY_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
}

function extractTagFromNote(notes: string | undefined, prefix: string): string {
  if (!notes) return '';
  const regex = new RegExp(`\\[${prefix}:([A-Za-z0-9]+)\\]`, 'i');
  const m = notes.match(regex);
  return m?.[1]?.toUpperCase() || '';
}

/**
 * Détection anti-doublon à deux niveaux :
 * 1. PRIORITAIRE : signature métier `contentSignature` (détecte le même carnet même s'il est
 *    re-photographié différemment ou depuis un autre appareil Administrateur).
 * 2. COMPLÉMENTAIRE : hash brut `rawFilesHash` des fichiers photos d'origine.
 */
export function findDuplicatePhotoImport(params: {
  companyId: string;
  contentSignature?: string;
  rawFilesHash?: string;
  existingRecoltes: RecolteEntry[];
}): DuplicatePhotoImportResult {
  const { companyId, contentSignature, rawFilesHash, existingRecoltes } = params;
  const companyEntries = (existingRecoltes || []).filter(
    (r) => !r.company_id || r.company_id === companyId
  );
  const localHistory = getRecordedPhotoImports(companyId);

  // ---------- 1. CONTRÔLE PRINCIPAL : SIGNATURE MÉTIER DU CARNET ----------
  if (contentSignature) {
    const sigShort = getShortImportHash(contentSignature, 12);

    // 1a. Correspondance directe par colonne structurée `photo_content_signature`
    const byColumn = companyEntries.filter(
      (r) => r.photo_content_signature && r.photo_content_signature === contentSignature
    );
    if (byColumn.length > 0) {
      const total = roundFloatNoise(byColumn.reduce((s, r) => s + (Number(r.caisses) || 0), 0));
      return {
        isDuplicate: true,
        matchType: 'content_signature',
        source: 'recolte_entries',
        matchingEntriesCount: byColumn.length,
        existingDate: byColumn[0].date,
        existingTotalCaisses: total,
      };
    }

    // 1b. Correspondance par balise de note `[CARNET-SIG:<hash12>]`
    if (sigShort) {
      const byTag = companyEntries.filter(
        (r) => typeof r.notes === 'string' && r.notes.toUpperCase().includes(`[CARNET-SIG:${sigShort}]`)
      );
      if (byTag.length > 0) {
        const total = roundFloatNoise(byTag.reduce((s, r) => s + (Number(r.caisses) || 0), 0));
        return {
          isDuplicate: true,
          matchType: 'content_signature',
          source: 'recolte_notes',
          matchingEntriesCount: byTag.length,
          existingDate: byTag[0].date,
          existingTotalCaisses: total,
        };
      }
    }

    // 1c. Reconstruction canonique sur les groupes existants (date + domaine + opération)
    // Protège même si les données viennent d'un appareil antérieur sans colonnes/tags étendus
    const groups = new Map<string, RecolteEntry[]>();
    for (const r of companyEntries) {
      const batchKey =
        r.import_batch_id ||
        extractTagFromNote(r.notes, 'CARNET-SIG') ||
        extractTagFromNote(r.notes, 'CARNET-PHOTO') ||
        `${r.date}__${r.domaine_id || 'dom_d2'}__${r.type_operation || 'RECOLTE'}`;
      const gKey = `${r.date}__${r.domaine_id || 'dom_d2'}__${r.type_operation || 'RECOLTE'}__${batchKey}`;
      const list = groups.get(gKey) || [];
      list.push(r);
      groups.set(gKey, list);
    }

    for (const groupRows of groups.values()) {
      const first = groupRows[0];
      const sig = computeNotebookContentSignature({
        companyId,
        date: first.date,
        domaineId: first.domaine_id || 'dom_d2',
        operationType: first.type_operation || 'RECOLTE',
        items: groupRows.map((x) => ({
          ouvrier_id: x.ouvrier_id,
          serre_id: x.serre_id,
          caisses: x.caisses,
        })),
      });
      if (sig === contentSignature) {
        const total = roundFloatNoise(groupRows.reduce((s, r) => s + (Number(r.caisses) || 0), 0));
        return {
          isDuplicate: true,
          matchType: 'content_signature',
          source: 'reconstructed_group',
          matchingEntriesCount: groupRows.length,
          existingDate: first.date,
          existingTotalCaisses: total,
        };
      }
    }

    // 1d. Registre local (imports effectués localement)
    const foundLocalSig = localHistory.find(
      (x) =>
        x.contentSignature === contentSignature ||
        (sigShort && x.shortContentHash === sigShort)
    );
    if (foundLocalSig) {
      return {
        isDuplicate: true,
        matchType: 'content_signature',
        source: 'local_registry',
        previousImport: foundLocalSig,
        existingDate: foundLocalSig.date,
        existingTotalCaisses: foundLocalSig.totalCaisses,
      };
    }
  }

  // ---------- 2. CONTRÔLE COMPLÉMENTAIRE : HASH BRUT DES FICHIERS PHOTOS ----------
  if (rawFilesHash) {
    const rawShort8 = getShortImportHash(rawFilesHash, 8);
    const byRawColumn = companyEntries.filter(
      (r) => r.photo_raw_hash && r.photo_raw_hash === rawFilesHash
    );
    if (byRawColumn.length > 0) {
      const total = roundFloatNoise(byRawColumn.reduce((s, r) => s + (Number(r.caisses) || 0), 0));
      return {
        isDuplicate: true,
        matchType: 'raw_files_hash',
        source: 'recolte_entries',
        matchingEntriesCount: byRawColumn.length,
        existingDate: byRawColumn[0].date,
        existingTotalCaisses: total,
      };
    }

    if (rawShort8) {
      const byRawTag = companyEntries.filter(
        (r) =>
          typeof r.notes === 'string' &&
          (r.notes.toUpperCase().includes(`[CARNET-RAW:${rawShort8}]`) ||
            r.notes.toUpperCase().includes(`[CARNET-PHOTO:${rawShort8}]`))
      );
      if (byRawTag.length > 0) {
        const total = roundFloatNoise(byRawTag.reduce((s, r) => s + (Number(r.caisses) || 0), 0));
        return {
          isDuplicate: true,
          matchType: 'raw_files_hash',
          source: 'recolte_notes',
          matchingEntriesCount: byRawTag.length,
          existingDate: byRawTag[0].date,
          existingTotalCaisses: total,
        };
      }
    }

    const foundLocalRaw = localHistory.find(
      (x) => x.rawFilesHash === rawFilesHash || x.fingerprint === rawFilesHash
    );
    if (foundLocalRaw) {
      return {
        isDuplicate: true,
        matchType: 'raw_files_hash',
        source: 'local_registry',
        previousImport: foundLocalRaw,
        existingDate: foundLocalRaw.date,
        existingTotalCaisses: foundLocalRaw.totalCaisses,
      };
    }
  }

  return { isDuplicate: false };
}

export function savePhotoImportDraft(companyId: string, state: PhotoImportValidationState): void {
  try {
    if (typeof localStorage === 'undefined' || !companyId) return;
    localStorage.setItem(`${PHOTO_IMPORT_DRAFT_KEY_PREFIX}${companyId}`, JSON.stringify(state));
  } catch {
    // Ignore quota errors on draft
  }
}

export function loadPhotoImportDraft(companyId: string): PhotoImportValidationState | null {
  try {
    if (typeof localStorage === 'undefined' || !companyId) return null;
    const raw = localStorage.getItem(`${PHOTO_IMPORT_DRAFT_KEY_PREFIX}${companyId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.columns) || !Array.isArray(parsed.rows)) return null;

    // Rétrocompatibilité éventuelle d'un ancien brouillon
    return {
      ...parsed,
      rawFilesHash: parsed.rawFilesHash || parsed.fingerprint || '',
      adminId: parsed.adminId || parsed.caporalId || '',
      adminNom: parsed.adminNom || parsed.caporalNom || 'Administrateur',
    } as PhotoImportValidationState;
  } catch {
    return null;
  }
}

export function clearPhotoImportDraft(companyId: string): void {
  try {
    if (typeof localStorage === 'undefined' || !companyId) return;
    localStorage.removeItem(`${PHOTO_IMPORT_DRAFT_KEY_PREFIX}${companyId}`);
  } catch {
    // Ignore
  }
}
