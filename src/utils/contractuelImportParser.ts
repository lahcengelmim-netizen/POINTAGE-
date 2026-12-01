import * as XLSX from 'xlsx';
import { ContractuelOuvrier, Domaine, ModeRemuneration, Serre } from '../types';
import { getSerresForDomaine } from '../services/storage';
import { encodeOuvrierNotesWithMeta } from './contractuelMeta';

export interface ParsedContractuelOuvrierRow {
  rowIndex: number;
  rawNomPrenom: string;
  rawDomaine: string;
  rawSerre: string;
  rawPaiement: string | number;
  rawRoulement?: string;
  rawMatricule?: string;

  nom: string;
  prenom: string;
  nom_complet: string;
  matricule?: string;

  resolvedDomaine: Domaine | null;
  domaineId: string;
  domaineCode: string;

  resolvedSerres: Serre[];
  isToutesSerres: boolean;
  serreIds: string[];
  serreNoms: string[];
  serreTexte: string;

  prix_convenu: number;
  mode_remuneration: ModeRemuneration;
  unite: string;
  roulement_fixe: boolean;
  tache_habituelle?: string;

  isValid: boolean;
  errors: string[];
  warnings: string[];
}

export interface DetectedContractuelColumns {
  colNomComplet: string;
  colNom: string;
  colPrenom: string;
  colDomaine: string;
  colSerre: string;
  colPaiement: string;
  colMatricule: string;
  colRoulement: string;
}

export function normalizeTextAscii(value?: string | number | null): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitNomEtPrenom(
  rawFullName?: string | null,
  rawNom?: string | null,
  rawPrenom?: string | null
): { nom: string; prenom: string; nom_complet: string } {
  const nomDirect = String(rawNom || '').trim();
  const prenomDirect = String(rawPrenom || '').trim();
  if (nomDirect) {
    const nomUp = nomDirect.toUpperCase();
    const full = prenomDirect ? `${nomUp} ${prenomDirect}`.trim() : nomUp;
    return { nom: nomUp, prenom: prenomDirect, nom_complet: full };
  }

  const raw = String(rawFullName || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) {
    return { nom: '', prenom: '', nom_complet: '' };
  }

  // Format "NOM, Prénom"
  if (raw.includes(',')) {
    const [left, ...rest] = raw.split(',');
    const nom = left.trim().toUpperCase();
    const prenom = rest.join(' ').trim();
    return {
      nom,
      prenom,
      nom_complet: prenom ? `${nom} ${prenom}` : nom,
    };
  }

  const parts = raw.split(' ').filter(Boolean);
  if (parts.length === 1) {
    const nom = parts[0].toUpperCase();
    return { nom, prenom: '', nom_complet: nom };
  }

  const nom = parts[0].toUpperCase();
  const prenom = parts.slice(1).join(' ');
  return {
    nom,
    prenom,
    nom_complet: `${nom} ${prenom}`.trim(),
  };
}

export function normalizeContractuelDomaineFromInput(
  rawDomaine: string | null | undefined,
  domaines: Domaine[]
): Domaine | null {
  const clean = normalizeTextAscii(rawDomaine);
  if (!clean) return null;

  const compact = clean.replace(/[^A-Z0-9]/g, '');
  const exact = domaines.find((d) => {
    const dId = normalizeTextAscii(d.id).replace(/[^A-Z0-9]/g, '');
    const dNom = normalizeTextAscii(d.nom).replace(/[^A-Z0-9]/g, '');
    return dId === compact || dNom === compact;
  });
  if (exact) return exact;

  // Extraire numéro de domaine : D2, D002, DOM_D2, DOMAINE 2, 2
  const numMatch = clean.match(/(?:DOM(?:AINE)?[_\s-]*D?|D)0*(\d+)\b/) || clean.match(/^0*(\d+)$/);
  if (numMatch?.[1]) {
    const num = parseInt(numMatch[1], 10);
    const matched = domaines.find((d) => {
      const dm = normalizeTextAscii(`${d.nom} ${d.id}`).match(/D0*(\d+)/);
      return dm?.[1] && parseInt(dm[1], 10) === num;
    });
    if (matched) return matched;
  }

  return null;
}

