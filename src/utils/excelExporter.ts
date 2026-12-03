/**
 * Service d'exportation Excel conforme aux spécifications exactes :
 * - Feuille unique "Pointage"
 * - Colonnes exactes, dans cet ordre :
 *   Date | Domaine | N° ouvrier | Nom et prénom | Présence | Code tâche | Tâche | Serre | Heures supplémentaires
 * - Date au format JJ/MM/AAAA.
 * - Domaine : D1 à D5 (le domaine choisi ce jour-là pour le pointage).
 * - N° ouvrier : numéro de l'ouvrier.
 * - Nom et prénom : nom complet de l'ouvrier.
 * - Présence : "Présent" ou "Absent".
 * - Une ligne par couple (ouvrier, tâche) pour chaque date concernée.
 * - Un ouvrier affecté à plusieurs tâches : une ligne par tâche, avec les mêmes informations d'ouvrier.
 * - Un ouvrier présent sans aucune tâche (ni serre) : une seule ligne, avec Code tâche et Tâche vides.
 * - Un ouvrier pointé dans plusieurs domaines le même jour : une ligne par domaine conservée sans écrasement.
 * - Un ouvrier absent : une seule ligne, Présence = "Absent", Code tâche et Tâche vides.
 * - Les absents sont donc exportés.
 * - Heures supplémentaires : écrire la quantité et l'unité (ex : "2 ruban", "1 heure", "2 forfait").
 *   Si l'ouvrier a une entrée supplémentaire ce jour-là, la répéter sur chacune de ses lignes pour cette date. Vide si aucune entrée.
 * - Trier par date, puis par domaine, puis par numéro d'ouvrier, puis par code tâche, puis par serre.
 * - En-têtes en gras, largeur des colonnes ajustée, filtre automatique, volets figés sous la ligne d'en-tête.
 * - Nom de fichier : "pointage-JJ-MM-AAAA.xlsx" ou "pointage-JJ-MM-AAAA_au_JJ-MM-AAAA.xlsx".
 * - Téléchargement via Blob et lien avec attribut download.
 * - Confirmation : "Export terminé : X lignes".
 */

import * as XLSX from 'xlsx';
import {
  Company,
  Ouvrier,
  Tache,
  Domaine,
  Serre,
  Pointage,
  AffectationTache,
  HeureSupplementaire,
} from '../types';
import * as storage from '../services/storage';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';
import { fetchAllFromSupabase } from '../services/supabaseSync';
import {
  OUTBOX_KEYS,
  OutboxOp,
  extractTimestampMs,
  getOutboxOps,
  isDeletedTombstone,
} from '../services/syncOutbox';
import { getLocalDatesInRange } from './dateUtils';

export interface ExportPeriodParams {
  mode: 'unique' | 'periode';
  singleDate: string; // YYYY-MM-DD
  startDate: string;  // YYYY-MM-DD
  endDate: string;    // YYYY-MM-DD
}

export interface ExportResult {
  success: boolean;
  filename: string;
  totalLignes: number;
  error?: string;
}

export interface MergedPointageExportData {
  pointages?: Pointage[];
  affectations?: AffectationTache[];
  heuresSupplementaires?: HeureSupplementaire[];
  serres?: Serre[];
}

export interface MergedHistoriqueResult {
  pointages: Pointage[];
  affectations: AffectationTache[];
  heuresSupplementaires: HeureSupplementaire[];
  fromSupabase: boolean;
  pendingPointageCount: number;
  pendingAffectationCount: number;
  error?: string;
}

export function formatDateForFilename(dateIso: string): string {
  const parts = dateIso.split('-');
  if (parts.length === 3) {
    return `${parts[2]}-${parts[1]}-${parts[0]}`;
  }
  return dateIso;
}

export function formatDateForCell(dateIso: string): string {
  const parts = dateIso.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateIso;
}

/**
 * Fusionne sans doublon une collection locale, une collection distante Supabase et les opérations Outbox en attente.
 * - Les opérations Outbox en attente locales (upsert) sont toujours prioritaires et jamais perdues.
 * - Les enregistrements distants absents du cache local ne sont jamais perdus.
 * - Les tombstones et suppressions Outbox empêchent toute résurrection fantôme.
 */
