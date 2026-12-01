import { ContractuelActivite, ContractuelOuvrier, ContractuelPointage } from '../types';

const WORKER_META_TAG = '[CTRL_META:';
const REPL_META_TAG = '[REPL_META:';

export interface ContractuelOuvrierMeta {
  serres_ids?: string[];
  serres_noms?: string[];
  serres_texte?: string | null;
  roulement_fixe?: boolean;
  quinzaine_ref?: string | null;
  quinzaine_montant_forfait?: number | null;
  tache_habituelle?: string | null;
}

export interface ContractuelReplacementMeta {
  est_remplacement_roulement?: boolean;
  remplacement_de_ouvrier_id?: string | null;
  remplacement_de_nom?: string | null;
  remplacement_serres_ids?: string[];
  remplacement_serres_noms?: string[];
  remplacement_charge_dh?: number;
}

function extractTaggedJson<T>(rawText: string | null | undefined, tag: string): {
  cleanText: string;
  meta: T | null;
} {
  const raw = String(rawText || '');
  const idx = raw.indexOf(tag);
  if (idx === -1) {
    return { cleanText: raw.trim(), meta: null };
  }
  const afterTag = raw.slice(idx + tag.length);
  const closeIdx = afterTag.lastIndexOf(']');
  const jsonCandidate = closeIdx >= 0 ? afterTag.slice(0, closeIdx) : afterTag;
  const prefix = raw.slice(0, idx).replace(/\s*\|\s*$/, '').trim();
  try {
    const parsed = JSON.parse(jsonCandidate) as T;
    return { cleanText: prefix, meta: parsed };
  } catch {
    return { cleanText: raw.trim(), meta: null };
  }
}

export function stripContractuelMetaTags(rawText?: string | null): string {
  const step1 = extractTaggedJson<any>(rawText, WORKER_META_TAG).cleanText;
  const step2 = extractTaggedJson<any>(step1, REPL_META_TAG).cleanText;
  return step2;
}

export function encodeOuvrierNotesWithMeta(
  humanNotes: string | null | undefined,
  meta: ContractuelOuvrierMeta
): string | undefined {
  const cleanNotes = stripContractuelMetaTags(humanNotes);
  const compactMeta: ContractuelOuvrierMeta = {};
  if (Array.isArray(meta.serres_ids) && meta.serres_ids.length > 0) {
    compactMeta.serres_ids = meta.serres_ids;
  }
  if (Array.isArray(meta.serres_noms) && meta.serres_noms.length > 0) {
    compactMeta.serres_noms = meta.serres_noms;
  }
  if (meta.serres_texte) {
    compactMeta.serres_texte = meta.serres_texte;
  }
  if (meta.roulement_fixe !== undefined) {
    compactMeta.roulement_fixe = Boolean(meta.roulement_fixe);
  }
  if (meta.quinzaine_ref) {
    compactMeta.quinzaine_ref = meta.quinzaine_ref;
  }
  if (meta.quinzaine_montant_forfait !== undefined && meta.quinzaine_montant_forfait !== null) {
    compactMeta.quinzaine_montant_forfait = Number(meta.quinzaine_montant_forfait);
  }
  if (meta.tache_habituelle) {
    compactMeta.tache_habituelle = meta.tache_habituelle;
  }

  const hasMeta = Object.keys(compactMeta).length > 0;
  if (!hasMeta) return cleanNotes || undefined;

  const serializedTag = `${WORKER_META_TAG}${JSON.stringify(compactMeta)}]`;
  return cleanNotes ? `${cleanNotes} | ${serializedTag}` : serializedTag;
}

export function hydrateContractuelOuvrier<T extends Partial<ContractuelOuvrier>>(worker: T): T {
  const { cleanText, meta } = extractTaggedJson<ContractuelOuvrierMeta>(worker.notes, WORKER_META_TAG);
  const serresIds =
    Array.isArray(worker.serres_ids) && worker.serres_ids.length > 0
      ? worker.serres_ids
      : Array.isArray(meta?.serres_ids) && meta!.serres_ids!.length > 0
      ? meta!.serres_ids!
      : worker.serre_id
      ? [worker.serre_id]
      : [];

  const serresNoms =
    Array.isArray(worker.serres_noms) && worker.serres_noms.length > 0
      ? worker.serres_noms
      : Array.isArray(meta?.serres_noms) && meta!.serres_noms!.length > 0
      ? meta!.serres_noms!
      : [];

  const serresTexte =
    worker.serres_texte ??
    meta?.serres_texte ??
    (serresNoms.length > 0 ? serresNoms.join(', ') : null);

  return {
    ...worker,
    serre_id: worker.serre_id || serresIds[0] || null,
    serres_ids: serresIds,
    serres_noms: serresNoms,
    serres_texte: serresTexte,
    roulement_fixe:
      worker.roulement_fixe !== undefined
        ? Boolean(worker.roulement_fixe)
        : Boolean(meta?.roulement_fixe),
    quinzaine_ref: worker.quinzaine_ref ?? meta?.quinzaine_ref ?? null,
    quinzaine_montant_forfait:
      worker.quinzaine_montant_forfait !== undefined
        ? worker.quinzaine_montant_forfait
        : meta?.quinzaine_montant_forfait ?? null,
    tache_habituelle: worker.tache_habituelle ?? meta?.tache_habituelle ?? null,
    notes: cleanText || undefined,
  };
}