function parseSingleSerreInPool(token: string, pool: Serre[]): Serre | null {
  const clean = normalizeTextAscii(token);
  if (!clean) return null;

  const direct = pool.find((s) => {
    const sCode = normalizeTextAscii(s.code);
    const sNom = normalizeTextAscii(s.nom);
    const sId = normalizeTextAscii(s.id);
    return sCode === clean || sNom === clean || sId === clean;
  });
  if (direct) return direct;

  // Extraire le numéro de serre en gérant S1, S01, SERRE 1, D2-S1, D002S1, D5-S23, 23
  const numMatch =
    clean.match(/(?:D0*\d+[-_\s]*)?(?:SERRE|S)[_\s-]*0*(\d+)$/) ||
    clean.match(/^0*(\d+)$/);
  if (numMatch?.[1]) {
    const targetNum = parseInt(numMatch[1], 10);
    const byNum = pool.find((s) => {
      const sm =
        normalizeTextAscii(s.code).match(/(?:S|SERRE)[_\s-]*0*(\d+)$/) ||
        normalizeTextAscii(s.nom).match(/(?:S|SERRE)[_\s-]*0*(\d+)$/);
      return sm?.[1] && parseInt(sm[1], 10) === targetNum;
    });
    if (byNum) return byNum;
  }

  return null;
}

function expandRangeToken(token: string): string[] {
  const clean = normalizeTextAscii(token);
  // Ne pas confondre un préfixe domaine comme D5-S23 ou D2-S1 avec une plage !
  if (/^D0*\d+[-_\s]*S\d+$/.test(clean)) {
    return [token.trim()];
  }
  const rangeMatch = clean.match(/^(?:S|SERRE\s*)?0*(\d+)\s*(?:-|–|AU|A)\s*(?:S|SERRE\s*)?0*(\d+)$/);
  if (rangeMatch?.[1] && rangeMatch?.[2]) {
    const start = parseInt(rangeMatch[1], 10);
    const end = parseInt(rangeMatch[2], 10);
    if (end >= start && end - start <= 30) {
      const expanded: string[] = [];
      for (let n = start; n <= end; n++) {
        expanded.push(`S${n}`);
      }
      return expanded;
    }
  }
  return [token.trim()];
}

