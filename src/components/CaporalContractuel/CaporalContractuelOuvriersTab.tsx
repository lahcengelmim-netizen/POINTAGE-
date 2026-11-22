import React, { useMemo, useState } from 'react';
import {
  UserPlus,
  Search,
  MapPin,
  Trash2,
  Plus,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
} from 'lucide-react';
import {
  Domaine,
  Ouvrier,
  OuvrierDomaineAffectation,
  Serre,
  Tache,
  UserAccount,
} from '../../types';
import { SaveOuvrierResult } from '../../services/storage';
import { formatDomaineToDT } from '../../utils/excelContractuelImportParser';

interface CaporalContractuelOuvriersTabProps {
  allOuvriers: Ouvrier[];
  domaines: Domaine[];
  serres: Serre[];
  taches: Tache[];
  ouvrierDomaineAffectations: OuvrierDomaineAffectation[];
  currentUser: UserAccount;
  onAddOuvrier: (data: {
    nom: string;
    numero?: number;
    telephone?: string;
  }) => SaveOuvrierResult;
  onSaveAffectation: (data: {
    id?: string;
    ouvrier_id: string;
    numero_ouvrier?: number;
    domaine_id: string;
    serre_ids?: string[];
    serre_noms?: string[];
    tache_id?: string | null;
    prix_convenu?: number | null;
    actif?: boolean;
    source?: 'manual' | 'excel_import';
    created_by_id?: string | null;
    created_by_nom?: string | null;
  }) => { success: boolean; affectation?: OuvrierDomaineAffectation; error?: string };
  onDeleteAffectation: (id: string) => { success: boolean; error?: string };
}