function mergeRemoteAndLocalById<T extends { id: string; company_id?: string; date?: string }>(params: {
  tableName: string;
  companyId: string;
  localItems: T[];
  remoteItems: T[];
  outboxOps?: OutboxOp[];
  datesSet?: Set<string>;
}): T[] {
  const { tableName, companyId, localItems, remoteItems, outboxOps = [], datesSet } = params;
  const pendingUpsertById = new Map<string, T>();
  const pendingDeleteIds = new Set<string>();

  for (const op of outboxOps) {
    if (!op || op.table !== tableName || !op.entityId) continue;
    if (op.companyId && op.companyId !== companyId) continue;
    if (op.action === 'delete') {
      pendingDeleteIds.add(op.entityId);
    } else if (op.action === 'upsert' && op.data) {
      const candidate = { ...op.data, company_id: op.data.company_id || companyId } as T;
      if (!datesSet || (candidate.date && datesSet.has(candidate.date))) {
        pendingUpsertById.set(op.entityId, candidate);
      }
    }
  }

  const byId = new Map<string, T>();

  const shouldInclude = (item: T | null | undefined): item is T => {
    if (!item || !item.id) return false;
    if (item.company_id && item.company_id !== companyId) return false;
    if (datesSet && (!item.date || !datesSet.has(item.date))) return false;
    if (pendingDeleteIds.has(item.id) || isDeletedTombstone(tableName, item.id)) return false;
    return true;
  };

  for (const remote of remoteItems) {
    if (!shouldInclude(remote)) continue;
    byId.set(remote.id, { ...remote, company_id: remote.company_id || companyId });
  }

  for (const local of localItems) {
    if (!shouldInclude(local)) continue;
    const existing = byId.get(local.id);
    if (!existing) {
      byId.set(local.id, { ...local, company_id: local.company_id || companyId });
    } else {
      const localTs = extractTimestampMs(local);
      const remoteTs = extractTimestampMs(existing);
      if (localTs >= remoteTs) {
        byId.set(local.id, { ...local, company_id: local.company_id || companyId });
      }
    }
  }

  for (const [id, pendingItem] of pendingUpsertById.entries()) {
    if (!pendingDeleteIds.has(id) && !isDeletedTombstone(tableName, id)) {
      byId.set(id, pendingItem);
    }
  }

  return Array.from(byId.values());
}

export function mergePointagesLocalAndRemote(
  companyId: string,
  localPointages: Pointage[],
  remotePointages: Pointage[],
  outboxOps: OutboxOp[] = getOutboxOps(OUTBOX_KEYS.POINTAGE),
  datesSet?: Set<string>
): Pointage[] {
  return mergeRemoteAndLocalById<Pointage>({
    tableName: 'pointages',
    companyId,
    localItems: localPointages,
    remoteItems: remotePointages,
    outboxOps,
    datesSet,
  });
}

export function mergeAffectationsLocalAndRemote(
  companyId: string,
  localAffectations: AffectationTache[],
  remoteAffectations: AffectationTache[],
  outboxOps: OutboxOp[] = getOutboxOps(OUTBOX_KEYS.POINTAGE),
  datesSet?: Set<string>
): AffectationTache[] {
  return mergeRemoteAndLocalById<AffectationTache>({
    tableName: 'affectations',
    companyId,
    localItems: localAffectations,
    remoteItems: remoteAffectations,
    outboxOps,
    datesSet,
  });
}

export function mergeHeuresSuppLocalAndRemote(
  companyId: string,
  localItems: HeureSupplementaire[],
  remoteItems: HeureSupplementaire[],
  outboxOps: OutboxOp[] = getOutboxOps(OUTBOX_KEYS.SUPPLEMENTAIRES),
  datesSet?: Set<string>
): HeureSupplementaire[] {
  return mergeRemoteAndLocalById<HeureSupplementaire>({
    tableName: 'heures_supplementaires',
    companyId,
    localItems,
    remoteItems,
    outboxOps,
    datesSet,
  });
}

/**
 * Récupère et fusionne les données Supabase + cache local + file Outbox
 * pour un ensemble de dates données (Historique & Export Excel).
 * Ne perd jamais un pointage distant absent du cache local et ne duplique pas lors de la fusion.
 */