export function resolveDomainFilteredSerres(
  rawSerre: string | null | undefined,
  domaine: Domaine | null,
  allSerres: Serre[],
  allDomaines: Domaine[]
): {
  resolvedSerres: Serre[];
  isToutesSerres: boolean;
  invalidTokens: string[];
  wrongDomaineTokens: Array<{ token: string; actualDomaine: string }>;
} {
  const raw = String(rawSerre || '').trim();
  if (!raw || !domaine) {
    return {
      resolvedSerres: [],
      isToutesSerres: false,
      invalidTokens: [],
      wrongDomaineTokens: [],
    };
  }

  const domaineSerres = getSerresForDomaine(allSerres, domaine.id, allDomaines);
  const norm = normalizeTextAscii(raw);

  if (
    norm === 'TOUTES LES SERRES' ||
    norm === 'TOUTES SERRES' ||
    norm === 'TOUTES' ||
    norm === 'ALL'
  ) {
    return {
      resolvedSerres: domaineSerres,
      isToutesSerres: true,
      invalidTokens: [],
      wrongDomaineTokens: [],
    };
  }

  const rawTokens = raw
    .split(/[,;+/&|]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .flatMap(expandRangeToken);

  const resolvedSerres: Serre[] = [];
  const seenIds = new Set<string>();
  const invalidTokens: string[] = [];
  const wrongDomaineTokens: Array<{ token: string; actualDomaine: string }> = [];

  const activeAll = (allSerres || []).filter((s) => s.actif !== false);

  for (const token of rawTokens) {
    const matchInDom = parseSingleSerreInPool(token, domaineSerres);
    if (matchInDom) {
      if (!seenIds.has(matchInDom.id)) {
        seenIds.add(matchInDom.id);
        resolvedSerres.push(matchInDom);
      }
      continue;
    }

    const matchOther = parseSingleSerreInPool(token, activeAll);
    if (matchOther && matchOther.domaine_id && matchOther.domaine_id !== domaine.id) {
      const actualDom =
        allDomaines.find((d) => d.id === matchOther.domaine_id)?.nom ||
        matchOther.domaine_id.replace(/^dom_/i, '').toUpperCase();
      wrongDomaineTokens.push({ token, actualDomaine: actualDom });
    } else {
      invalidTokens.push(token);
    }
  }

  return {
    resolvedSerres,
    isToutesSerres: false,
    invalidTokens,
    wrongDomaineTokens,
  };
}

export function detectContractuelImportColumns(headers: string[]): DetectedContractuelColumns {
  const findCol = (patterns: RegExp[], exclude?: RegExp) => {
    for (const h of headers) {
      const norm = normalizeTextAscii(h);
      if (exclude && exclude.test(norm)) continue;
      if (patterns.some((p) => p.test(norm))) return h;
    }
    return '';
  };

  const colNomComplet = findCol([
    /^NOM\s*(ET|&|\/|\+)\s*PRENOM/,
    /^NOM[_\s]*COMPLET/,
    /^OUVRIER/,
    /^TRAVAILLEUR/,
    /^FULL[_\s]*NAME/,
  ]);

  const colNom = findCol(
    [/^NOM$/, /^NOM\b/, /LASTNAME/, /SURNAME/],
    /PRENOM|COMPLET|DOMAINE|SERRE/
  );
  const colPrenom = findCol([/PRENOM/, /FIRSTNAME/]);
  const colDomaine = findCol([/DOMAINE/, /^DT$/, /^SECTEUR/, /FERME/]);
  const colSerre = findCol([/SERRE/, /^SERRES$/, /SERREID/]);
  const colPaiement = findCol([
    /PAIEMENT/,
    /MONTANT/,
    /PRIX/,
    /TARIF/,
    /SALAIRE/,
    /\bDH\b/,
  ]);
  const colMatricule = findCol([/MATRICULE/, /^CODE$/, /^ID$/]);
  const colRoulement = findCol([/ROULEMENT/, /TACHE/, /POSTE/, /QUINZAINE/]);

  return {
    colNomComplet,
    colNom,
    colPrenom,
    colDomaine,
    colSerre,
    colPaiement,
    colMatricule,
    colRoulement,
  };
}

export function parsePaiementAmount(rawValue: string | number | null | undefined): number {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) ? Math.round(rawValue * 100) / 100 : NaN;
  }
  const str = String(rawValue ?? '')
    .replace(/\bDH\b/gi, '')
    .replace(/\bMAD\b/gi, '')
    .replace(/\s+/g, '')
    .replace(',', '.')
    .trim();
  if (!str) return NaN;
  const num = Number(str);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : NaN;
}

