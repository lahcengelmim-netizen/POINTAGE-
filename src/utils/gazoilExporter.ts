import * as XLSX from 'xlsx';
import { GazoilMouvement } from '../types';
import { getTodayIsoDate } from './dateUtils';

export type GazoilHistoryFilter = 'tous' | 'entree' | 'sortie';

export interface GazoilExportStatus {
  stockInitial: number;
  totalEntrees: number;
  totalSorties: number;
  stockActuel: number;
  seuilAlerte: number;
  isStockBas: boolean;
  isStockNegatif?: boolean;
  initialSet: boolean;
}

export interface GazoilExportParams {
  companyName: string;
  gazoilStatus: GazoilExportStatus;
  allMouvements: GazoilMouvement[];
  historyFilter: GazoilHistoryFilter;
  todayIso?: string;
}

function round2(n: number): number {
  const val = Math.round((Number(n) || 0) * 100) / 100;
  return Object.is(val, -0) ? 0 : val;
}

export function formatDateJJMM(isoDate: string): string {
  if (!isoDate) return '';
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return isoDate;
}

export function filterAndSortGazoilMouvements(
  mouvements: GazoilMouvement[],
  historyFilter: GazoilHistoryFilter
): GazoilMouvement[] {
  const sorted = [...mouvements].sort((a, b) => {
    const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
    if (dateCmp !== 0) return dateCmp;
    return (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0);
  });
  if (historyFilter === 'tous') return sorted;
  return sorted.filter((m) => m.type === historyFilter);
}