export async function fetchMergedHistoriqueForDates(
  companyId: string,
  dates: string[],
  options?: {
    client?: any;
    skipSessionCheck?: boolean;
    ignoreNavigatorOnline?: boolean;
  }
): Promise<MergedHistoriqueResult> {
  const cleanDates = Array.from(new Set(dates.map((d) => String(d || '').trim()).filter(Boolean)));
  const datesSet = cleanDates.length > 0 ? new Set(cleanDates) : undefined;

  const localPointages = storage.getAllPointages(companyId);
  const localAffectations = storage
    .getAffectationsRange(
      companyId,
      cleanDates.length > 0 ? [...cleanDates].sort()[0] : '0000-01-01',
      cleanDates.length > 0 ? [...cleanDates].sort()[cleanDates.length - 1] : '9999-12-31'
    );
  const localHeuresSupp = storage.getAllHeuresSupplementaires(companyId);

  const pointageOps = getOutboxOps(OUTBOX_KEYS.POINTAGE);
  const suppOps = getOutboxOps(OUTBOX_KEYS.SUPPLEMENTAIRES);

  const pendingPointageCount = pointageOps.filter(
    (op) =>
      op.table === 'pointages' &&
      (!op.companyId || op.companyId === companyId) &&
      (!datesSet || (op.data?.date && datesSet.has(op.data.date)))
  ).length;
  const pendingAffectationCount = pointageOps.filter(
    (op) =>
      op.table === 'affectations' &&
      (!op.companyId || op.companyId === companyId) &&
      (!datesSet || (op.data?.date && datesSet.has(op.data.date)))
  ).length;

  let remotePointages: Pointage[] = [];
  let remoteAffectations: AffectationTache[] = [];
  let remoteHeuresSupp: HeureSupplementaire[] = [];
  let fromSupabase = false;
  let errorMsg: string | undefined;

  const isOffline =
    !options?.ignoreNavigatorOnline && typeof navigator !== 'undefined' && navigator.onLine === false;
  const client = options?.client || (isSupabaseConfigured ? supabase : null);

  if (!isOffline && client) {
    let hasSession = Boolean(options?.skipSessionCheck);
    if (!hasSession && client?.auth?.getSession) {
      try {
        const { data } = await client.auth.getSession();
        hasSession = Boolean(data?.session);
      } catch {
        hasSession = false;
      }
    }

    if (hasSession) {
      try {
        const [ptgRes, affRes, hsRes] = await Promise.all([
          fetchAllFromSupabase(client, 'pointages', { companyId }),
          fetchAllFromSupabase(client, 'affectations', { companyId }),
          fetchAllFromSupabase(client, 'heures_supplementaires', { companyId }),
        ]);

        const errs: string[] = [];
        if (ptgRes.error) {
          errs.push(`pointages: ${ptgRes.error.message || String(ptgRes.error)}`);
        } else if (Array.isArray(ptgRes.data)) {
          remotePointages = ptgRes.data as Pointage[];
          if (remotePointages.length > 0) {
            storage.reconcilePointagesFromRemote(companyId, remotePointages);
          }
          fromSupabase = true;
        }

        if (affRes.error) {
          errs.push(`affectations: ${affRes.error.message || String(affRes.error)}`);
        } else if (Array.isArray(affRes.data)) {
          remoteAffectations = affRes.data as AffectationTache[];
          if (remoteAffectations.length > 0) {
            storage.reconcileAffectationsFromRemote(companyId, remoteAffectations);
          }
          fromSupabase = true;
        }

        if (hsRes.error) {
          errs.push(`heures_supplementaires: ${hsRes.error.message || String(hsRes.error)}`);
        } else if (Array.isArray(hsRes.data)) {
          remoteHeuresSupp = hsRes.data as HeureSupplementaire[];
          if (remoteHeuresSupp.length > 0) {
            storage.mergeHeuresSupplementairesServerData(remoteHeuresSupp);
          }
          fromSupabase = true;
        }

        if (errs.length > 0) {
          errorMsg = errs.join(' | ');
        }
      } catch (err: any) {
        errorMsg = err?.message || 'Erreur lors de la lecture Supabase.';
      }
    }
  }

  return {
    pointages: mergePointagesLocalAndRemote(
      companyId,
      localPointages,
      remotePointages,
      pointageOps,
      datesSet
    ),
    affectations: mergeAffectationsLocalAndRemote(
      companyId,
      localAffectations,
      remoteAffectations,
      pointageOps,
      datesSet
    ),
    heuresSupplementaires: mergeHeuresSuppLocalAndRemote(
      companyId,
      localHeuresSupp,
      remoteHeuresSupp,
      suppOps,
      datesSet
    ),
    fromSupabase,
    pendingPointageCount,
    pendingAffectationCount,
    error: errorMsg,
  };
}