export function parseContractuelOuvrierRows(params: {
  rawData: Record<string, any>[];
  columns: DetectedContractuelColumns;
  domaines: Domaine[];
  serres: Serre[];
  defaultDomaineId?: string;
  defaultRoulement?: boolean;
}): ParsedContractuelOuvrierRow[] {
  const { rawData, columns, domaines, serres, defaultDomaineId, defaultRoulement } = params;

  return rawData.map((row, index) => {
    const errors: string[] = [];
    const warnings: string[] = [];

    const rawNomPrenom = columns.colNomComplet ? String(row[columns.colNomComplet] ?? '').trim() : '';
    const rawNomSep = columns.colNom ? String(row[columns.colNom] ?? '').trim() : '';
    const rawPrenomSep = columns.colPrenom ? String(row[columns.colPrenom] ?? '').trim() : '';

    const { nom, prenom, nom_complet } = splitNomEtPrenom(rawNomPrenom, rawNomSep, rawPrenomSep);
    if (!nom) {
      errors.push('Nom et prénom manquants');
    }

    const rawDomaine = columns.colDomaine ? String(row[columns.colDomaine] ?? '').trim() : '';
    let resolvedDomaine = normalizeContractuelDomaineFromInput(rawDomaine, domaines);
    if (!resolvedDomaine && !rawDomaine && defaultDomaineId) {
      resolvedDomaine = domaines.find((d) => d.id === defaultDomaineId) || null;
      if (resolvedDomaine) {
        warnings.push(`Domaine par défaut utilisé (${resolvedDomaine.nom})`);
      }
    }
    if (!resolvedDomaine) {
      errors.push(
        rawDomaine
          ? `Domaine "${rawDomaine}" inconnu (attendu: D2, D3, D5, D1, D4)`
          : 'Domaine obligatoire (ex: D2, D3, D5)'
      );
    }

    const rawSerre = columns.colSerre ? String(row[columns.colSerre] ?? '').trim() : '';
    const serreRes = resolveDomainFilteredSerres(rawSerre, resolvedDomaine, serres, domaines);

    if (serreRes.wrongDomaineTokens.length > 0) {
      serreRes.wrongDomaineTokens.forEach((wt) => {
        errors.push(
          `Serre "${wt.token}" appartient à ${wt.actualDomaine}, incompatible avec ${resolvedDomaine?.nom || rawDomaine}`
        );
      });
    }
    if (serreRes.invalidTokens.length > 0) {
      errors.push(
        `Serre(s) introuvable(s) dans ${resolvedDomaine?.nom || 'ce domaine'} : ${serreRes.invalidTokens.join(', ')}`
      );
    }
    if (!rawSerre) {
      warnings.push('Aucune serre précisée');
    }

    const rawPaiement = columns.colPaiement ? row[columns.colPaiement] : '';
    const prix = parsePaiementAmount(rawPaiement);
    if (isNaN(prix) || prix < 0) {
      errors.push('Paiement (DH) invalide ou négatif');
    }

    const rawRoulement = columns.colRoulement ? String(row[columns.colRoulement] ?? '').trim() : '';
    const normRoul = normalizeTextAscii(rawRoulement);
    const hasRoulementHint =
      normRoul.includes('ROULEMENT') ||
      normRoul === 'OUI' ||
      normRoul === 'FIXE' ||
      normRoul === 'TRUE' ||
      normRoul === '1';

    const roulementFixe =
      rawRoulement !== ''
        ? hasRoulementHint
        : defaultRoulement !== undefined
        ? defaultRoulement
        : serreRes.resolvedSerres.length > 0;

    const serreIds = serreRes.resolvedSerres.map((s) => s.id);
    const serreNoms = serreRes.resolvedSerres.map((s) => s.nom);
    const serreTexte = serreRes.isToutesSerres
      ? 'Toutes les serres'
      : serreNoms.length > 0
      ? serreNoms.join(', ')
      : rawSerre;

    const matricule = columns.colMatricule
      ? String(row[columns.colMatricule] ?? '').trim().toUpperCase() || undefined
      : undefined;

    return {
      rowIndex: index + 1,
      rawNomPrenom: rawNomPrenom || nom_complet,
      rawDomaine,
      rawSerre,
      rawPaiement,
      rawRoulement,
      rawMatricule: matricule,
      nom,
      prenom,
      nom_complet,
      matricule,
      resolvedDomaine,
      domaineId: resolvedDomaine?.id || 'dom_d2',
      domaineCode: resolvedDomaine?.nom || rawDomaine || 'D2',
      resolvedSerres: serreRes.resolvedSerres,
      isToutesSerres: serreRes.isToutesSerres,
      serreIds,
      serreNoms,
      serreTexte,
      prix_convenu: isNaN(prix) ? 0 : prix,
      mode_remuneration: 'JOUR',
      unite: 'JOUR',
      roulement_fixe: roulementFixe,
      tache_habituelle: roulementFixe ? 'Roulement' : rawRoulement || undefined,
      isValid: errors.length === 0,
      errors,
      warnings,
    };
  });
}