export const CaporalContractuelOuvriersTab: React.FC<CaporalContractuelOuvriersTabProps> = ({
  allOuvriers,
  domaines,
  serres,
  taches,
  ouvrierDomaineAffectations,
  currentUser,
  onAddOuvrier,
  onSaveAffectation,
  onDeleteAffectation,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newNom, setNewNom] = useState('');
  const [newNumero, setNewNumero] = useState('');
  const [newTel, setNewTel] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Formulaire d'ajout d'affectation multi-domaine pour un ouvrier
  const [editingWorkerId, setEditingWorkerId] = useState<string | null>(null);
  const [affDomaineId, setAffDomaineId] = useState<string>(domaines[0]?.id || 'dom_d2');
  const [affSerreIds, setAffSerreIds] = useState<string[]>([]);
  const [affTacheId, setAffTacheId] = useState<string>('');
  const [affPrix, setAffPrix] = useState<string>('');

  const domainesMap = useMemo(() => new Map(domaines.map((d) => [d.id, d])), [domaines]);
  const tachesMap = useMemo(() => new Map(taches.map((t) => [t.id, t])), [taches]);

  const affsByWorker = useMemo(() => {
    const map = new Map<string, OuvrierDomaineAffectation[]>();
    ouvrierDomaineAffectations.forEach((a) => {
      const list = map.get(a.ouvrier_id) || [];
      list.push(a);
      map.set(a.ouvrier_id, list);
    });
    return map;
  }, [ouvrierDomaineAffectations]);

  const filteredWorkers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return allOuvriers
      .filter((o) => {
        if (!q) return true;
        return o.nom.toLowerCase().includes(q) || String(o.numero).includes(q);
      })
      .sort((a, b) => a.numero - b.numero);
  }, [allOuvriers, searchTerm]);

  const editorDomaineSerres = useMemo(
    () =>
      serres
        .filter((s) => s.actif !== false && (!s.domaine_id || s.domaine_id === affDomaineId))
        .sort((a, b) => a.ordre - b.ordre),
    [serres, affDomaineId]
  );

  const handleCreateWorker = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const numVal = newNumero.trim() ? parseInt(newNumero.trim(), 10) : undefined;
    const res = onAddOuvrier({
      nom: newNom,
      numero: numVal,
      telephone: newTel.trim() || undefined,
    });
    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || "Erreur lors de l'ajout." });
      return;
    }
    setFeedback({
      type: 'success',
      message: `Ouvrier #${res.ouvrier?.numero} (${res.ouvrier?.nom}) ajouté à la liste générale de l'entreprise.`,
    });
    setNewNom('');
    setNewNumero('');
    setNewTel('');
    setShowAddForm(false);
  };

  const handleOpenAffEditor = (workerId: string) => {
    setEditingWorkerId((prev) => (prev === workerId ? null : workerId));
    setAffDomaineId(domaines[0]?.id || 'dom_d2');
    setAffSerreIds([]);
    setAffTacheId('');
    setAffPrix('');
  };

  const handleSaveWorkerAffectation = (worker: Ouvrier) => {
    setFeedback(null);
    const chosenSerres = editorDomaineSerres.filter((s) => affSerreIds.includes(s.id));
    let numericPrix: number | null = null;
    if (affPrix.trim() !== '') {
      const p = Number(affPrix.replace(',', '.'));
      if (!Number.isFinite(p) || p < 0) {
        setFeedback({ type: 'error', message: 'Prix invalide.' });
        return;
      }
      numericPrix = Math.round(p * 100) / 100;
    }

    const res = onSaveAffectation({
      ouvrier_id: worker.id,
      numero_ouvrier: worker.numero,
      domaine_id: affDomaineId,
      serre_ids: chosenSerres.map((s) => s.id),
      serre_noms: chosenSerres.map((s) => s.code),
      tache_id: affTacheId || null,
      prix_convenu: numericPrix,
      actif: true,
      source: 'manual',
      created_by_id: currentUser.id,
      created_by_nom: currentUser.nom,
    });

    if (!res.success) {
      setFeedback({ type: 'error', message: res.error || 'Impossible d’enregistrer l’affectation.' });
      return;
    }
    setFeedback({
      type: 'success',
      message: `Affectation enregistrée pour #${worker.numero} ${worker.nom} sans dupliquer son OuvrierID.`,
    });
    setAffSerreIds([]);
    setAffPrix('');
  };

  return (
    <div className="space-y-3">
      {/* Info cloisonnement et liste partagée */}
      <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 text-[11px] text-emerald-950 flex items-start gap-2">
        <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
        <div>
          <p className="font-black">Liste générale partagée & multi-domaines sans doublon</p>
          <p className="text-emerald-800 mt-0.5">
            Chaque ouvrier possède un unique <strong>OuvrierID</strong> dans la société. Affectez-le à plusieurs
            domaines (D002, D003, D005...) sans jamais recréer de doublon ni altérer son historique de pointage.
          </p>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-xl text-xs font-bold border flex items-center gap-1.5 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Barre d'actions : recherche + nouvel ouvrier */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Rechercher un ouvrier (nom ou N°)..."
            className="w-full bg-white border border-slate-300 rounded-xl py-2.5 pl-8 pr-3 text-xs font-bold text-slate-800 outline-none focus:border-emerald-600"
          />
          <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm(!showAddForm)}
          className="bg-emerald-700 hover:bg-emerald-800 text-white font-black px-3 py-2 rounded-xl text-xs flex items-center gap-1.5 shadow-xs transition active:scale-95 cursor-pointer shrink-0"
        >
          <UserPlus className="w-4 h-4" />
          <span>Nouvel ouvrier</span>
        </button>
      </div>

      {/* Formulaire Nouvel Ouvrier */}
      {showAddForm && (
        <form
          onSubmit={handleCreateWorker}
          className="bg-white border-2 border-emerald-300 rounded-2xl p-3.5 shadow-sm space-y-2.5"
        >
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-black text-slate-900">Ajouter à la liste générale</h4>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Fermer
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="sm:col-span-2">
              <label className="text-[10px] font-bold text-slate-700 block mb-1">Nom Prénom *</label>
              <input
                type="text"
                value={newNom}
                onChange={(e) => setNewNom(e.target.value)}
                placeholder="Ex: AHMED BENALI"
                required
                className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2 text-xs font-bold outline-none focus:border-emerald-600"
              />
            </div>
            <div>
              <label className="text-[10px] font-bold text-slate-700 block mb-1">N° (auto si vide)</label>
              <input
                type="number"
                min="1"
                value={newNumero}
                onChange={(e) => setNewNumero(e.target.value)}
                placeholder="Auto"
                className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2 text-xs font-bold outline-none focus:border-emerald-600"
              />
            </div>
          </div>
          <div>
            <label className="text-[10px] font-bold text-slate-700 block mb-1">Téléphone (optionnel)</label>
            <input
              type="tel"
              value={newTel}
              onChange={(e) => setNewTel(e.target.value)}
              placeholder="Ex: 06 12 34 56 78"
              className="w-full bg-slate-50 border border-slate-300 rounded-xl p-2 text-xs font-medium outline-none focus:border-emerald-600"
            />
          </div>
          <button
            type="submit"
            className="w-full bg-emerald-700 hover:bg-emerald-800 text-white font-black py-2.5 rounded-xl text-xs transition cursor-pointer"
          >
            Enregistrer l'ouvrier dans la société
          </button>
        </form>
      )}

      {/* Liste des ouvriers & affectations multi-domaines */}
      <div className="space-y-2">
        {filteredWorkers.map((w) => {
          const workerAffs = affsByWorker.get(w.id) || [];
          const isEditing = editingWorkerId === w.id;

          return (
            <div
              key={w.id}
              className={`bg-white rounded-2xl border p-3 shadow-2xs space-y-2 ${
                w.actif ? 'border-slate-200' : 'border-slate-200 opacity-60'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="bg-slate-900 text-white text-[10px] font-black px-1.5 py-0.5 rounded-md">
                      #{w.numero}
                    </span>
                    <span className="text-xs font-black text-slate-900">{w.nom}</span>
                    {!w.actif && (
                      <span className="text-[9px] font-bold bg-red-100 text-red-700 px-1.5 py-0.5 rounded">
                        Inactif
                      </span>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 font-mono mt-0.5">ID: {w.id}</p>
                </div>

                {w.actif && (
                  <button
                    type="button"
                    onClick={() => handleOpenAffEditor(w.id)}
                    className="px-2.5 py-1 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-black text-[10px] flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{isEditing ? 'Fermer' : 'Affecter DT'}</span>
                  </button>
                )}
              </div>

              {/* Badges des domaines affectés */}
              {workerAffs.length > 0 && (
                <div className="space-y-1">
                  {workerAffs.map((aff) => {
                    const dom = domainesMap.get(aff.domaine_id);
                    const tch = aff.tache_id ? tachesMap.get(aff.tache_id) : undefined;
                    return (
                      <div
                        key={aff.id}
                        className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                      >
                        <div className="min-w-0">
                          <span className="font-black text-emerald-900">
                            {formatDomaineToDT(dom) || aff.domaine_id}
                          </span>
                          {aff.serre_noms && aff.serre_noms.length > 0 && (
                            <span className="text-slate-600"> • Serres: {aff.serre_noms.join('+')}</span>
                          )}
                          {tch && (
                            <span className="text-slate-700">
                              {' '}
                              • {tch.code ? `${tch.code} - ` : ''}
                              {tch.nom}
                            </span>
                          )}
                          {aff.prix_convenu !== null && aff.prix_convenu !== undefined && (
                            <span className="font-black text-emerald-700"> • {aff.prix_convenu} DH</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteAffectation(aff.id);
                            setFeedback({
                              type: 'success',
                              message:
                                'Affectation supprimée. Les pointages historiques existants restent intacts.',
                            });
                          }}
                          title="Retirer cette affectation (historique préservé)"
                          className="text-slate-400 hover:text-red-600 p-1 rounded-lg cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Éditeur d'affectation multi-domaine */}
              {isEditing && (
                <div className="bg-slate-50 border border-emerald-200 rounded-xl p-2.5 space-y-2 mt-2">
                  <p className="text-[11px] font-black text-emerald-950 flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Nouvelle affectation domaine pour {w.nom}</span>
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={affDomaineId}
                      onChange={(e) => {
                        setAffDomaineId(e.target.value);
                        setAffSerreIds([]);
                      }}
                      className="bg-white border border-slate-300 rounded-lg p-1.5 text-xs font-bold"
                    >
                      {domaines.map((d) => (
                        <option key={d.id} value={d.id}>
                          {formatDomaineToDT(d)} ({d.nom})
                        </option>
                      ))}
                    </select>
                    <select
                      value={affTacheId}
                      onChange={(e) => setAffTacheId(e.target.value)}
                      className="bg-white border border-slate-300 rounded-lg p-1.5 text-xs font-bold"
                    >
                      <option value="">-- Tâche par défaut --</option>
                      {taches.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.code ? `${t.code} - ${t.nom}` : t.nom}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={affPrix}
                      onChange={(e) => setAffPrix(e.target.value)}
                      placeholder="Prix DH"
                      className="bg-white border border-slate-300 rounded-lg p-1.5 text-xs font-bold"
                    />
                  </div>
                  {editorDomaineSerres.length > 0 && (
                    <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                      {editorDomaineSerres.map((s) => {
                        const checked = affSerreIds.includes(s.id);
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() =>
                              setAffSerreIds((prev) =>
                                prev.includes(s.id)
                                  ? prev.filter((id) => id !== s.id)
                                  : [...prev, s.id]
                              )
                            }
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                              checked
                                ? 'bg-emerald-700 text-white border-emerald-800'
                                : 'bg-white text-slate-700 border-slate-200'
                            }`}
                          >
                            {s.code}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => handleSaveWorkerAffectation(w)}
                    className="w-full bg-emerald-700 hover:bg-emerald-800 text-white font-black py-2 rounded-lg text-xs cursor-pointer"
                  >
                    Enregistrer l'affectation
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