export function encodeReplacementMetaInText(
  humanText: string | null | undefined,
  meta: ContractuelReplacementMeta
): string | null {
  const cleanText = stripContractuelMetaTags(humanText);
  if (!meta.est_remplacement_roulement || !meta.remplacement_de_ouvrier_id) {
    return cleanText || null;
  }
  const compact: ContractuelReplacementMeta = {
    est_remplacement_roulement: true,
    remplacement_de_ouvrier_id: meta.remplacement_de_ouvrier_id,
    remplacement_de_nom: meta.remplacement_de_nom || null,
    remplacement_serres_ids: Array.isArray(meta.remplacement_serres_ids)
      ? meta.remplacement_serres_ids
      : [],
    remplacement_serres_noms: Array.isArray(meta.remplacement_serres_noms)
      ? meta.remplacement_serres_noms
      : [],
    remplacement_charge_dh:
      meta.remplacement_charge_dh !== undefined ? Number(meta.remplacement_charge_dh) : undefined,
  };
  const tag = `${REPL_META_TAG}${JSON.stringify(compact)}]`;
  return cleanText ? `${cleanText} | ${tag}` : tag;
}

export function hydrateContractuelPointage<T extends Partial<ContractuelPointage>>(ptg: T): T {
  const fromMotif = extractTaggedJson<ContractuelReplacementMeta>(
    ptg.motif_modification,
    REPL_META_TAG
  );
  let meta = fromMotif.meta;

  if (!meta && Array.isArray(ptg.activites)) {
    for (const a of ptg.activites) {
      if (a.est_remplacement_roulement && a.remplacement_de_ouvrier_id) {
        meta = {
          est_remplacement_roulement: true,
          remplacement_de_ouvrier_id: a.remplacement_de_ouvrier_id,
          remplacement_de_nom: a.remplacement_de_nom || null,
          remplacement_serres_ids: a.remplacement_serres_ids,
          remplacement_serres_noms: a.remplacement_serres_noms,
          remplacement_charge_dh: a.remplacement_charge_dh,
        };
        break;
      }
      const fromObs = extractTaggedJson<ContractuelReplacementMeta>(a.observation, REPL_META_TAG);
      if (fromObs.meta) {
        meta = fromObs.meta;
        break;
      }
    }
  }

  const hydratedActs = Array.isArray(ptg.activites)
    ? ptg.activites.map((a) => hydrateContractuelActivite(a, meta))
    : ptg.activites;

  return {
    ...ptg,
    motif_modification: fromMotif.cleanText || null,
    est_remplacement_roulement:
      ptg.est_remplacement_roulement !== undefined
        ? Boolean(ptg.est_remplacement_roulement)
        : Boolean(meta?.est_remplacement_roulement),
    remplacement_de_ouvrier_id:
      ptg.remplacement_de_ouvrier_id ?? meta?.remplacement_de_ouvrier_id ?? null,
    remplacement_de_nom: ptg.remplacement_de_nom ?? meta?.remplacement_de_nom ?? null,
    remplacement_serres_ids:
      Array.isArray(ptg.remplacement_serres_ids) && ptg.remplacement_serres_ids.length > 0
        ? ptg.remplacement_serres_ids
        : meta?.remplacement_serres_ids ?? [],
    remplacement_serres_noms:
      Array.isArray(ptg.remplacement_serres_noms) && ptg.remplacement_serres_noms.length > 0
        ? ptg.remplacement_serres_noms
        : meta?.remplacement_serres_noms ?? [],
    remplacement_charge_dh:
      ptg.remplacement_charge_dh !== undefined
        ? Number(ptg.remplacement_charge_dh)
        : meta?.remplacement_charge_dh,
    activites: hydratedActs,
  };
}

export function hydrateContractuelActivite<T extends Partial<ContractuelActivite>>(
  act: T,
  fallbackMeta?: ContractuelReplacementMeta | null
): T {
  const fromObs = extractTaggedJson<ContractuelReplacementMeta>(act.observation, REPL_META_TAG);
  const meta = fromObs.meta || fallbackMeta || null;
  return {
    ...act,
    observation: fromObs.cleanText || null,
    est_remplacement_roulement:
      act.est_remplacement_roulement !== undefined
        ? Boolean(act.est_remplacement_roulement)
        : Boolean(meta?.est_remplacement_roulement),
    remplacement_de_ouvrier_id:
      act.remplacement_de_ouvrier_id ?? meta?.remplacement_de_ouvrier_id ?? null,
    remplacement_de_nom: act.remplacement_de_nom ?? meta?.remplacement_de_nom ?? null,
    remplacement_serres_ids:
      Array.isArray(act.remplacement_serres_ids) && act.remplacement_serres_ids.length > 0
        ? act.remplacement_serres_ids
        : meta?.remplacement_serres_ids ?? [],
    remplacement_serres_noms:
      Array.isArray(act.remplacement_serres_noms) && act.remplacement_serres_noms.length > 0
        ? act.remplacement_serres_noms
        : meta?.remplacement_serres_noms ?? [],
    remplacement_charge_dh:
      act.remplacement_charge_dh !== undefined
        ? Number(act.remplacement_charge_dh)
        : meta?.remplacement_charge_dh,
  };
}
