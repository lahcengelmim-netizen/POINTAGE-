import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export interface ActiveWorkerHint {
  id: string;
  numero: number;
  nom: string;
}

export interface SerreHint {
  id: string;
  code: string;
  nom: string;
  domaine_id?: string | null;
}

export interface DomaineHint {
  id: string;
  nom: string;
}

export interface NotebookImageInput {
  mimeType: string;
  base64: string;
  pageIndex?: number;
}

export interface ExtractNotebookParams {
  images: NotebookImageInput[];
  activeWorkers: ActiveWorkerHint[];
  serres: SerreHint[];
  domaines: DomaineHint[];
  hintDate?: string;
  hintDomaineId?: string;
}

export class RecolteOcrServiceError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'RecolteOcrServiceError';
    this.statusCode = statusCode;
  }
}

function normalizeText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a: string, b: string): number {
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

function similarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  return Math.max(0, 1 - levenshtein(na, nb) / Math.max(na.length, nb.length));
}

function validateWorkerMatch(
  rawName: string,
  rawNumber: string | null | undefined,
  aiCandidateId: string | null | undefined,
  activeWorkers: ActiveWorkerHint[]
): {
  matchedOuvrierId: string | null;
  matchConfidence: 'exact' | 'uncertain' | 'unknown';
  matchReason?: string;
} {
  const byId = new Map(activeWorkers.map((w) => [w.id, w]));

  const numText =
    rawNumber ||
    (rawName.match(/(?:^|\s|#|\bn[°o]?\s*)(\d{1,4})(?:\s|$|-)/i)?.[1] ?? null);
  const parsedNum = numText ? parseInt(String(numText).replace(/\D/g, ''), 10) : NaN;

  if (!isNaN(parsedNum) && parsedNum > 0) {
    const byNum = activeWorkers.find((w) => Number(w.numero) === parsedNum);
    if (byNum) {
      return {
        matchedOuvrierId: byNum.id,
        matchConfidence: 'exact',
        matchReason: `Numéro #${byNum.numero}`,
      };
    }
  }

  const normRaw = normalizeText(rawName);
  if (normRaw) {
    const exacts = activeWorkers.filter((w) => normalizeText(w.nom) === normRaw);
    if (exacts.length === 1) {
      return { matchedOuvrierId: exacts[0].id, matchConfidence: 'exact', matchReason: 'Nom exact' };
    }
  }

  if (aiCandidateId && byId.has(aiCandidateId)) {
    const w = byId.get(aiCandidateId)!;
    const sim = normRaw ? similarity(normRaw, w.nom) : 0.7;
    return {
      matchedOuvrierId: w.id,
      matchConfidence: sim >= 0.85 ? 'exact' : 'uncertain',
      matchReason: sim >= 0.85 ? 'Correspondance IA confirmée' : 'Correspondance IA à vérifier',
    };
  }

  if (normRaw.length >= 2) {
    let best: ActiveWorkerHint | null = null;
    let bestScore = 0;
    for (const w of activeWorkers) {
      const s = similarity(normRaw, w.nom);
      if (s > bestScore) {
        bestScore = s;
        best = w;
      }
    }
    if (best && bestScore >= 0.85) {
      return { matchedOuvrierId: best.id, matchConfidence: 'exact', matchReason: 'Correspondance forte' };
    }
    if (best && bestScore >= 0.55) {
      return {
        matchedOuvrierId: best.id,
        matchConfidence: 'uncertain',
        matchReason: `Nom proche de ${best.nom} (${Math.round(bestScore * 100)}%)`,
      };
    }
  }

  return {
    matchedOuvrierId: null,
    matchConfidence: 'unknown',
    matchReason: 'Ouvrier inconnu — association manuelle requise',
  };
}

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new RecolteOcrServiceError(
      'Service OCR Gemini indisponible : variable GEMINI_API_KEY non configurée sur le serveur.',
      503
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const status = Number(err?.status || err?.code || 0);
      const msg = String(err?.message || '');
      const retryable =
        status === 429 ||
        status === 503 ||
        /RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|timeout/i.test(msg);
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 600 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

export async function extractRecolteNotebookFromImages(params: ExtractNotebookParams) {
  const { images, activeWorkers, serres, domaines, hintDate, hintDomaineId } = params;

  if (!Array.isArray(images) || images.length === 0) {
    throw new RecolteOcrServiceError('Aucune photo fournie pour l\'extraction.', 400);
  }
  if (images.length > 10) {
    throw new RecolteOcrServiceError('Maximum 10 pages par importation.', 400);
  }

  const ai = getAiClient();

  const workersDirectory = activeWorkers
    .slice(0, 400)
    .map((w) => `${w.id} | #${w.numero} | ${w.nom}`)
    .join('\n');

  const serresDirectory = serres
    .slice(0, 100)
    .map((s) => `${s.id} | ${s.code} | ${s.nom} | domaine=${s.domaine_id || 'dom_d2'}`)
    .join('\n');

  const domainesDirectory = domaines.map((d) => `${d.id} | ${d.nom}`).join('\n');

  const systemInstruction = `Tu es un expert en reconnaissance d'écriture manuscrite (OCR) spécialisé dans les carnets papier de récolte agricole marocains (français, darija transcrite en latin ou chiffres arabes/latins).
Règles strictes :
1. Lis attentivement chaque page fournie dans l'ordre (pageIndex 0, 1, ...). Identifie les en-têtes : date (format ISO YYYY-MM-DD si possible), domaine (D1, D2, D3, D5...), numéros ou noms de serres en colonnes (ex: S1, Serre 1, 2, 23...).
2. Pour chaque ligne d'ouvrier : relève exactement le nom manuscrit (rawWorkerName) et un éventuel numéro (#12) dans rawWorkerNumber.
3. Essaie de faire correspondre chaque ouvrier UNIQUEMENT à un id exact de la liste des OUVRIERS ACTIFS ci-dessous. N'invente jamais un nouvel ID ou un ouvrier inexistant. Si tu hésites, mets matchConfidence="uncertain" ou "unknown" et matchedOuvrierId=null.
4. Pour chaque cellule (ouvrier x colonne de serre) : lis le nombre de caisses (entier ou décimal ex: 12 ou 12.5). Si la case est vide ou barrée sans chiffre, mets caisses=null. Si le chiffre est ambigu/mal écrit/raturé, mets uncertain=true et indique ce que tu vois dans rawText.
5. Relève aussi si présents sur le papier : le total manuscrit par ligne (handwrittenRowTotal), le total manuscrit en bas de chaque colonne de serre (handwrittenTotal dans serresDetected), et le total général manuscrit du carnet (handwrittenGrandTotal).
6. Ne corrige pas silencieusement les totaux pour les faire correspondre : extrais ce qui est réellement écrit sur le papier pour que l'administrateur puisse comparer les totaux manuscrits vs calculés.
7. Si plusieurs pages contiennent les mêmes colonnes de serres (suite du même carnet), réutilise les mêmes columnKey (ex: "col_s1") ; si de nouvelles serres apparaissent sur la page suivante, crée de nouvelles colonnes.`;

  const userPrompt = `Analyse ces ${images.length} photo(s) du carnet papier de récolte.
Date suggérée par l'interface : ${hintDate || 'non précisée'}
Domaine suggéré : ${hintDomaineId || 'non précisé'}

DOMAINES OFFICIELS :
${domainesDirectory || 'Aucun'}

SERRES OFFICIELLES :
${serresDirectory || 'Aucune'}

OUVRIERS ACTIFS AUTORISÉS (format: id | #numero | nom) :
${workersDirectory || 'Aucun'}`;

  const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = images.map(
    (img) => ({
      inlineData: {
        mimeType: img.mimeType || 'image/jpeg',
        data: img.base64,
      },
    })
  );
  parts.push({ text: userPrompt });

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              dateDetected: {
                type: Type.STRING,
                nullable: true,
                description: 'Date de récolte normalisée YYYY-MM-DD si lisible, sinon null.',
              },
              dateRaw: {
                type: Type.STRING,
                nullable: true,
                description: 'Texte exact de la date lue sur le carnet.',
              },
              domaineDetected: {
                type: Type.STRING,
                nullable: true,
                description: 'Nom ou code du domaine lu sur le carnet (ex: D2, D3, D5).',
              },
              matchedDomaineId: {
                type: Type.STRING,
                nullable: true,
                description: 'ID du domaine officiel correspondant si identifiable.',
              },
              serresDetected: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    columnKey: { type: Type.STRING, description: 'Clé unique de colonne ex: col_1' },
                    labelRaw: { type: Type.STRING, description: 'En-tête manuscrit ex: S1, Serre 2' },
                    serreNumber: { type: Type.INTEGER, nullable: true },
                    handwrittenTotal: { type: Type.NUMBER, nullable: true },
                    totalUncertain: { type: Type.BOOLEAN },
                  },
                  required: ['columnKey', 'labelRaw', 'totalUncertain'],
                },
              },
              rows: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    pageIndex: { type: Type.INTEGER },
                    rowIndex: { type: Type.INTEGER },
                    rawWorkerName: { type: Type.STRING },
                    rawWorkerNumber: { type: Type.STRING, nullable: true },
                    matchedOuvrierId: { type: Type.STRING, nullable: true },
                    matchConfidence: { type: Type.STRING, enum: ['exact', 'uncertain', 'unknown'] },
                    matchReason: { type: Type.STRING, nullable: true },
                    quantities: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          columnKey: { type: Type.STRING },
                          caisses: { type: Type.NUMBER, nullable: true },
                          rawText: { type: Type.STRING },
                          uncertain: { type: Type.BOOLEAN },
                        },
                        required: ['columnKey', 'rawText', 'uncertain'],
                      },
                    },
                    handwrittenRowTotal: { type: Type.NUMBER, nullable: true },
                  },
                  required: ['pageIndex', 'rowIndex', 'rawWorkerName', 'matchConfidence', 'quantities'],
                },
              },
              handwrittenGrandTotal: { type: Type.NUMBER, nullable: true },
              handwrittenGrandTotalUncertain: { type: Type.BOOLEAN },
              handwrittenWorkersCount: { type: Type.INTEGER, nullable: true },
              pageWarnings: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['serresDetected', 'rows', 'handwrittenGrandTotalUncertain', 'pageWarnings'],
          },
        },
      })
    );

    const jsonText = (response.text || '').trim();
    if (!jsonText) {
      throw new RecolteOcrServiceError('Réponse vide retournée par le modèle OCR.', 502);
    }

    const parsed = JSON.parse(jsonText);

    // Post-validation stricte : s'assurer qu'aucun matchedOuvrierId inventé par l'IA ne passe
    const validatedRows = Array.isArray(parsed.rows)
      ? parsed.rows.map((r: any, idx: number) => {
          const check = validateWorkerMatch(
            String(r?.rawWorkerName || ''),
            r?.rawWorkerNumber ? String(r.rawWorkerNumber) : null,
            r?.matchedOuvrierId ? String(r.matchedOuvrierId) : null,
            activeWorkers
          );
          return {
            pageIndex: Number(r?.pageIndex) || 0,
            rowIndex: Number(r?.rowIndex ?? idx),
            rawWorkerName: String(r?.rawWorkerName || ''),
            rawWorkerNumber: r?.rawWorkerNumber ? String(r.rawWorkerNumber) : null,
            matchedOuvrierId: check.matchedOuvrierId,
            matchConfidence: check.matchConfidence,
            matchReason: check.matchReason || (r?.matchReason ? String(r.matchReason) : undefined),
            quantities: Array.isArray(r?.quantities)
              ? r.quantities.map((q: any) => ({
                  columnKey: String(q?.columnKey || ''),
                  caisses:
                    q?.caisses !== null && q?.caisses !== undefined && !isNaN(Number(q.caisses))
                      ? Math.max(0, Math.round(Number(q.caisses) * 10000) / 10000)
                      : null,
                  rawText: String(q?.rawText || ''),
                  uncertain: Boolean(q?.uncertain),
                }))
              : [],
            handwrittenRowTotal:
              r?.handwrittenRowTotal !== null &&
              r?.handwrittenRowTotal !== undefined &&
              !isNaN(Number(r.handwrittenRowTotal))
                ? Number(r.handwrittenRowTotal)
                : null,
          };
        })
      : [];

    const validDomaineIds = new Set(domaines.map((d) => d.id));
    const safeMatchedDomaineId =
      parsed.matchedDomaineId && validDomaineIds.has(String(parsed.matchedDomaineId))
        ? String(parsed.matchedDomaineId)
        : null;

    return {
      dateDetected:
        typeof parsed.dateDetected === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateDetected.trim())
          ? parsed.dateDetected.trim()
          : null,
      dateRaw: parsed.dateRaw ? String(parsed.dateRaw) : null,
      domaineDetected: parsed.domaineDetected ? String(parsed.domaineDetected) : null,
      matchedDomaineId: safeMatchedDomaineId,
      serresDetected: Array.isArray(parsed.serresDetected)
        ? parsed.serresDetected.map((s: any, idx: number) => ({
            columnKey: String(s?.columnKey || `col_${idx + 1}`),
            labelRaw: String(s?.labelRaw || `Serre ${idx + 1}`),
            serreNumber:
              s?.serreNumber !== null && s?.serreNumber !== undefined && !isNaN(Number(s.serreNumber))
                ? Number(s.serreNumber)
                : null,
            handwrittenTotal:
              s?.handwrittenTotal !== null &&
              s?.handwrittenTotal !== undefined &&
              !isNaN(Number(s.handwrittenTotal))
                ? Number(s.handwrittenTotal)
                : null,
            totalUncertain: Boolean(s?.totalUncertain),
          }))
        : [],
      rows: validatedRows,
      handwrittenGrandTotal:
        parsed.handwrittenGrandTotal !== null &&
        parsed.handwrittenGrandTotal !== undefined &&
        !isNaN(Number(parsed.handwrittenGrandTotal))
          ? Number(parsed.handwrittenGrandTotal)
          : null,
      handwrittenGrandTotalUncertain: Boolean(parsed.handwrittenGrandTotalUncertain),
      handwrittenWorkersCount:
        parsed.handwrittenWorkersCount !== null &&
        parsed.handwrittenWorkersCount !== undefined &&
        !isNaN(Number(parsed.handwrittenWorkersCount))
          ? Number(parsed.handwrittenWorkersCount)
          : null,
      pageWarnings: Array.isArray(parsed.pageWarnings)
        ? parsed.pageWarnings.map((w: any) => String(w)).filter(Boolean)
        : [],
    };
  } catch (err: any) {
    if (err instanceof RecolteOcrServiceError) throw err;
    const status = Number(err?.status || err?.code || 500);
    const rawMsg = String(err?.message || 'Erreur lors de l\'analyse OCR Gemini.');
    if (status === 400 || /API_KEY_INVALID/i.test(rawMsg)) {
      throw new RecolteOcrServiceError(
        'Clé API Gemini invalide ou requête refusée. Vérifiez Settings > Secrets.',
        400
      );
    }
    if (status === 403 || /PERMISSION_DENIED/i.test(rawMsg)) {
      throw new RecolteOcrServiceError(
        'Accès refusé par Gemini API. Vérifiez la clé dans Settings > Secrets.',
        403
      );
    }
    if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      throw new RecolteOcrServiceError(
        'Quota Gemini temporairement dépassé. Réessayez dans quelques instants.',
        429
      );
    }
    throw new RecolteOcrServiceError(rawMsg, status >= 400 && status < 600 ? status : 500);
  }
}