export function buildGazoilWorkbook(params: GazoilExportParams): {
  workbook: XLSX.WorkBook;
  fileName: string;
  exportedRowsCount: number;
} {
  const todayIso = params.todayIso || getTodayIsoDate();
  const { gazoilStatus, allMouvements, historyFilter, companyName } = params;
  const filteredMouvements = filterAndSortGazoilMouvements(allMouvements, historyFilter);

  const filterLabel =
    historyFilter === 'entree'
      ? 'Entrées uniquement'
      : historyFilter === 'sortie'
      ? 'Sorties uniquement'
      : 'Tous les mouvements';

  const sumEntreesFiltre = round2(
    filteredMouvements
      .filter((m) => m.type === 'entree')
      .reduce((acc, m) => acc + (Number(m.quantite) || 0), 0)
  );
  const sumSortiesFiltre = round2(
    filteredMouvements
      .filter((m) => m.type === 'sortie')
      .reduce((acc, m) => acc + (Number(m.quantite) || 0), 0)
  );

  const isNegatif = Boolean(gazoilStatus.isStockNegatif || gazoilStatus.stockActuel < 0);
  const etatStock = isNegatif
    ? 'ANOMALIE : Stock Négatif'
    : gazoilStatus.isStockBas
    ? 'Stock Bas (Alerte)'
    : 'Normal';

  const workbook = XLSX.utils.book_new();

  // Feuille 1 : Synthèse globale + récapitulatif du filtre actif
  const syntheseRows = [
    { Indicateur: 'Entreprise', Valeur: companyName || 'Lahcen Pointeur' },
    { Indicateur: 'Date export', Valeur: formatDateJJMM(todayIso) },
    { Indicateur: 'Stock Initial configuré', Valeur: gazoilStatus.initialSet ? 'Oui' : 'Non' },
    { Indicateur: 'Stock Initial (L)', Valeur: round2(gazoilStatus.stockInitial) },
    { Indicateur: 'Total Entrées Global (L)', Valeur: round2(gazoilStatus.totalEntrees) },
    { Indicateur: 'Total Sorties Global (L)', Valeur: round2(gazoilStatus.totalSorties) },
    { Indicateur: 'Stock Disponible Actuel (L)', Valeur: round2(gazoilStatus.stockActuel) },
    { Indicateur: 'Seuil Alerte (L)', Valeur: round2(gazoilStatus.seuilAlerte) },
    { Indicateur: 'État Stock', Valeur: etatStock },
    { Indicateur: 'Filtre historique appliqué', Valeur: filterLabel },
    { Indicateur: 'Nb mouvements dans l’export', Valeur: filteredMouvements.length },
    { Indicateur: 'Sous-total Entrées (filtre) (L)', Valeur: sumEntreesFiltre },
    { Indicateur: 'Sous-total Sorties (filtre) (L)', Valeur: sumSortiesFiltre },
  ];
  const wsSynthese = XLSX.utils.json_to_sheet(syntheseRows);
  wsSynthese['!cols'] = [{ wch: 32 }, { wch: 32 }];
  XLSX.utils.book_append_sheet(workbook, wsSynthese, 'Synthèse Gazoil');

  // Feuille 2 : Historique des mouvements filtrés
  const historiqueRows: Array<Record<string, string | number>> =
    filteredMouvements.length > 0
      ? filteredMouvements.map((m) => {
          const qty = round2(Number(m.quantite) || 0);
          return {
            Date: formatDateJJMM(m.date),
            'Date ISO': m.date,
            Type: m.type === 'entree' ? 'Entrée / Livraison' : 'Sortie / Consommation',
            'Entrée (L)': m.type === 'entree' ? qty : 0,
            'Sortie (L)': m.type === 'sortie' ? qty : 0,
            'Impact Stock (L)': m.type === 'entree' ? qty : round2(-qty),
            'Engin / Matériel': m.engin_ou_tache || '',
            'Remarque / N° Bon': m.remarque || '',
          };
        })
      : [
          {
            Date: '-',
            'Date ISO': '-',
            Type: `Aucun mouvement (${filterLabel})`,
            'Entrée (L)': 0,
            'Sortie (L)': 0,
            'Impact Stock (L)': 0,
            'Engin / Matériel': '',
            'Remarque / N° Bon': '',
          },
        ];

  historiqueRows.push({
    Date: 'TOTAL',
    'Date ISO': `${filteredMouvements.length} mouvement(s)`,
    Type: filterLabel,
    'Entrée (L)': sumEntreesFiltre,
    'Sortie (L)': sumSortiesFiltre,
    'Impact Stock (L)': round2(sumEntreesFiltre - sumSortiesFiltre),
    'Engin / Matériel': '',
    'Remarque / N° Bon': '',
  });

  const wsHistorique = XLSX.utils.json_to_sheet(historiqueRows);
  wsHistorique['!cols'] = [
    { wch: 14 },
    { wch: 18 },
    { wch: 24 },
    { wch: 13 },
    { wch: 13 },
    { wch: 16 },
    { wch: 24 },
    { wch: 30 },
  ];
  XLSX.utils.book_append_sheet(workbook, wsHistorique, 'Historique Mouvements');

  // Feuille 3 : Récapitulatif sorties par engin / matériel (toujours générée de manière cohérente)
  const sortiesPourEngin =
    historyFilter === 'entree'
      ? []
      : filteredMouvements.filter((m) => m.type === 'sortie');
  const enginMap = new Map<string, { litres: number; passages: number }>();
  for (const m of sortiesPourEngin) {
    const key = (m.engin_ou_tache || 'Non précisé').trim() || 'Non précisé';
    const cur = enginMap.get(key) || { litres: 0, passages: 0 };
    cur.litres += Number(m.quantite) || 0;
    cur.passages += 1;
    enginMap.set(key, cur);
  }

  const enginRows =
    enginMap.size > 0
      ? Array.from(enginMap.entries())
          .sort((a, b) => b[1].litres - a[1].litres)
          .map(([engin, stats]) => ({
            'Engin / Matériel': engin,
            'Total Consommé (L)': round2(stats.litres),
            'Nb Sorties': stats.passages,
          }))
      : [
          {
            'Engin / Matériel':
              historyFilter === 'entree'
                ? "Filtre 'Entrées uniquement' actif (aucune sortie exportée)"
                : 'Aucune sortie enregistrée',
            'Total Consommé (L)': 0,
            'Nb Sorties': 0,
          },
        ];

  const wsEngins = XLSX.utils.json_to_sheet(enginRows);
  wsEngins['!cols'] = [{ wch: 46 }, { wch: 20 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(workbook, wsEngins, 'Par Engin');

  const suffix = historyFilter === 'tous' ? '' : `-${historyFilter}`;
  const fileName = `suivi-gazoil-${todayIso}${suffix}.xlsx`;

  return {
    workbook,
    fileName,
    exportedRowsCount: filteredMouvements.length,
  };
}

export function exportGazoilToExcel(params: GazoilExportParams): {
  success: boolean;
  fileName?: string;
  exportedRowsCount?: number;
  error?: string;
} {
  try {
    const { workbook, fileName, exportedRowsCount } = buildGazoilWorkbook(params);
    const wbout = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });

    const blob = new Blob([wbout], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignorer
      }
    }, 1500);

    return { success: true, fileName, exportedRowsCount };
  } catch (err: unknown) {
    return {
      success: false,
      error:
        err instanceof Error
          ? `Échec de l'export Excel : ${err.message}`
          : "Échec de l'export Excel Gazoil.",
    };
  }
}
