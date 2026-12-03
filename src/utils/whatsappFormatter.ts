/**
 * Utilitaire de formatage strict du Récapitulatif WhatsApp
 * Conforme à la spécification :
 *
 * DATE : JJ/MM/AAAA
 *
 * POINTAGE MATIN (N) : 1 - 3 - 5 - 8 - 14 - 20
 *
 * R01 - RECOLTE (2) : 1.3
 *
 * E01 - EFFEUILLAGE (2) : 5.8
 *
 * ABSENCE (2) : 4.7
 *
 * SANS TÂCHE (2) : 14.20
 */

import { Ouvrier, Tache, Pointage, Domaine, AffectationTache, HeureSupplementaire } from '../types/index';
import { calculerPointageFinancierMatin } from './pointageFinancier';

export function formatDateJJMM(dateIso: string): string {
  const parts = dateIso.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateIso;
}

export function generateWhatsAppRecap(params: {
  dateIso: string;
  ouvriersActifs: Ouvrier[];
  taches: Tache[];
  pointages: Pointage[];
  affectations?: AffectationTache[];
  domaines?: Domaine[];
  defaultDomaineId?: string;
  heuresSupp?: HeureSupplementaire[];
}): string {
  const {
    dateIso,
    ouvriersActifs,
    taches,
    pointages,
    affectations = [],
    domaines = [],
    defaultDomaineId = 'dom_d2',
    heuresSupp = [],
  } = params;

  const dateFormatee = formatDateJJMM(dateIso);
  const lignes: string[] = [];

  // 1. Date affichée une seule fois en haut
  lignes.push(`DATE : ${dateFormatee}`);
  lignes.push('');

  // Présents globaux (uniquement les ouvriers marqués présents — serre non requise)
  const presentPointages = pointages.filter((p) => p.present !== false);
  const pointesNumeros = Array.from(
    new Set(presentPointages.map((p) => p.numero_ouvrier))
  ).sort((a, b) => a - b);
  const totalPointes = pointesNumeros.length;

  // Ouvriers pointés ID set (présents uniquement)
  const pointesIds = new Set(presentPointages.map((p) => p.ouvrier_id));

  // Résolveur de domaine robuste : id exact -> nom / code Dx -> domaine par défaut -> bucket inconnu (jamais exclu)
  const sortedConfiguredDomaines = [...domaines].sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  const configuredById = new Map<string, Domaine>();
  const configuredByCode = new Map<string, Domaine>();
  for (const dom of sortedConfiguredDomaines) {
    configuredById.set(dom.id, dom);
    const normNom = (dom.nom || '').trim().toUpperCase();
    if (normNom) configuredByCode.set(normNom, dom);
    const normIdCode = dom.id.replace(/^dom_/i, '').trim().toUpperCase();
    if (normIdCode) configuredByCode.set(normIdCode, dom);
  }

  const resolveDomaine = (rawDomId?: string | null): Domaine => {
    const cleanRaw = (rawDomId || '').trim();
    const candidateId = cleanRaw || defaultDomaineId;

    const exact = configuredById.get(candidateId);
    if (exact) return exact;

    const upperCode = candidateId.replace(/^dom_/i, '').trim().toUpperCase();
    const byCode = configuredByCode.get(upperCode);
    if (byCode) return byCode;

    if (!cleanRaw) {
      const def = configuredById.get(defaultDomaineId) || sortedConfiguredDomaines[0];
      if (def) return def;
    }

    return {
      id: candidateId || 'dom_autre',
      company_id: sortedConfiguredDomaines[0]?.company_id || '',
      nom: upperCode || candidateId || 'AUTRE',
      ordre: 999,
    };
  };

  // Grouper les pointages présents par domaine résolu (conserve 100% des domaines D1–D5 et non reconnus)
  const pointagesByDomaineId = new Map<string, { domaine: Domaine; pointages: Pointage[] }>();
  for (const dom of sortedConfiguredDomaines) {
    pointagesByDomaineId.set(dom.id, { domaine: dom, pointages: [] });
  }
  for (const ptg of presentPointages) {
    const resolvedDom = resolveDomaine(ptg.domaine_id);
    const existingBucket = pointagesByDomaineId.get(resolvedDom.id);
    if (existingBucket) {
      existingBucket.pointages.push(ptg);
    } else {
      pointagesByDomaineId.set(resolvedDom.id, {
        domaine: resolvedDom,
        pointages: [ptg],
      });
    }
  }

  const activeBuckets = Array.from(pointagesByDomaineId.values())
    .filter((bucket) => bucket.pointages.length > 0)
    .sort((a, b) => {
      const ordDiff = (a.domaine.ordre || 999) - (b.domaine.ordre || 999);
      if (ordDiff !== 0) return ordDiff;
      return a.domaine.nom.localeCompare(b.domaine.nom, 'fr');
    });

  // Compter le nombre de pointages/domaines par ouvrier pour router les affectations sans perte en multi-domaine
  const domainesCountByWorker = new Map<string, Set<string>>();
  for (const ptg of presentPointages) {
    const domId = resolveDomaine(ptg.domaine_id).id;
    const set = domainesCountByWorker.get(ptg.ouvrier_id) || new Set<string>();
    set.add(domId);
    domainesCountByWorker.set(ptg.ouvrier_id, set);
  }

  const hasMultipleDomaines = activeBuckets.length > 1;

  if (hasMultipleDomaines) {
    // Plusieurs domaines actifs (D1–D5 ou autres) : regrouper proprement par domaine sans perdre les doublons multi-domaines
    activeBuckets.forEach(({ domaine, pointages: pointagesDomaine }, index) => {
      const domOuvrierIds = new Set(pointagesDomaine.map((p) => p.ouvrier_id));
      const domPointesNums = Array.from(
        new Set(pointagesDomaine.map((p) => p.numero_ouvrier))
      ).sort((a, b) => a - b);

      if (domPointesNums.length === 0) return;

      if (index > 0) {
        lignes.push('');
      }

      const cleanDomNom = domaine.nom.trim().toUpperCase();
      const domHeader = cleanDomNom.startsWith('DOMAINE')
        ? `*${cleanDomNom}*`
        : `*DOMAINE ${cleanDomNom}*`;
      lignes.push(domHeader);

      lignes.push(
        `POINTAGE MATIN (${domPointesNums.length}) : ${domPointesNums.join(' - ')}`
      );
      lignes.push('');

      const taskLinesDom: string[] = [];
      taches.forEach((tache) => {
        const affs = affectations.filter((a) => {
          if (a.tache_id !== tache.id || !domOuvrierIds.has(a.ouvrier_id)) return false;
          const workerDomCount = domainesCountByWorker.get(a.ouvrier_id)?.size || 1;
          if (workerDomCount <= 1 && !a.domaine_id) return true;
          return resolveDomaine(a.domaine_id || defaultDomaineId).id === domaine.id;
        });
        const legacyPtgs = pointagesDomaine.filter((p) => p.tache_id === tache.id);

        const nums = Array.from(
          new Set([...affs.map((a) => a.numero_ouvrier), ...legacyPtgs.map((p) => p.numero_ouvrier)])
        ).sort((a, b) => a - b);

        if (nums.length > 0) {
          const codePart = tache.code?.trim() ? `${tache.code.trim().toUpperCase()} - ` : '';
          const tacheLabel = `${codePart}${tache.nom.trim().toUpperCase()}`;
          taskLinesDom.push(`${tacheLabel} (${nums.length}) : ${nums.join('.')}`);
        }
      });

      if (taskLinesDom.length > 0) {
        lignes.push(taskLinesDom.join('\n\n'));
      }
    });
  } else {
    // UN SEUL DOMAINE ACTIF (y compris domaine autre ou sans serre) : pas de titre de domaine
    lignes.push(`POINTAGE MATIN (${totalPointes}) : ${pointesNumeros.join(' - ')}`);
    lignes.push('');

    const taskLines: string[] = [];
    taches.forEach((tache) => {
      const affs = affectations.filter(
        (a) => a.tache_id === tache.id && pointesIds.has(a.ouvrier_id)
      );
      const legacyPtgs = presentPointages.filter((p) => p.tache_id === tache.id);

      const nums = Array.from(
        new Set([...affs.map((a) => a.numero_ouvrier), ...legacyPtgs.map((p) => p.numero_ouvrier)])
      ).sort((a, b) => a - b);

      if (nums.length > 0) {
        const codePart = tache.code?.trim() ? `${tache.code.trim().toUpperCase()} - ` : '';
        const tacheLabel = `${codePart}${tache.nom.trim().toUpperCase()}`;
        taskLines.push(`${tacheLabel} (${nums.length}) : ${nums.join('.')}`);
      }
    });

    if (taskLines.length > 0) {
      lignes.push(taskLines.join('\n\n'));
    }
  }

  // Absents : ouvriers actifs non pointés aujourd'hui
  const absents = ouvriersActifs.filter((o) => !pointesIds.has(o.id));
  const absentsNumeros = absents.map((o) => o.numero).sort((a, b) => a - b);
  const totalAbsents = absentsNumeros.length;

  if (totalAbsents > 0) {
    lignes.push('');
    lignes.push(`ABSENCE (${totalAbsents}) : ${absentsNumeros.join('.')}`);
  }

  // Présents sans tâche : suivi par paire (ouvrier_id, domaine_id) pour préserver le multi-domaine
  const assignedKeys = new Set<string>();
  affectations.forEach((a) => {
    const workerDoms = domainesCountByWorker.get(a.ouvrier_id);
    if (!a.domaine_id && workerDoms && workerDoms.size === 1) {
      const onlyDom = Array.from(workerDoms)[0];
      assignedKeys.add(`${a.ouvrier_id}::${onlyDom}`);
    } else {
      assignedKeys.add(`${a.ouvrier_id}::${resolveDomaine(a.domaine_id).id}`);
    }
  });
  presentPointages.forEach((p) => {
    if (p.tache_id) {
      assignedKeys.add(`${p.ouvrier_id}::${resolveDomaine(p.domaine_id).id}`);
    }
  });

  const sansTacheNumeros = Array.from(
    new Set(
      presentPointages
        .filter((p) => !assignedKeys.has(`${p.ouvrier_id}::${resolveDomaine(p.domaine_id).id}`))
        .map((p) => p.numero_ouvrier)
    )
  ).sort((a, b) => a - b);

  if (sansTacheNumeros.length > 0) {
    lignes.push('');
    lignes.push(
      `SANS TÂCHE (${sansTacheNumeros.length}) : ${sansTacheNumeros.join('.')}`
    );
  }

  // Heures supplémentaires / Tâches supplémentaires
  const suppWorkerNums = Array.from(
    new Set(heuresSupp.map((h) => h.numero_ouvrier))
  ).sort((a, b) => a - b);

  if (suppWorkerNums.length > 0) {
    const formattedWorkers: string[] = [];

    suppWorkerNums.forEach((num) => {
      const entries = heuresSupp.filter((h) => h.numero_ouvrier === num);
      const entryStrings = entries.map((entry) => {
        const q = entry.quantite !== undefined && entry.quantite !== null
          ? entry.quantite
          : (entry.heures !== undefined && entry.heures !== null ? entry.heures : null);
        const unit = entry.unite?.trim() || (entry.type === 'tache' ? 'ruban' : 'heure');
        if (q !== null && q !== undefined) {
          return `${q} ${unit}`;
        }
        return unit;
      });

      formattedWorkers.push(`${num} (${entryStrings.join(', ')})`);
    });

    lignes.push('');
    lignes.push(`SUPPLEMENTAIRE (${suppWorkerNums.length}) : ${formattedWorkers.join(' - ')}`);
  }

  // 4. RÉCAPITULATIF FINANCIER — POINTAGE MATIN D1–D5
  const finResult = calculerPointageFinancierMatin({
    pointages,
    affectations,
    taches,
    domaines,
    defaultDomaineId,
  });

  if (finResult.texteRecapWhatsApp) {
    lignes.push('');
    lignes.push(finResult.texteRecapWhatsApp);
  }

  return lignes.join('\n');
}