/**
 * Formate le texte d'heures supplémentaires pour un ouvrier donné ce jour-là :
 * Ex : "2 ruban", "1 heure", "2 forfait", ou combiné "2 ruban, 1 heure"
 */
function formatHeuresSuppCell(suppEntries: HeureSupplementaire[]): string {
  if (!suppEntries || suppEntries.length === 0) return '';

  return suppEntries
    .map((s) => {
      const q = s.quantite !== undefined && s.quantite !== null
        ? s.quantite
        : s.heures !== undefined && s.heures !== null
        ? s.heures
        : '';
      const u = s.unite || (s.type === 'tache' ? 'ruban' : 'heure');
      if (q !== '') {
        return `${q} ${u}`.trim();
      }
      return `${u}`.trim();
    })
    .filter(Boolean)
    .join(', ');
}

export interface ExportRowItem {
  dateRaw: string;
  domaineNom: string;
  numeroOuvrier: number;
  codeTache: string;
  serreNom: string;
  cells: (string | number)[];
}

export function buildPointageExportRows(
  company: Company,
  ouvriers: Ouvrier[],
  taches: Tache[],
  domaines: Domaine[],
  defaultDomaineId: string,
  datesToExport: string[],
  mergedData?: MergedPointageExportData
): ExportRowItem[] {
  const ouvrierMap = new Map<string, Ouvrier>(ouvriers.map((o) => [o.id, o]));
  const tacheMap = new Map<string, Tache>(taches.map((t) => [t.id, t]));
  const domaineMap = new Map<string, Domaine>(domaines.map((d) => [d.id, d]));
  const companySerres: Serre[] = mergedData?.serres ?? storage.getSerres(company.id);
  const serreMap = new Map<string, Serre>(companySerres.map((s) => [s.id, s]));

  const activeWorkers = ouvriers.filter((o) => o.actif);
  const rows: ExportRowItem[] = [];

  datesToExport.forEach((dateIso) => {
    const dateCell = formatDateForCell(dateIso);

    const dayPointages: Pointage[] = mergedData?.pointages
      ? mergedData.pointages.filter((p) => (!p.company_id || p.company_id === company.id) && p.date === dateIso)
      : storage.getPointages(company.id, dateIso);

    const dayAffectations: AffectationTache[] = mergedData?.affectations
      ? mergedData.affectations.filter((a) => (!a.company_id || a.company_id === company.id) && a.date === dateIso)
      : storage.getAffectations(company.id, dateIso);

    const dayHeuresSupp: HeureSupplementaire[] = mergedData?.heuresSupplementaires
      ? mergedData.heuresSupplementaires.filter((h) => (!h.company_id || h.company_id === company.id) && h.date === dateIso)
      : storage.getHeuresSupplementaires(company.id, dateIso);

    let dayDominantDomNom = 'D2';
    const firstWithDom = dayPointages.find((p) => p.domaine_id);
    if (firstWithDom && firstWithDom.domaine_id) {
      const dom = domaineMap.get(firstWithDom.domaine_id);
      if (dom) dayDominantDomNom = dom.nom;
    } else {
      const defaultDom = domaineMap.get(defaultDomaineId);
      if (defaultDom) dayDominantDomNom = defaultDom.nom;
    }

    // Conserver TOUS les pointages présents par ouvrier (y compris multi-domaines)
    const presentPointagesByWorker = new Map<string, Pointage[]>();
    dayPointages.forEach((p) => {
      if (p.present !== false) {
        const list = presentPointagesByWorker.get(p.ouvrier_id) || [];
        list.push(p);
        presentPointagesByWorker.set(p.ouvrier_id, list);
      }
    });

    const workersForDateMap = new Map<string, Ouvrier>();
    activeWorkers.forEach((w) => workersForDateMap.set(w.id, w));
    dayPointages.forEach((p) => {
      const w = ouvrierMap.get(p.ouvrier_id);
      if (w) {
        workersForDateMap.set(w.id, w);
      } else if (p.ouvrier_id && p.present !== false) {
        // Ouvrier historique distant même si absent du cache référentiel local
        workersForDateMap.set(p.ouvrier_id, {
          id: p.ouvrier_id,
          company_id: company.id,
          numero: Number(p.numero_ouvrier || 0),
          nom: `Ouvrier #${p.numero_ouvrier || '?'}`,
          actif: false,
          createdAt: '',
        });
      }
    });

    const workersListForDate = Array.from(workersForDateMap.values());

    workersListForDate.forEach((ouvrier) => {
      const workerPresentPtgs = presentPointagesByWorker.get(ouvrier.id) || [];
      const workerSuppEntries = dayHeuresSupp.filter((h) => h.ouvrier_id === ouvrier.id);
      const heuresSuppText = formatHeuresSuppCell(workerSuppEntries);

      if (workerPresentPtgs.length === 0) {
        rows.push({
          dateRaw: dateIso,
          domaineNom: dayDominantDomNom,
          numeroOuvrier: ouvrier.numero,
          codeTache: '',
          serreNom: '',
          cells: [
            dateCell,
            dayDominantDomNom,
            ouvrier.numero,
            ouvrier.nom,
            'Absent',
            '',
            '',
            '',
            heuresSuppText,
          ],
        });
        return;
      }

      const allWorkerAffs = dayAffectations.filter((a) => a.ouvrier_id === ouvrier.id);
      const presentDomIds = new Set(
        workerPresentPtgs.map((p) => p.domaine_id || defaultDomaineId)
      );

      workerPresentPtgs.forEach((pointage, ptgIdx) => {
        const ptgDomId = pointage.domaine_id || defaultDomaineId;
        let workerDomNom = dayDominantDomNom;
        if (pointage.domaine_id) {
          const domObj = domaineMap.get(pointage.domaine_id);
          workerDomNom = domObj ? domObj.nom : pointage.domaine_id;
        }

        const scopedAffs =
          workerPresentPtgs.length === 1
            ? allWorkerAffs
            : allWorkerAffs.filter((a) => {
                const affDomId = a.domaine_id || defaultDomaineId;
                if (affDomId === ptgDomId) return true;
                return ptgIdx === 0 && !presentDomIds.has(affDomId);
              });

        if (scopedAffs.length > 0) {
          scopedAffs.forEach((aff) => {
            const t = tacheMap.get(aff.tache_id);
            const code = t?.code?.trim() || '';
            const nom = t?.nom?.trim() || '';
            const affDomNom = aff.domaine_id
              ? (domaineMap.get(aff.domaine_id)?.nom || aff.domaine_id)
              : workerDomNom;
            const serreNom =
              aff.serre_nom?.trim() ||
              (aff.serre_id ? serreMap.get(aff.serre_id)?.nom?.trim() : '') ||
              '';

            rows.push({
              dateRaw: dateIso,
              domaineNom: affDomNom,
              numeroOuvrier: ouvrier.numero,
              codeTache: code,
              serreNom,
              cells: [
                dateCell,
                affDomNom,
                ouvrier.numero,
                ouvrier.nom,
                'Présent',
                code,
                nom,
                serreNom,
                heuresSuppText,
              ],
            });
          });
        } else if (pointage.tache_id) {
          const t = tacheMap.get(pointage.tache_id);
          const code = t?.code?.trim() || '';
          const nom = t?.nom?.trim() || '';
          const serreNom =
            pointage.serre_nom?.trim() ||
            (pointage.serre_id ? serreMap.get(pointage.serre_id)?.nom?.trim() : '') ||
            '';

          rows.push({
            dateRaw: dateIso,
            domaineNom: workerDomNom,
            numeroOuvrier: ouvrier.numero,
            codeTache: code,
            serreNom,
            cells: [
              dateCell,
              workerDomNom,
              ouvrier.numero,
              ouvrier.nom,
              'Présent',
              code,
              nom,
              serreNom,
              heuresSuppText,
            ],
          });
        } else {
          // Présent sans tâche ni serre obligatoire : une seule ligne visible
          const legacySerreNom =
            pointage.serre_nom?.trim() ||
            (pointage.serre_id ? serreMap.get(pointage.serre_id)?.nom?.trim() : '') ||
            '';
          rows.push({
            dateRaw: dateIso,
            domaineNom: workerDomNom,
            numeroOuvrier: ouvrier.numero,
            codeTache: '',
            serreNom: legacySerreNom,
            cells: [
              dateCell,
              workerDomNom,
              ouvrier.numero,
              ouvrier.nom,
              'Présent',
              '',
              '',
              legacySerreNom,
              heuresSuppText,
            ],
          });
        }
      });
    });
  });

  rows.sort((a, b) => {
    if (a.dateRaw !== b.dateRaw) {
      return a.dateRaw.localeCompare(b.dateRaw);
    }
    if (a.domaineNom !== b.domaineNom) {
      return a.domaineNom.localeCompare(b.domaineNom);
    }
    if (a.numeroOuvrier !== b.numeroOuvrier) {
      return a.numeroOuvrier - b.numeroOuvrier;
    }
    if (a.codeTache !== b.codeTache) {
      return a.codeTache.localeCompare(b.codeTache);
    }
    return a.serreNom.localeCompare(b.serreNom);
  });

  return rows;
}