export function buildOuvrierPayloadFromImportRow(
  row: ParsedContractuelOuvrierRow,
  quinzaineRef?: string | null
): Partial<ContractuelOuvrier> & { nom: string; prix_convenu: number; serre_nom?: string; taches?: string } {
  const humanParts: string[] = [];
  if (row.serreTexte) humanParts.push(`Serres: ${row.serreTexte}`);
  if (row.roulement_fixe) humanParts.push('Roulement fixe');

  const notesWithMeta = encodeOuvrierNotesWithMeta(humanParts.join(' | '), {
    serres_ids: row.serreIds,
    serres_noms: row.serreNoms,
    serres_texte: row.serreTexte || null,
    roulement_fixe: row.roulement_fixe,
    quinzaine_ref: quinzaineRef || null,
    tache_habituelle: row.tache_habituelle || (row.roulement_fixe ? 'Roulement' : null),
  });

  return {
    nom: row.nom,
    prenom: row.prenom,
    nom_complet: row.nom_complet,
    matricule: row.matricule,
    domaine_id: row.domaineId,
    serre_id: row.serreIds[0] || null,
    serres_ids: row.serreIds,
    serres_noms: row.serreNoms,
    serres_texte: row.serreTexte || null,
    serre_nom: row.serreTexte,
    roulement_fixe: row.roulement_fixe,
    quinzaine_ref: quinzaineRef || null,
    tache_habituelle: row.tache_habituelle || (row.roulement_fixe ? 'Roulement' : null),
    taches: row.tache_habituelle || (row.roulement_fixe ? 'Roulement' : undefined),
    mode_remuneration: row.mode_remuneration,
    prix_convenu: row.prix_convenu,
    unite: row.unite,
    notes: notesWithMeta,
  };
}

export function buildContractuelsImportTemplateWorkbook(
  domaines: Domaine[],
  serres: Serre[]
): { wb: XLSX.WorkBook; fileName: string } {
  const sampleRows = [
    {
      'Nom et Prénom': 'ALAMI MOHAMED',
      'Domaine': 'D2',
      'Serre': 'S1, S2',
      'Paiement': 120,
    },
    {
      'Nom et Prénom': 'BENSAID FATIMA',
      'Domaine': 'D3',
      'Serre': 'S16, S17',
      'Paiement': 115,
    },
    {
      'Nom et Prénom': 'CHRAIBI KHADIJA',
      'Domaine': 'D5',
      'Serre': 'D5-S23, D5-S24',
      'Paiement': 130,
    },
  ];

  const refRows: Array<{ Domaine: string; 'Code Serre': string; 'Nom Serre': string }> = [];
  const orderedDomaines =
    domaines.length > 0
      ? domaines
      : [
          { id: 'dom_d2', company_id: 'cie_lahcen_pointeur', nom: 'D2', ordre: 1 },
          { id: 'dom_d3', company_id: 'cie_lahcen_pointeur', nom: 'D3', ordre: 2 },
          { id: 'dom_d5', company_id: 'cie_lahcen_pointeur', nom: 'D5', ordre: 3 },
        ];

  orderedDomaines.forEach((d) => {
    const domSerres = getSerresForDomaine(serres, d.id, orderedDomaines);
    domSerres.forEach((s) => {
      refRows.push({
        Domaine: d.nom,
        'Code Serre': s.code,
        'Nom Serre': s.nom,
      });
    });
  });

  const wb = XLSX.utils.book_new();
  const wsMain = XLSX.utils.json_to_sheet(sampleRows);
  wsMain['!cols'] = [{ wch: 26 }, { wch: 12 }, { wch: 22 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, wsMain, 'Import Contractuelles');

  const wsRef = XLSX.utils.json_to_sheet(
    refRows.length > 0
      ? refRows
      : [{ Domaine: 'D2', 'Code Serre': 'S01', 'Nom Serre': 'Serre 1' }]
  );
  wsRef['!cols'] = [{ wch: 12 }, { wch: 16 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, wsRef, 'Serres par Domaine');

  return {
    wb,
    fileName: 'modele-import-contractuelles-domaine-serre.xlsx',
  };
}
