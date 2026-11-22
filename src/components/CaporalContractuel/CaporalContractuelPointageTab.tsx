import React, { useMemo, useState } from 'react';
import {
  CheckSquare,
  Square,
  Search,
  Users,
  CheckCircle2,
  AlertCircle,
  MapPin,
  Tag,
  Banknote,
  Layers,
} from 'lucide-react';
import {
  AffectationTache,
  Domaine,
  Ouvrier,
  OuvrierDomaineAffectation,
  Pointage,
  Serre,
  Tache,
  UserAccount,
} from '../../types';
import { BatchSimultaneousPointageResult, BatchSimultaneousPointageWorkerInput } from '../../services/storage';
import { formatDomaineToDT } from '../../utils/excelContractuelImportParser';

interface CaporalContractuelPointageTabProps {
  selectedDate: string;
  onSelectDate: (date: string) => void;
  activeOuvriers: Ouvrier[];
  domaines: Domaine[];
  defaultDomaineId: string;
  serres: Serre[];
  taches: Tache[];
  pointages: Pointage[];
  affectations: AffectationTache[];
  ouvrierDomaineAffectations: OuvrierDomaineAffectation[];
  currentUser: UserAccount;
  onBatchSimultaneousPointage: (params: {
    date: string;
    domaineId: string;
    serreIds?: string[];
    serreNoms?: string[];
    tacheId?: string | null;
    prix?: number | null;
    workers: BatchSimultaneousPointageWorkerInput[];
    author?: { id?: string | null; nom?: string | null; role?: string | null };
  }) => BatchSimultaneousPointageResult;
}