export function exportPointageExcel(
  company: Company,
  ouvriers: Ouvrier[],
  taches: Tache[],
  domaines: Domaine[],
  defaultDomaineId: string,
  period: ExportPeriodParams,
  mergedData?: MergedPointageExportData
): ExportResult {
  try {
    let datesToExport: string[] = [];
    let filename = '';

    if (period.mode === 'unique') {
      if (!period.singleDate || !period.singleDate.trim()) {
        return {
          success: false,
          filename: '',
          totalLignes: 0,
          error: 'Veuillez sélectionner une date valide pour l\'export.',
        };
      }
      datesToExport = [period.singleDate.trim()];
      filename = `pointage-${formatDateForFilename(period.singleDate.trim())}.xlsx`;
    } else {
      const start = period.startDate?.trim();
      const end = period.endDate?.trim();

      if (!start || !end) {
        return {
          success: false,
          filename: '',
          totalLignes: 0,
          error: 'Veuillez renseigner la date de début et la date de fin de la période.',
        };
      }

      if (start > end) {
        return {
          success: false,
          filename: '',
          totalLignes: 0,
          error: 'Période invalide : la date de début doit être antérieure ou égale à la date de fin.',
        };
      }

      datesToExport = getLocalDatesInRange(start, end);
      if (datesToExport.length === 0) {
        return {
          success: false,
          filename: '',
          totalLignes: 0,
          error: 'Période invalide ou vide.',
        };
      }

      filename = `pointage-${formatDateForFilename(start)}_au_${formatDateForFilename(end)}.xlsx`;
    }

    const rows = buildPointageExportRows(
      company,
      ouvriers,
      taches,
      domaines,
      defaultDomaineId,
      datesToExport,
      mergedData
    );

    const headers = [
      'Date',
      'Domaine',
      'N° ouvrier',
      'Nom et prénom',
      'Présence',
      'Code tâche',
      'Tâche',
      'Serre',
      'Heures supplémentaires',
    ];

    const sheetData: (string | number)[][] = [headers, ...rows.map((r) => r.cells)];

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet(sheetData);

    const totalRowsCount = sheetData.length;
    const numCols = headers.length;

    const colWidths: number[] = new Array(numCols).fill(12);
    sheetData.forEach((row) => {
      row.forEach((cell, colIdx) => {
        const len = String(cell !== undefined && cell !== null ? cell : '').length;
        if (len > colWidths[colIdx]) {
          colWidths[colIdx] = len;
        }
      });
    });

    worksheet['!cols'] = colWidths.map((w) => ({ wch: Math.max(w + 3, 12) }));

    const lastColLetter = XLSX.utils.encode_col(numCols - 1);
    worksheet['!autofilter'] = {
      ref: `A1:${lastColLetter}${Math.max(totalRowsCount, 1)}`,
    };

    worksheet['!views'] = [
      {
        state: 'frozen',
        ySplit: 1,
        xSplit: 0,
        topLeftCell: 'A2',
        activeCell: 'A2',
      },
    ];
    (worksheet as any)['!freeze'] = {
      state: 'frozen',
      ySplit: 1,
      xSplit: 0,
      topLeftCell: 'A2',
      activeCell: 'A2',
    };

    for (let c = 0; c < numCols; c++) {
      const cellAddress = XLSX.utils.encode_cell({ r: 0, c });
      if (worksheet[cellAddress]) {
        worksheet[cellAddress].s = {
          font: { bold: true, color: { rgb: '000000' } },
          fill: { fgColor: { rgb: 'E2E8F0' } },
        };
      }
    }

    XLSX.utils.book_append_sheet(workbook, worksheet, 'Pointage');

    if (typeof document !== 'undefined') {
      const wbout = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
      const blob = new Blob([wbout], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1500);
    }

    return {
      success: true,
      filename,
      totalLignes: rows.length,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur inconnue lors de l\'export.';
    return {
      success: false,
      filename: '',
      totalLignes: 0,
      error: msg,
    };
  }
}