export const CaporalContractuelPointageTab: React.FC<CaporalContractuelPointageTabProps> = ({
  selectedDate,
  onSelectDate,
  activeOuvriers,
  domaines,
  defaultDomaineId,
  serres,
  taches,
  pointages,
  affectations,
  ouvrierDomaineAffectations,
  currentUser,
  onBatchSimultaneousPointage,
}) => {
  const [selectedDomaineId, setSelectedDomaineId] = useState<string>(
    defaultDomaineId || domaines[0]?.id || 'dom_d2'
  );
  const [selectedSerreIds, setSelectedSerreIds] = useState<string[]>([]);
  const [selectedTacheId, setSelectedTacheId] = useState<string>('');
  const [prixInput, setPrixInput] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [filterMode, setFilterMode] = useState<'ALL' | 'ASSIGNED_DT'>('ALL');
  const [selectedWorkerIds, setSelectedWorkerIds] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    details?: string[];
  } | null>(null);

  const selectedDomaine = useMemo(
    () => domaines.find((d) => d.id === selectedDomaineId) || domaines[0],
    [domaines, selectedDomaineId]
  );

  const domaineSerres = useMemo(
    () =>
      serres
        .filter((s) => s.actif !== false && (!s.domaine_id || s.domaine_id === selectedDomaineId))
        .sort((a, b) => a.ordre - b.ordre),
    [serres, selectedDomaineId]
  );

  // Map workerId -> standing domaine assignments
  const workerAssignmentsMap = useMemo(() => {
    const map = new Map<string, OuvrierDomaineAffectation[]>();
    ouvrierDomaineAffectations
      .filter((a) => a.actif !== false)
      .forEach((a) => {
        const list = map.get(a.ouvrier_id) || [];
        list.push(a);
        map.set(a.ouvrier_id, list);
      });
    return map;
  }, [ouvrierDomaineAffectations]);

  // Pointages existants pour la date et le domaine sélectionnés
  const pointedInSelectedDtSet = useMemo(() => {
    const set = new Set<string>();
    pointages.forEach((p) => {
      if (p.present !== false && (p.domaine_id || defaultDomaineId) === selectedDomaineId) {
        set.add(p.ouvrier_id);
      }
    });
    return set;
  }, [pointages, selectedDomaineId, defaultDomaineId]);

  const domainesMap = useMemo(() => new Map(domaines.map((d) => [d.id, d])), [domaines]);
  const tachesMap = useMemo(() => new Map(taches.map((t) => [t.id, t])), [taches]);

  const filteredWorkers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return activeOuvriers
      .filter((w) => {
        if (filterMode === 'ASSIGNED_DT') {
          const affs = workerAssignmentsMap.get(w.id) || [];
          if (!affs.some((a) => a.domaine_id === selectedDomaineId)) return false;
        }
        if (!q) return true;
        return w.nom.toLowerCase().includes(q) || String(w.numero).includes(q);
      })
      .sort((a, b) => a.numero - b.numero);
  }, [activeOuvriers, filterMode, selectedDomaineId, workerAssignmentsMap, searchTerm]);

  const handleToggleWorker = (workerId: string) => {
    setSelectedWorkerIds((prev) => {
      const next = new Set(prev);
      if (next.has(workerId)) next.delete(workerId);
      else next.add(workerId);
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    setSelectedWorkerIds((prev) => {
      const next = new Set(prev);
      filteredWorkers.forEach((w) => next.add(w.id));
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedWorkerIds(new Set());
  };

  const handleToggleSerre = (serreId: string) => {
    setSelectedSerreIds((prev) =>
      prev.includes(serreId) ? prev.filter((id) => id !== serreId) : [...prev, serreId]
    );
  };

  const handleSelectAllSerres = () => {
    if (selectedSerreIds.length === domaineSerres.length) {
      setSelectedSerreIds([]);
    } else {
      setSelectedSerreIds(domaineSerres.map((s) => s.id));
    }
  };

  const handleChangeDomaine = (newDomId: string) => {
    setSelectedDomaineId(newDomId);
    setSelectedSerreIds([]);
  };

  const handleSubmitSimultaneous = () => {
    if (submitting) return;
    setFeedback(null);

    if (selectedWorkerIds.size === 0) {
      setFeedback({ type: 'error', message: 'Sélectionnez au moins un ouvrier à pointer.' });
      return;
    }

    let numericPrix: number | null = null;
    if (prixInput.trim() !== '') {
      const parsed = Number(prixInput.replace(',', '.'));
      if (!Number.isFinite(parsed) || parsed < 0) {
        setFeedback({ type: 'error', message: 'Le prix saisi doit être un nombre positif.' });
        return;
      }
      numericPrix = Math.round(parsed * 100) / 100;
    }

    setSubmitting(true);
    try {
      const chosenSerres = domaineSerres.filter((s) => selectedSerreIds.includes(s.id));
      const workersPayload: BatchSimultaneousPointageWorkerInput[] = Array.from(
        selectedWorkerIds
      ).map((wId) => {
        if (numericPrix !== null) {
          return { ouvrierId: wId, prixOverride: numericPrix };
        }
        const standing = (workerAssignmentsMap.get(wId) || []).find(
          (a) =>
            a.domaine_id === selectedDomaineId &&
            (!selectedTacheId || !a.tache_id || a.tache_id === selectedTacheId)
        );
        return {
          ouvrierId: wId,
          prixOverride:
            standing?.prix_convenu !== undefined && standing?.prix_convenu !== null
              ? Number(standing.prix_convenu)
              : null,
        };
      });

      const res = onBatchSimultaneousPointage({
        date: selectedDate,
        domaineId: selectedDomaineId,
        serreIds: chosenSerres.map((s) => s.id),
        serreNoms: chosenSerres.map((s) => s.code),
        tacheId: selectedTacheId || null,
        prix: numericPrix,
        workers: workersPayload,
        author: {
          id: currentUser.id,
          nom: currentUser.nom,
          role: 'caporal_contractuel',
        },
      });

      if (!res.success) {
        setFeedback({
          type: 'error',
          message:
            res.error ||
            res.skippedDetails[0]?.reason ||
            'Aucun nouveau pointage enregistré (doublons ou erreurs).',
          details: res.skippedDetails.map((d) => `${d.nom} : ${d.reason}`),
        });
        return;
      }

      setFeedback({
        type: 'success',
        message: `${res.createdCount} pointage(s) et ${res.affectationsAddedCount} affectation(s) enregistrés sur ${formatDomaineToDT(selectedDomaine)}${
          res.skippedCount > 0 ? ` (${res.skippedCount} ignoré(s))` : ''
        }.`,
        details: res.skippedDetails.map((d) => `${d.nom} : ${d.reason}`),
      });
      setSelectedWorkerIds(new Set());
    } finally {
      setSubmitting(false);
    }
  };

  // Synthèse du jour groupée par Domaine
  const dayPointagesByDomaine = useMemo(() => {
    const workersMap = new Map(activeOuvriers.map((o) => [o.id, o]));
    const groups = new Map<
      string,
      Array<{ ptg: Pointage; worker?: Ouvrier; affs: AffectationTache[] }>
    >();

    pointages
      .filter((p) => p.present !== false)
      .forEach((ptg) => {
        const domId = ptg.domaine_id || defaultDomaineId;
        const workerAffs = affectations.filter(
          (a) => a.ouvrier_id === ptg.ouvrier_id && (a.domaine_id || defaultDomaineId) === domId
        );
        const list = groups.get(domId) || [];
        list.push({ ptg, worker: workersMap.get(ptg.ouvrier_id), affs: workerAffs });
        groups.set(domId, list);
      });

    return Array.from(groups.entries());
  }, [pointages, affectations, activeOuvriers, defaultDomaineId]);

  return (
    <div className="space-y-3">
      {/* Configuration Date, DT, Serres, Tâche & Prix */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-black text-slate-900 uppercase tracking-wide flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-emerald-700" />
            <span>Paramètres du Pointage Simultané</span>
          </h3>
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => e.target.value && onSelectDate(e.target.value)}
            className="text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-1.5 outline-none focus:border-emerald-600"
          />
        </div>

        {/* Sélection DT */}
        <div>
          <label className="text-[11px] font-bold text-slate-700 block mb-1 flex items-center gap-1">
            <MapPin className="w-3.5 h-3.5 text-emerald-700" />
            <span>Domaine de travail (DT) :</span>
          </label>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
            {domaines.map((dom) => {
              const active = dom.id === selectedDomaineId;
              return (
                <button
                  key={dom.id}
                  type="button"
                  onClick={() => handleChangeDomaine(dom.id)}
                  className={`py-2 px-2 rounded-xl text-xs font-black border transition cursor-pointer ${
                    active
                      ? 'bg-emerald-700 text-white border-emerald-800 shadow-xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {formatDomaineToDT(dom)}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sélection Serres du DT */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[11px] font-bold text-slate-700">
              Serres ({formatDomaineToDT(selectedDomaine)}) :
            </label>
            {domaineSerres.length > 0 && (
              <button
                type="button"
                onClick={handleSelectAllSerres}
                className="text-[10px] font-black text-emerald-700 hover:underline cursor-pointer"
              >
                {selectedSerreIds.length === domaineSerres.length
                  ? 'Tout décocher'
                  : `Toutes les serres (${domaineSerres.length})`}
              </button>
            )}
          </div>
          {domaineSerres.length === 0 ? (
            <p className="text-[11px] text-slate-400 italic">Aucune serre active sur ce domaine.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-1 bg-slate-50 rounded-xl border border-slate-200">
              {domaineSerres.map((s) => {
                const isChecked = selectedSerreIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleToggleSerre(s.id)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                      isChecked
                        ? 'bg-emerald-600 text-white border-emerald-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-400'
                    }`}
                  >
                    {s.code}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Tâche & Prix */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="text-[11px] font-bold text-slate-700 block mb-1 flex items-center gap-1">
              <Tag className="w-3.5 h-3.5 text-emerald-700" />
              <span>Tâche :</span>
            </label>
            <select
              value={selectedTacheId}
              onChange={(e) => setSelectedTacheId(e.target.value)}
              className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2 text-xs font-bold text-slate-800 outline-none focus:border-emerald-600"
            >
              <option value="">-- Sans tâche / Travail normal --</option>
              {taches.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code ? `${t.code} - ${t.nom}` : t.nom}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-700 block mb-1 flex items-center gap-1">
              <Banknote className="w-3.5 h-3.5 text-emerald-700" />
              <span>Prix / Tarif DH (optionnel) :</span>
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={prixInput}
              onChange={(e) => setPrixInput(e.target.value)}
              placeholder="Ex: 183.20 (sinon tarif affecté)"
              className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2 text-xs font-bold text-slate-800 outline-none focus:border-emerald-600"
            />
          </div>
        </div>
      </div>

      {/* Sélection multi-ouvriers */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Users className="w-4 h-4 text-emerald-700" />
            <h3 className="text-xs font-black text-slate-900">
              Sélection des Ouvriers ({selectedWorkerIds.size} sélectionné{selectedWorkerIds.size > 1 ? 's' : ''})
            </h3>
          </div>
          <div className="flex items-center gap-1.5 text-[10px]">
            <button
              type="button"
              onClick={handleSelectAllFiltered}
              className="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 font-black hover:bg-emerald-100 cursor-pointer"
            >
              Tout cocher
            </button>
            {selectedWorkerIds.size > 0 && (
              <button
                type="button"
                onClick={handleClearSelection}
                className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 font-bold hover:bg-slate-200 cursor-pointer"
              >
                Effacer
              </button>
            )}
          </div>
        </div>

        {/* Filtre recherche + toggle Affectés au DT / Tous */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Rechercher par nom ou N°..."
              className="w-full bg-slate-50 border border-slate-300 rounded-xl py-2 pl-8 pr-3 text-xs font-bold text-slate-800 outline-none focus:border-emerald-600"
            />
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
          </div>
          <div className="flex bg-slate-100 p-0.5 rounded-xl text-[10px] font-bold shrink-0">
            <button
              type="button"
              onClick={() => setFilterMode('ALL')}
              className={`px-2.5 py-1.5 rounded-lg transition cursor-pointer ${
                filterMode === 'ALL' ? 'bg-white text-emerald-900 shadow-2xs font-black' : 'text-slate-600'
              }`}
            >
              Tous ({activeOuvriers.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('ASSIGNED_DT')}
              className={`px-2.5 py-1.5 rounded-lg transition cursor-pointer ${
                filterMode === 'ASSIGNED_DT'
                  ? 'bg-white text-emerald-900 shadow-2xs font-black'
                  : 'text-slate-600'
              }`}
            >
              Affectés {formatDomaineToDT(selectedDomaine)}
            </button>
          </div>
        </div>

        {/* Liste des ouvriers */}
        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
          {filteredWorkers.length === 0 ? (
            <p className="p-4 text-center text-xs text-slate-500 font-medium">
              Aucun ouvrier trouvé pour ce filtre.
            </p>
          ) : (
            filteredWorkers.map((w) => {
              const checked = selectedWorkerIds.has(w.id);
              const alreadyPointedDt = pointedInSelectedDtSet.has(w.id);
              const standingAffs = workerAssignmentsMap.get(w.id) || [];
              const standingCurrentDt = standingAffs.find((a) => a.domaine_id === selectedDomaineId);

              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => handleToggleWorker(w.id)}
                  className={`w-full text-left px-3 py-2.5 flex items-center justify-between gap-2 transition cursor-pointer ${
                    checked ? 'bg-emerald-50/90' : 'bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {checked ? (
                      <CheckSquare className="w-4 h-4 text-emerald-700 shrink-0" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-black bg-slate-900 text-white px-1.5 py-0.5 rounded-md">
                          #{w.numero}
                        </span>
                        <span className="text-xs font-black text-slate-900 truncate">{w.nom}</span>
                        {alreadyPointedDt && (
                          <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded-md">
                            Déjà pointé {formatDomaineToDT(selectedDomaine)}
                          </span>
                        )}
                      </div>
                      {standingAffs.length > 0 && (
                        <div className="flex items-center gap-1 flex-wrap mt-1">
                          {standingAffs.map((aff) => {
                            const d = domainesMap.get(aff.domaine_id);
                            return (
                              <span
                                key={aff.id}
                                className="text-[9px] font-bold bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded"
                              >
                                {formatDomaineToDT(d) || aff.domaine_id}
                                {aff.prix_convenu ? ` • ${aff.prix_convenu} DH` : ''}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                  {standingCurrentDt?.prix_convenu && !prixInput && (
                    <span className="text-[10px] font-black text-emerald-800 shrink-0">
                      {standingCurrentDt.prix_convenu} DH
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        {feedback && (
          <div
            className={`p-3 rounded-xl text-xs font-bold border space-y-1 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <div className="flex items-center gap-1.5">
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
            {feedback.details && feedback.details.length > 0 && (
              <ul className="pl-5 text-[10px] list-disc opacity-90">
                {feedback.details.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={handleSubmitSimultaneous}
          disabled={submitting || selectedWorkerIds.size === 0}
          className="w-full bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white font-black py-3 rounded-xl text-xs shadow-md transition active:scale-98 cursor-pointer"
        >
          {submitting
            ? 'Enregistrement en cours...'
            : `Valider le pointage simultané (${selectedWorkerIds.size} ouvrier${
                selectedWorkerIds.size > 1 ? 's' : ''
              })`}
        </button>
      </div>

      {/* Pointages du jour groupés par Domaine */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs space-y-2.5">
        <h3 className="text-xs font-black text-slate-900">
          Pointages enregistrés le {selectedDate} ({pointages.filter((p) => p.present !== false).length})
        </h3>
        {dayPointagesByDomaine.length === 0 ? (
          <p className="text-xs text-slate-500">Aucun pointage enregistré pour cette date.</p>
        ) : (
          <div className="space-y-2">
            {dayPointagesByDomaine.map(([domId, entries]) => {
              const dom = domainesMap.get(domId);
              return (
                <div key={domId} className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="bg-slate-900 text-white px-3 py-1.5 flex items-center justify-between text-[11px] font-black">
                    <span>Domaine {formatDomaineToDT(dom) || domId}</span>
                    <span>{entries.length} ouvrier(s)</span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {entries.map(({ ptg, worker, affs }) => {
                      const mainAff = affs[0];
                      const tacheObj = tachesMap.get(mainAff?.tache_id || ptg.tache_id || '');
                      const displayPrix = mainAff?.prix ?? ptg.prix ?? ptg.tarif_excep;
                      return (
                        <div
                          key={ptg.id}
                          className="px-3 py-2 flex items-center justify-between text-xs gap-2"
                        >
                          <div className="min-w-0">
                            <p className="font-black text-slate-900 truncate">
                              #{ptg.numero_ouvrier} • {worker?.nom || `Ouvrier #${ptg.numero_ouvrier}`}
                            </p>
                            <p className="text-[10px] text-slate-600 truncate">
                              {tacheObj ? `${tacheObj.code ? `${tacheObj.code} - ` : ''}${tacheObj.nom}` : 'Travail normal'}
                              {(mainAff?.serre_nom || ptg.serre_nom) &&
                                ` • Serres: ${mainAff?.serre_nom || ptg.serre_nom}`}
                            </p>
                          </div>
                          {displayPrix !== undefined && displayPrix !== null && (
                            <span className="text-[11px] font-black text-emerald-800 shrink-0">
                              {displayPrix} DH
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
