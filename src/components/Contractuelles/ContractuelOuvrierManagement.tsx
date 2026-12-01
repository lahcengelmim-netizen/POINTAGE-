/**
 * Gestion administrative des ouvriers contractuels
 * - Création, modification, archivage, désactivation et réactivation
 * - Importation Excel & CSV au format <Nom et Prénom> | <Domaine> | <Serre selon domaine> | <Paiement>
 *   (et rétrocompatible Nom + Prénom) avec validation stricte Domaine <-> Serres
 * - Gestion des serres multiples fixes et du statut Roulement Quinzaine
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  Users,
  Plus,
  Search,
  Edit2,
  Trash2,
  CheckCircle,
  XCircle,
  RefreshCw,
  AlertTriangle,
  Upload,
  Download,
  FileSpreadsheet,
  ArrowRight,
  FileCheck,
  Repeat,
  Building2,
} from 'lucide-react';
import {
  ContractuelOuvrier,
  Domaine,
  Serre,
  UserAccount,
} from '../../types';
import {
  getContractuelOuvriers,
  saveContractuelOuvrier,
  deleteContractuelOuvrier,
  importContractuelOuvriers,
} from '../../services/contractuelService';
import { subscribeContractuelsRealtime } from '../../services/supabaseSync';
import { getSerresForDomaine } from '../../services/storage';
import { encodeOuvrierNotesWithMeta, hydrateContractuelOuvrier } from '../../utils/contractuelMeta';
import {
  ParsedContractuelOuvrierRow,
  DetectedContractuelColumns,
  detectContractuelImportColumns,
  parseContractuelOuvrierRows,
  buildOuvrierPayloadFromImportRow,
  buildContractuelsImportTemplateWorkbook,
  resolveDomainFilteredSerres,
  splitNomEtPrenom,
} from '../../utils/contractuelImportParser';
import { isWorkerFixedRoulement } from '../../utils/contractuelRoulementEngine';

interface ContractuelOuvrierManagementProps {
  domaines: Domaine[];
  serres: Serre[];
  currentUser: UserAccount;
  isReadOnly?: boolean;
}

export const ContractuelOuvrierManagement: React.FC<ContractuelOuvrierManagementProps> = ({
  domaines,
  serres,
  currentUser,
  isReadOnly = false,
}) => {
  const effectiveReadOnly = isReadOnly || currentUser.role === 'lecteur';
  const [ouvriers, setOuvriers] = useState<ContractuelOuvrier[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedDomaineFilter, setSelectedDomaineFilter] = useState<string>('ALL');
  const [selectedSerreFilter, setSelectedSerreFilter] = useState<string>('ALL');
  const [showInactive, setShowInactive] = useState<boolean>(false);
  const [onlyRoulementFilter, setOnlyRoulementFilter] = useState<boolean>(false);

  // Modale d'édition / création manuelle
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [editingOuvrier, setEditingOuvrier] = useState<Partial<ContractuelOuvrier> | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  // Modale d'importation Excel / CSV
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [importStep, setImportStep] = useState<'upload' | 'mapping' | 'preview'>('upload');
  const [fileName, setFileName] = useState<string>('');
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [rawData, setRawData] = useState<Record<string, any>[]>([]);

  const [columnsMap, setColumnsMap] = useState<DetectedContractuelColumns>({
    colNomComplet: '',
    colNom: '',
    colPrenom: '',
    colDomaine: '',
    colSerre: '',
    colPaiement: '',
    colMatricule: '',
    colRoulement: '',
  });
  const [defaultImportDomaineId, setDefaultImportDomaineId] = useState<string>(
    domaines[0]?.id || 'dom_d2'
  );
  const [defaultImportRoulement, setDefaultImportRoulement] = useState<boolean>(true);
  const [importQuinzaineRef, setImportQuinzaineRef] = useState<string>('');
  const [dedupMode, setDedupMode] = useState<'update' | 'skip'>('update');

  const [parsedRows, setParsedRows] = useState<ParsedContractuelOuvrierRow[]>([]);
  const [importing, setImporting] = useState<boolean>(false);
  const [importResult, setImportResult] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let mounted = true;
    const companyId = currentUser.company_id || 'cie_lahcen_pointeur';
    loadOuvriers();

    const handleRefresh = () => {
      if (mounted) loadOuvriers(true);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && mounted) loadOuvriers(true);
    };

    window.addEventListener('online', handleRefresh);
    window.addEventListener('focus', handleRefresh);
    document.addEventListener('visibilitychange', handleVisibility);

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribeRealtime = subscribeContractuelsRealtime(companyId, () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (mounted) loadOuvriers(true);
      }, 600);
    });

    const intervalId = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine && mounted) {
        loadOuvriers(true);
      }
    }, 20000);

    return () => {
      mounted = false;
      window.removeEventListener('online', handleRefresh);
      window.removeEventListener('focus', handleRefresh);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubscribeRealtime();
      clearInterval(intervalId);
    };
  }, [currentUser.company_id]);

  async function loadOuvriers(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await getContractuelOuvriers();
      if (res.success) {
        setOuvriers(res.ouvriers.map((o) => hydrateContractuelOuvrier(o)));
      }
    } catch (err) {
      console.error('Erreur chargement ouvriers contractuels:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  const getDomaineLabel = (domId?: string) => {
    if (!domId) return 'D2';
    const d = domaines.find((x) => x.id === domId);
    return d ? d.nom : domId.replace(/^dom_/i, '').toUpperCase();
  };

  const getWorkerSerreDisplay = (o: ContractuelOuvrier): string => {
    const h = hydrateContractuelOuvrier(o);
    if (h.serres_texte) return h.serres_texte;
    if (Array.isArray(h.serres_noms) && h.serres_noms.length > 0) {
      return h.serres_noms.join(', ');
    }
    const ids =
      Array.isArray(h.serres_ids) && h.serres_ids.length > 0
        ? h.serres_ids
        : h.serre_id
        ? [h.serre_id]
        : [];
    if (ids.length === 0) return '—';
    const names = ids.map((id) => {
      const found = serres.find((s) => s.id === id);
      return found ? found.nom : id;
    });
    return names.join(', ');
  };

  const stats = useMemo(() => {
    const total = ouvriers.length;
    const actifs = ouvriers.filter((o) => o.actif).length;
    const inactifs = total - actifs;
    const roulementCount = ouvriers.filter((o) => o.actif && isWorkerFixedRoulement(o)).length;
    return { total, actifs, inactifs, roulementCount };
  }, [ouvriers]);

  const filteredOuvriers = useMemo(() => {
    return ouvriers.filter((o) => {
      if (!showInactive && !o.actif) return false;
      if (selectedDomaineFilter !== 'ALL' && o.domaine_id !== selectedDomaineFilter) return false;
      if (selectedSerreFilter !== 'ALL') {
        const matchMulti = Array.isArray(o.serres_ids) && o.serres_ids.includes(selectedSerreFilter);
        if (!matchMulti && o.serre_id !== selectedSerreFilter) return false;
      }
      if (onlyRoulementFilter && !isWorkerFixedRoulement(o)) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchNom = (o.nom_complet || '').toLowerCase().includes(q);
        const matchMatricule = (o.matricule || '').toLowerCase().includes(q);
        const matchSerre = getWorkerSerreDisplay(o).toLowerCase().includes(q);
        const matchTel = o.telephone?.toLowerCase().includes(q);
        if (!matchNom && !matchMatricule && !matchSerre && !matchTel) return false;
      }
      return true;
    });
  }, [
    ouvriers,
    showInactive,
    selectedDomaineFilter,
    selectedSerreFilter,
    onlyRoulementFilter,
    searchQuery,
    serres,
  ]);

  const handleOpenCreate = () => {
    if (effectiveReadOnly) return;
    const defaultDom = domaines[0]?.id || 'dom_d2';
    setEditingOuvrier({
      nom: '',
      prenom: '',
      nom_complet: '',
      matricule: `C-${String(ouvriers.length + 1).padStart(3, '0')}`,
      domaine_id: defaultDom,
      serre_id: null,
      serres_ids: [],
      serres_noms: [],
      serres_texte: null,
      roulement_fixe: false,
      quinzaine_ref: null,
      quinzaine_montant_forfait: null,
      tache_habituelle: null,
      mode_remuneration: 'JOUR',
      prix_convenu: 120,
      unite: 'JOUR',
      actif: true,
      telephone: '',
      notes: '',
    });
    setIsModalOpen(true);
  };

  const handleOpenEdit = (o: ContractuelOuvrier) => {
    if (effectiveReadOnly) return;
    const h = hydrateContractuelOuvrier(o);
    setEditingOuvrier({ ...h });
    setIsModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (effectiveReadOnly) return;
    if (!editingOuvrier || !editingOuvrier.nom?.trim()) {
      alert('Le nom est obligatoire.');
      return;
    }

    const prix = Number(editingOuvrier.prix_convenu);
    if (isNaN(prix) || prix < 0) {
      alert('Le paiement (DH) doit être supérieur ou égal à 0.');
      return;
    }

    setSaving(true);
    try {
      const prenom = editingOuvrier.prenom?.trim() || '';
      const nom = editingOuvrier.nom.trim().toUpperCase();
      const nomComplet = prenom ? `${nom} ${prenom}` : nom;
      const domId = editingOuvrier.domaine_id || domaines[0]?.id || 'dom_d2';
      const domainSerres = getSerresForDomaine(serres, domId, domaines);

      const selectedIds = Array.isArray(editingOuvrier.serres_ids)
        ? editingOuvrier.serres_ids.filter((id) => domainSerres.some((s) => s.id === id))
        : editingOuvrier.serre_id
        ? [editingOuvrier.serre_id]
        : [];
      const selectedSerres = selectedIds
        .map((id) => domainSerres.find((s) => s.id === id) || serres.find((s) => s.id === id))
        .filter((s): s is Serre => Boolean(s));
      const serresNoms = selectedSerres.map((s) => s.nom);
      const serresTexte = serresNoms.join(', ') || null;
      const isRoulementFixe = Boolean(editingOuvrier.roulement_fixe);
      const tacheHabituelle =
        editingOuvrier.tache_habituelle?.trim() || (isRoulementFixe ? 'Roulement' : null);

      const encodedNotes = encodeOuvrierNotesWithMeta(editingOuvrier.notes, {
        serres_ids: selectedIds,
        serres_noms: serresNoms,
        serres_texte: serresTexte,
        roulement_fixe: isRoulementFixe,
        quinzaine_ref: editingOuvrier.quinzaine_ref || null,
        quinzaine_montant_forfait:
          editingOuvrier.quinzaine_montant_forfait !== undefined &&
          editingOuvrier.quinzaine_montant_forfait !== null &&
          Number(editingOuvrier.quinzaine_montant_forfait) > 0
            ? Number(editingOuvrier.quinzaine_montant_forfait)
            : null,
        tache_habituelle: tacheHabituelle,
      });

      const payload: Partial<ContractuelOuvrier> = {
        ...editingOuvrier,
        nom,
        prenom,
        nom_complet: nomComplet,
        matricule: editingOuvrier.matricule?.trim() || `C-${Date.now().toString().slice(-4)}`,
        domaine_id: domId,
        serre_id: selectedIds[0] || null,
        serres_ids: selectedIds,
        serres_noms: serresNoms,
        serres_texte: serresTexte,
        roulement_fixe: isRoulementFixe,
        quinzaine_ref: editingOuvrier.quinzaine_ref || null,
        quinzaine_montant_forfait:
          editingOuvrier.quinzaine_montant_forfait !== undefined &&
          editingOuvrier.quinzaine_montant_forfait !== null &&
          Number(editingOuvrier.quinzaine_montant_forfait) > 0
            ? Number(editingOuvrier.quinzaine_montant_forfait)
            : null,
        tache_habituelle: tacheHabituelle,
        prix_convenu: Math.round(prix * 100) / 100,
        unite: editingOuvrier.unite?.trim() || editingOuvrier.mode_remuneration || 'JOUR',
        notes: encodedNotes,
      };

      const res = await saveContractuelOuvrier(payload);
      if (res.success && res.ouvrier) {
        const hydrated = hydrateContractuelOuvrier(res.ouvrier);
        setOuvriers((prev) => {
          const idx = prev.findIndex((item) => item.id === hydrated.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = hydrated;
            return next;
          }
          return [hydrated, ...prev];
        });
        setIsModalOpen(false);
        setEditingOuvrier(null);
      } else {
        alert(res.error || 'Erreur lors de l’enregistrement de l’ouvrier.');
      }
    } catch (err: any) {
      alert(err.message || 'Erreur réseau.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActif = async (o: ContractuelOuvrier) => {
    if (effectiveReadOnly) return;
    const updated = { ...o, actif: !o.actif };
    try {
      const res = await saveContractuelOuvrier(updated);
      if (res.success) {
        setOuvriers((prev) =>
          prev.map((item) => (item.id === o.id ? { ...item, actif: !o.actif } : item))
        );
      }
    } catch (err) {
      console.warn('Erreur modification statut actif:', err);
    }
  };

  const handleDelete = async (o: ContractuelOuvrier) => {
    if (effectiveReadOnly) return;
    if (!confirm(`Supprimer définitivement l'ouvrier contractuel "${o.nom_complet}" ?`)) {
      return;
    }

    try {
      const res = await deleteContractuelOuvrier(o.id);
      if (res.success) {
        setOuvriers((prev) => prev.filter((item) => item.id !== o.id));
      } else {
        alert(res.error || 'Erreur lors de la suppression.');
      }
    } catch (err: any) {
      alert(err.message || 'Erreur réseau.');
    }
  };

  // --------------------------------------------------------------------------
  // IMPORTATION EXCEL / CSV (<Nom et Prénom> | <Domaine> | <Serre> | <Paiement>)
  // --------------------------------------------------------------------------

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    setFileName(file.name);
    setImportResult(null);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const sheetName = wb.SheetNames[0];
        const ws = wb.Sheets[sheetName];
        const data: Record<string, any>[] = XLSX.utils.sheet_to_json(ws, { defval: '' });

        if (data.length === 0) {
          alert('Le fichier sélectionné est vide.');
          return;
        }

        const headers = Object.keys(data[0] || {});
        setRawHeaders(headers);
        setRawData(data);
        const detected = detectContractuelImportColumns(headers);
        setColumnsMap(detected);
        setImportStep('mapping');
      } catch (err: any) {
        alert('Erreur lors de la lecture du fichier Excel : ' + err.message);
      }
    };
    reader.readAsBinaryString(file);
    e.target.value = '';
  };

  const handleGeneratePreview = () => {
    if (!columnsMap.colNomComplet && !columnsMap.colNom) {
      alert('Veuillez associer au moins la colonne "Nom et Prénom" ou "Nom".');
      return;
    }
    if (!columnsMap.colPaiement) {
      alert('Veuillez associer la colonne "Paiement (DH)".');
      return;
    }

    const rows = parseContractuelOuvrierRows({
      rawData,
      columns: columnsMap,
      domaines,
      serres,
      defaultDomaineId: defaultImportDomaineId,
      defaultRoulement: defaultImportRoulement,
    });

    setParsedRows(rows);
    setImportStep('preview');
  };

  const handleUpdateParsedRow = (
    rowIndex: number,
    patch: Partial<{
      rawNomPrenom: string;
      domaineId: string;
      rawSerre: string;
      prix_convenu: number;
      roulement_fixe: boolean;
    }>
  ) => {
    setParsedRows((prev) =>
      prev.map((row) => {
        if (row.rowIndex !== rowIndex) return row;

        const nextDomId = patch.domaineId ?? row.domaineId;
        const resolvedDom = domaines.find((d) => d.id === nextDomId) || row.resolvedDomaine;
        const nextRawName = patch.rawNomPrenom ?? row.rawNomPrenom;
        const nameParts =
          patch.rawNomPrenom !== undefined
            ? splitNomEtPrenom(nextRawName)
            : { nom: row.nom, prenom: row.prenom, nom_complet: row.nom_complet };

        const nextRawSerre = patch.rawSerre ?? row.rawSerre;
        const serreRes = resolveDomainFilteredSerres(nextRawSerre, resolvedDom, serres, domaines);
        const nextPrix = patch.prix_convenu ?? row.prix_convenu;
        const nextRoulement = patch.roulement_fixe ?? row.roulement_fixe;

        const errors: string[] = [];
        if (!nameParts.nom) errors.push('Nom et prénom manquants');
        if (!resolvedDom) errors.push('Domaine obligatoire');
        if (serreRes.wrongDomaineTokens.length > 0) {
          serreRes.wrongDomaineTokens.forEach((wt) => {
            errors.push(
              `Serre "${wt.token}" appartient à ${wt.actualDomaine}, incompatible avec ${
                resolvedDom?.nom || nextDomId
              }`
            );
          });
        }
        if (serreRes.invalidTokens.length > 0) {
          errors.push(
            `Serre(s) introuvable(s) dans ${resolvedDom?.nom || 'ce domaine'} : ${serreRes.invalidTokens.join(
              ', '
            )}`
          );
        }
        if (isNaN(nextPrix) || nextPrix < 0) {
          errors.push('Paiement (DH) invalide ou négatif');
        }

        const serreIds = serreRes.resolvedSerres.map((s) => s.id);
        const serreNoms = serreRes.resolvedSerres.map((s) => s.nom);
        const serreTexte = serreRes.isToutesSerres
          ? 'Toutes les serres'
          : serreNoms.length > 0
          ? serreNoms.join(', ')
          : nextRawSerre;

        return {
          ...row,
          rawNomPrenom: nextRawName,
          nom: nameParts.nom,
          prenom: nameParts.prenom,
          nom_complet: nameParts.nom_complet,
          resolvedDomaine: resolvedDom,
          domaineId: resolvedDom?.id || nextDomId,
          domaineCode: resolvedDom?.nom || row.domaineCode,
          rawSerre: nextRawSerre,
          resolvedSerres: serreRes.resolvedSerres,
          isToutesSerres: serreRes.isToutesSerres,
          serreIds,
          serreNoms,
          serreTexte,
          prix_convenu: isNaN(nextPrix) ? 0 : nextPrix,
          roulement_fixe: nextRoulement,
          tache_habituelle: nextRoulement ? 'Roulement' : undefined,
          errors,
          isValid: errors.length === 0,
        };
      })
    );
  };

  const handleRemoveParsedRow = (rowIndex: number) => {
    setParsedRows((prev) => prev.filter((r) => r.rowIndex !== rowIndex));
  };

  const handleConfirmImport = async () => {
    const validRows = parsedRows.filter((r) => r.isValid);
    if (validRows.length === 0) {
      alert('Aucune ligne valide à importer. Corrigez les erreurs de domaine, serre ou paiement.');
      return;
    }

    setImporting(true);
    try {
      const payload = validRows.map((row) =>
        buildOuvrierPayloadFromImportRow(row, importQuinzaineRef.trim() || null)
      );

      const res = await importContractuelOuvriers(payload, dedupMode);
      if (res.success) {
        setImportResult(res.message || 'Importation terminée avec succès.');
        await loadOuvriers();
        setTimeout(() => {
          setIsImportModalOpen(false);
          setImportStep('upload');
          setImportResult(null);
          setRawData([]);
          setRawHeaders([]);
          setParsedRows([]);
        }, 1800);
      } else {
        alert(res.error || 'Erreur lors de l’importation.');
      }
    } catch (err: any) {
      alert(err.message || 'Erreur réseau.');
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadTemplate = () => {
    const { wb, fileName: tplName } = buildContractuelsImportTemplateWorkbook(domaines, serres);
    XLSX.writeFile(wb, tplName);
  };

  const modalDomainSerres = useMemo(() => {
    if (!editingOuvrier) return [];
    return getSerresForDomaine(
      serres,
      editingOuvrier.domaine_id || domaines[0]?.id || 'dom_d2',
      domaines
    );
  }, [editingOuvrier?.domaine_id, serres, domaines]);

  return (
    <div className="space-y-4">
      {/* 1. BARRE DE COMMANDE */}
      <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-black">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900">
                Travailleurs Contractuels & Affectations Serres
              </h3>
              <p className="text-[11px] text-slate-500">
                <strong className="text-slate-900">{stats.actifs}</strong> actif(s) •{' '}
                <strong className="text-indigo-800">{stats.roulementCount}</strong> titulaire(s) Roulement fixe
              </p>
            </div>
          </div>

          {!effectiveReadOnly && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setIsImportModalOpen(true);
                  setImportStep('upload');
                  setImportResult(null);
                }}
                className="min-h-10 flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs px-3.5 py-2 rounded-xl transition active:scale-95 cursor-pointer"
              >
                <Upload className="w-4 h-4" />
                <span>Importer Tableau / Excel</span>
              </button>

              <button
                type="button"
                onClick={handleOpenCreate}
                className="min-h-10 flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white font-black text-xs px-3.5 py-2 rounded-xl transition active:scale-95 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Créer manuellement</span>
              </button>
            </div>
          )}
        </div>

        {/* Filtres : Texte, Domaine & Serre */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Rechercher nom, matricule ou serre..."
              className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-xs font-semibold text-slate-900 outline-none focus:bg-white focus:border-emerald-500"
            />
          </div>

          <div>
            <select
              value={selectedDomaineFilter}
              onChange={(e) => {
                const nextDom = e.target.value;
                setSelectedDomaineFilter(nextDom);
                if (nextDom !== 'ALL' && selectedSerreFilter !== 'ALL') {
                  const allowed = getSerresForDomaine(serres, nextDom, domaines);
                  if (!allowed.some((s) => s.id === selectedSerreFilter)) {
                    setSelectedSerreFilter('ALL');
                  }
                }
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-emerald-500"
            >
              <option value="ALL">Tous les domaines</option>
              {domaines.map((d) => (
                <option key={d.id} value={d.id}>
                  Domaine {d.nom}
                </option>
              ))}
            </select>
          </div>

          <div>
            <select
              value={selectedSerreFilter}
              onChange={(e) => setSelectedSerreFilter(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-800 outline-none focus:bg-white focus:border-emerald-500"
            >
              <option value="ALL">Toutes les serres</option>
              {(selectedDomaineFilter !== 'ALL'
                ? getSerresForDomaine(serres, selectedDomaineFilter, domaines)
                : serres.filter((s) => s.actif !== false)
              ).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.nom} ({s.code})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-1 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyRoulementFilter}
                onChange={(e) => setOnlyRoulementFilter(e.target.checked)}
                className="rounded text-indigo-600 focus:ring-indigo-500"
              />
              <span>Roulement fixe uniquement</span>
            </label>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
                className="rounded text-emerald-600 focus:ring-emerald-500"
              />
              <span>Afficher les inactifs ({stats.inactifs})</span>
            </label>
          </div>

          <button
            type="button"
            onClick={() => loadOuvriers()}
            className="flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualiser</span>
          </button>
        </div>
      </div>

      {/* 2. TABLEAU DES CONTRACTUELS */}
      {loading ? (
        <div className="p-8 text-center text-slate-500 bg-white rounded-2xl border border-slate-200">
          <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-emerald-600" />
          <span className="text-xs font-semibold">Chargement des contractuels...</span>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-black text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="py-3 px-3.5">Nom et Prénom</th>
                  <th className="py-3 px-3">Domaine</th>
                  <th className="py-3 px-3">Serre(s) fixe(s)</th>
                  <th className="py-3 px-3">Roulement</th>
                  <th className="py-3 px-3.5 text-right">Paiement (DH)</th>
                  <th className="py-3 px-3 text-center">Statut</th>
                  <th className="py-3 px-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium">
                {ouvriers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 px-4 text-center">
                      <div className="max-w-lg mx-auto space-y-3">
                        <div className="w-12 h-12 bg-emerald-50 text-emerald-700 rounded-2xl flex items-center justify-center mx-auto border border-emerald-100">
                          <FileSpreadsheet className="w-6 h-6" />
                        </div>
                        <div>
                          <h4 className="text-sm font-black text-slate-900">
                            Catalogue des Contractuels Vide
                          </h4>
                          <p className="text-xs text-slate-500 mt-1">
                            Importez votre tableau Excel avec les colonnes Domaine et Serres associées.
                          </p>
                        </div>

                        <div className="bg-slate-50 rounded-xl p-2.5 border border-slate-200 inline-block text-[11px] font-mono text-slate-700 font-bold">
                          <span className="text-emerald-700">Nom et Prénom</span> |{' '}
                          <span className="text-emerald-700">Domaine (D2, D3...)</span> |{' '}
                          <span className="text-emerald-700">Serre</span> |{' '}
                          <span className="text-emerald-700">Paiement</span>
                        </div>

                        {!effectiveReadOnly && (
                          <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setIsImportModalOpen(true);
                                setImportStep('upload');
                              }}
                              className="min-h-10 flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs px-4 py-2 rounded-xl transition active:scale-95 cursor-pointer"
                            >
                              <Upload className="w-4 h-4" />
                              <span>Importer mon fichier Excel</span>
                            </button>

                            <button
                              type="button"
                              onClick={handleOpenCreate}
                              className="min-h-10 flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white font-black text-xs px-3.5 py-2 rounded-xl transition active:scale-95 cursor-pointer"
                            >
                              <Plus className="w-4 h-4" />
                              <span>Ajouter manuellement</span>
                            </button>
                          </div>
                        )}

                        <div>
                          <button
                            type="button"
                            onClick={handleDownloadTemplate}
                            className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-bold hover:underline cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Télécharger le modèle Excel (avec liste des serres par domaine)</span>
                          </button>
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : filteredOuvriers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 px-4 text-center">
                      <div className="space-y-1.5">
                        <AlertTriangle className="w-6 h-6 text-amber-500 mx-auto" />
                        <p className="text-xs font-black text-slate-800">
                          Aucun travailleur ne correspond à vos filtres.
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setSelectedDomaineFilter('ALL');
                            setSelectedSerreFilter('ALL');
                            setOnlyRoulementFilter(false);
                            setShowInactive(false);
                          }}
                          className="text-[11px] font-bold text-emerald-700 hover:underline cursor-pointer"
                        >
                          Réinitialiser les filtres
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredOuvriers.map((ouvrier) => {
                    const isRoul = isWorkerFixedRoulement(ouvrier);
                    const serreTxt = getWorkerSerreDisplay(ouvrier);
                    return (
                      <tr
                        key={ouvrier.id}
                        className={`hover:bg-slate-50/80 transition ${
                          !ouvrier.actif ? 'bg-slate-50/60 opacity-70' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] font-bold bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded">
                              {ouvrier.matricule}
                            </span>
                            <span className="font-black text-slate-900">
                              {ouvrier.nom_complet || `${ouvrier.nom} ${ouvrier.prenom || ''}`}
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 font-bold text-slate-800">
                          {getDomaineLabel(ouvrier.domaine_id)}
                        </td>

                        <td className="py-2.5 px-3 text-slate-700 max-w-xs">
                          <span className="font-semibold">{serreTxt}</span>
                        </td>

                        <td className="py-2.5 px-3">
                          {isRoul ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-800 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                              <Repeat className="w-3 h-3" />
                              <span>
                                Fixe{ouvrier.quinzaine_ref ? ` (${ouvrier.quinzaine_ref})` : ''}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[11px]">Standard</span>
                          )}
                        </td>

                        <td className="py-2.5 px-3.5 text-right font-mono font-black text-emerald-800 tabular-nums">
                          {Number(ouvrier.prix_convenu || 0).toLocaleString('fr-FR', {
                            minimumFractionDigits: 0,
                            maximumFractionDigits: 2,
                          })}{' '}
                          <span className="text-[10px] text-slate-500 font-sans font-bold">DH</span>
                        </td>

                        <td className="py-2.5 px-3 text-center">
                          <button
                            type="button"
                            disabled={effectiveReadOnly}
                            onClick={() => handleToggleActif(ouvrier)}
                            className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-md border transition ${
                              effectiveReadOnly ? 'cursor-default opacity-85' : 'cursor-pointer'
                            } ${
                              ouvrier.actif
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                                : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                            }`}
                          >
                            {ouvrier.actif ? (
                              <>
                                <CheckCircle className="w-3 h-3 text-emerald-700" />
                                <span>Actif</span>
                              </>
                            ) : (
                              <>
                                <XCircle className="w-3 h-3 text-rose-600" />
                                <span>Inactif</span>
                              </>
                            )}
                          </button>
                        </td>

                        <td className="py-2.5 px-3.5 text-right">
                          {effectiveReadOnly ? (
                            <span className="text-[10px] font-bold text-slate-400">Lecture seule</span>
                          ) : (
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => handleOpenEdit(ouvrier)}
                                className="flex items-center gap-1 bg-slate-100 hover:bg-emerald-100 text-slate-700 hover:text-emerald-900 font-bold text-[11px] px-2.5 py-1.5 rounded-lg transition cursor-pointer"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                                <span>Modifier</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleDelete(ouvrier)}
                                className="p-1.5 text-rose-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                                title="Supprimer définitivement"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. MODALE D'IMPORTATION EXCEL / CSV */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3">
          <div className="bg-white rounded-3xl max-w-4xl w-full p-5 shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
                <h3 className="font-black text-sm text-slate-900">
                  Importation Contractuelles : Nom et Prénom • Domaine • Serre • Paiement
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 font-bold px-2 py-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {importStep === 'upload' && (
              <div className="space-y-4 py-2">
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-emerald-400 hover:border-emerald-600 bg-emerald-50/30 rounded-2xl p-8 text-center cursor-pointer transition space-y-3"
                >
                  <div className="w-12 h-12 bg-emerald-100 text-emerald-700 rounded-full flex items-center justify-center mx-auto">
                    <Upload className="w-6 h-6" />
                  </div>
                  <div>
                    <p className="text-xs font-black text-slate-800">
                      Cliquez pour sélectionner votre fichier Excel (.xlsx, .xls) ou CSV
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Format attendu : <strong>Nom et Prénom</strong> | <strong>Domaine</strong> (D2, D3, D5...) |{' '}
                      <strong>Serre</strong> (ex: S1, S2 ou D5-S23) | <strong>Paiement</strong> (DH)
                    </p>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={handleFileUpload}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
                  <span>Télécharger le modèle préformaté (avec onglet des serres par domaine) :</span>
                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    className="flex items-center gap-1.5 text-emerald-700 font-black hover:underline cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Modèle Excel 4 colonnes</span>
                  </button>
                </div>
              </div>
            )}

            {importStep === 'mapping' && (
              <div className="space-y-4 py-1">
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-bold text-slate-800">
                      Fichier : <span className="text-emerald-700">{fileName}</span> ({rawData.length} lignes)
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Associez les colonnes de votre tableau. Chaque serre sera vérifiée selon son Domaine.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Nom et Prénom (combinée)
                    </label>
                    <select
                      value={columnsMap.colNomComplet}
                      onChange={(e) =>
                        setColumnsMap((c) => ({ ...c, colNomComplet: e.target.value }))
                      }
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Non combinée (utiliser Nom + Prénom) --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Domaine <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={columnsMap.colDomaine}
                      onChange={(e) => setColumnsMap((c) => ({ ...c, colDomaine: e.target.value }))}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Utiliser Domaine par défaut --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Serre(s) selon Domaine
                    </label>
                    <select
                      value={columnsMap.colSerre}
                      onChange={(e) => setColumnsMap((c) => ({ ...c, colSerre: e.target.value }))}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Aucune colonne Serre --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Paiement (DH) <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={columnsMap.colPaiement}
                      onChange={(e) =>
                        setColumnsMap((c) => ({ ...c, colPaiement: e.target.value }))
                      }
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Sélectionner colonne Paiement --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Nom séparé (si non combiné)
                    </label>
                    <select
                      value={columnsMap.colNom}
                      onChange={(e) => setColumnsMap((c) => ({ ...c, colNom: e.target.value }))}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Ignorer --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Prénom séparé (optionnel)
                    </label>
                    <select
                      value={columnsMap.colPrenom}
                      onChange={(e) => setColumnsMap((c) => ({ ...c, colPrenom: e.target.value }))}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Ignorer --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Colonne Roulement / Tâche (optionnel)
                    </label>
                    <select
                      value={columnsMap.colRoulement}
                      onChange={(e) =>
                        setColumnsMap((c) => ({ ...c, colRoulement: e.target.value }))
                      }
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      <option value="">-- Aucune --</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Domaine par défaut (si cellule vide)
                    </label>
                    <select
                      value={defaultImportDomaineId}
                      onChange={(e) => setDefaultImportDomaineId(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    >
                      {domaines.map((d) => (
                        <option key={d.id} value={d.id}>
                          Domaine {d.nom}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-600 block mb-1">
                      Quinzaine de référence (optionnel)
                    </label>
                    <input
                      type="text"
                      value={importQuinzaineRef}
                      onChange={(e) => setImportQuinzaineRef(e.target.value)}
                      placeholder="ex: 2026-12-Q1"
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 outline-none"
                    />
                  </div>
                </div>

                <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 space-y-2 text-xs">
                  <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={defaultImportRoulement}
                      onChange={(e) => setDefaultImportRoulement(e.target.checked)}
                      className="rounded text-indigo-600"
                    />
                    <span>
                      Considérer par défaut les ouvriers avec serre fixe comme titulaires{' '}
                      <strong className="text-indigo-800">Roulement fixe (Quinzaine)</strong>
                    </span>
                  </label>

                  <div className="flex flex-wrap items-center gap-4 font-bold text-slate-700 pt-1 border-t border-slate-200">
                    <span className="text-[10px] font-black uppercase text-slate-500">
                      Si existant :
                    </span>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="dedupWorker"
                        value="update"
                        checked={dedupMode === 'update'}
                        onChange={() => setDedupMode('update')}
                        className="text-emerald-600"
                      />
                      <span>Mettre à jour Domaine, Serre et Paiement (Recommandé)</span>
                    </label>

                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="radio"
                        name="dedupWorker"
                        value="skip"
                        checked={dedupMode === 'skip'}
                        onChange={() => setDedupMode('skip')}
                        className="text-emerald-600"
                      />
                      <span>Ignorer l'importation</span>
                    </label>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setImportStep('upload')}
                    className="min-h-10 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                  >
                    Changer de fichier
                  </button>

                  <button
                    type="button"
                    onClick={handleGeneratePreview}
                    className="min-h-10 flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs px-4 py-2 rounded-xl cursor-pointer"
                  >
                    <span>Vérifier Domaine & Serres</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {importStep === 'preview' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-xs">
                  <div>
                    <span className="font-black text-slate-900">
                      {parsedRows.filter((r) => r.isValid).length} ligne(s) prête(s)
                    </span>
                    {parsedRows.some((r) => !r.isValid) && (
                      <span className="text-rose-700 ml-2 font-black">
                        ({parsedRows.filter((r) => !r.isValid).length} ligne(s) en erreur — serre incompatible ou champ manquant)
                      </span>
                    )}
                  </div>
                </div>

                {importResult && (
                  <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold p-3 rounded-xl flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>{importResult}</span>
                  </div>
                )}

                <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-100 text-slate-700 font-black text-[10px] uppercase sticky top-0 z-10">
                      <tr>
                        <th className="p-2">Nom et Prénom</th>
                        <th className="p-2 w-28">Domaine</th>
                        <th className="p-2">Serre(s) saisie & résolues</th>
                        <th className="p-2 w-28 text-right">Paiement (DH)</th>
                        <th className="p-2 w-20 text-center">Roulement</th>
                        <th className="p-2 w-14 text-center">Suppr.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parsedRows.map((row) => (
                        <tr
                          key={row.rowIndex}
                          className={row.isValid ? 'hover:bg-slate-50/70' : 'bg-rose-50/60'}
                        >
                          <td className="p-1.5 align-top">
                            <input
                              type="text"
                              value={row.rawNomPrenom}
                              onChange={(e) =>
                                handleUpdateParsedRow(row.rowIndex, { rawNomPrenom: e.target.value })
                              }
                              className="w-full bg-white/80 px-2 py-1 text-xs font-bold outline-none rounded border border-slate-200 focus:border-emerald-500"
                            />
                            {row.errors.length > 0 && (
                              <span className="text-[10px] text-rose-700 block pt-1 font-bold">
                                {row.errors.join(' • ')}
                              </span>
                            )}
                          </td>
                          <td className="p-1.5 align-top">
                            <select
                              value={row.domaineId}
                              onChange={(e) =>
                                handleUpdateParsedRow(row.rowIndex, { domaineId: e.target.value })
                              }
                              className="w-full bg-white px-2 py-1 text-xs font-bold rounded border border-slate-200 outline-none"
                            >
                              {domaines.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.nom}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-1.5 align-top space-y-1">
                            <input
                              type="text"
                              value={row.rawSerre}
                              onChange={(e) =>
                                handleUpdateParsedRow(row.rowIndex, { rawSerre: e.target.value })
                              }
                              placeholder="ex: S1, S2"
                              className="w-full bg-white/80 px-2 py-1 text-xs font-semibold outline-none rounded border border-slate-200 focus:border-emerald-500"
                            />
                            {row.serreNoms.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {row.serreNoms.map((sn, i) => (
                                  <span
                                    key={i}
                                    className="text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded"
                                  >
                                    {sn}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="p-1.5 align-top">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={row.prix_convenu}
                              onChange={(e) =>
                                handleUpdateParsedRow(row.rowIndex, {
                                  prix_convenu: parseFloat(e.target.value) || 0,
                                })
                              }
                              className="w-full bg-white px-2 py-1 text-xs font-mono font-black text-right text-emerald-800 outline-none rounded border border-slate-200"
                            />
                          </td>
                          <td className="p-1.5 text-center align-top">
                            <input
                              type="checkbox"
                              checked={row.roulement_fixe}
                              onChange={(e) =>
                                handleUpdateParsedRow(row.rowIndex, {
                                  roulement_fixe: e.target.checked,
                                })
                              }
                              className="mt-1.5 rounded text-indigo-600"
                            />
                          </td>
                          <td className="p-1.5 text-center align-top">
                            <button
                              type="button"
                              onClick={() => handleRemoveParsedRow(row.rowIndex)}
                              className="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setImportStep('mapping')}
                    className="min-h-10 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                  >
                    Retour aux colonnes
                  </button>

                  <button
                    type="button"
                    onClick={handleConfirmImport}
                    disabled={importing || parsedRows.filter((r) => r.isValid).length === 0}
                    className="min-h-10 flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-black text-xs px-5 py-2.5 rounded-xl disabled:opacity-50 cursor-pointer"
                  >
                    {importing ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FileCheck className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {importing
                        ? 'Importation...'
                        : `Valider & Importer (${parsedRows.filter((r) => r.isValid).length})`}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. MODALE CRÉATION / MODIFICATION MANUELLE */}
      {isModalOpen && editingOuvrier && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3">
          <div className="bg-white rounded-3xl max-w-lg w-full p-5 shadow-2xl space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h3 className="font-black text-sm text-slate-900">
                {editingOuvrier.id
                  ? 'Modifier ouvrier contractuel'
                  : 'Créer un ouvrier contractuel'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 font-bold px-2 py-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="text-[10px] font-black uppercase text-slate-700 block mb-1">
                    Nom <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="ex. ALAMI"
                    value={editingOuvrier.nom || ''}
                    onChange={(e) =>
                      setEditingOuvrier({ ...editingOuvrier, nom: e.target.value })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 outline-none focus:bg-white focus:border-emerald-500 uppercase"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-black uppercase text-slate-700 block mb-1">
                    Prénom
                  </label>
                  <input
                    type="text"
                    placeholder="ex. Mohamed"
                    value={editingOuvrier.prenom || ''}
                    onChange={(e) =>
                      setEditingOuvrier({ ...editingOuvrier, prenom: e.target.value })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 outline-none focus:bg-white focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-black uppercase text-slate-700 block mb-1">
                    Matricule
                  </label>
                  <input
                    type="text"
                    value={editingOuvrier.matricule || ''}
                    onChange={(e) =>
                      setEditingOuvrier({ ...editingOuvrier, matricule: e.target.value })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-900 outline-none focus:bg-white focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Domaine + Paiement */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-black uppercase text-slate-700 block mb-1">
                    Domaine <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={editingOuvrier.domaine_id || domaines[0]?.id || 'dom_d2'}
                    onChange={(e) => {
                      const nextDom = e.target.value;
                      const allowedIds = new Set(
                        getSerresForDomaine(serres, nextDom, domaines).map((s) => s.id)
                      );
                      const keptSerres = (editingOuvrier.serres_ids || []).filter((id) =>
                        allowedIds.has(id)
                      );
                      setEditingOuvrier({
                        ...editingOuvrier,
                        domaine_id: nextDom,
                        serres_ids: keptSerres,
                        serre_id: keptSerres[0] || null,
                      });
                    }}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 outline-none focus:bg-white focus:border-emerald-500"
                  >
                    {domaines.map((d) => (
                      <option key={d.id} value={d.id}>
                        Domaine {d.nom}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase text-slate-700 block mb-1">
                    Paiement journalier / tarif (DH) <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      min="0"
                      step="any"
                      required
                      value={editingOuvrier.prix_convenu ?? 120}
                      onChange={(e) =>
                        setEditingOuvrier({
                          ...editingOuvrier,
                          prix_convenu: parseFloat(e.target.value) || 0,
                        })
                      }
                      className="w-full bg-emerald-50/60 border border-emerald-300 rounded-xl px-3 py-2 text-xs font-mono font-black text-emerald-900 outline-none focus:border-emerald-600"
                    />
                    <span className="absolute right-3 top-2 text-[11px] font-black text-emerald-700">
                      DH
                    </span>
                  </div>
                </div>
              </div>

              {/* Multi-Serres filtrées par Domaine */}
              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase text-slate-700 flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>
                    Serre(s) affectée(s) — Domaine{' '}
                    {getDomaineLabel(editingOuvrier.domaine_id)} (
                    {(editingOuvrier.serres_ids || []).length} sélectionnée(s))
                  </span>
                </label>

                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-2 bg-slate-50 rounded-xl border border-slate-200">
                  {modalDomainSerres.length === 0 ? (
                    <span className="text-[11px] text-slate-400">
                      Aucune serre configurée pour ce domaine.
                    </span>
                  ) : (
                    modalDomainSerres.map((serre) => {
                      const currentIds = editingOuvrier.serres_ids || [];
                      const selected = currentIds.includes(serre.id);
                      return (
                        <button
                          key={serre.id}
                          type="button"
                          onClick={() => {
                            const next = selected
                              ? currentIds.filter((id) => id !== serre.id)
                              : [...currentIds, serre.id];
                            setEditingOuvrier({
                              ...editingOuvrier,
                              serres_ids: next,
                              serre_id: next[0] || null,
                            });
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                            selected
                              ? 'bg-emerald-700 text-white border-emerald-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50'
                          }`}
                        >
                          {serre.nom} ({serre.code})
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Roulement Quinzaine */}
              <div className="p-3 bg-indigo-50/60 rounded-2xl border border-indigo-200 space-y-2.5">
                <label className="flex items-center gap-2 text-xs font-black text-indigo-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingOuvrier.roulement_fixe)}
                    onChange={(e) =>
                      setEditingOuvrier({
                        ...editingOuvrier,
                        roulement_fixe: e.target.checked,
                        tache_habituelle: e.target.checked
                          ? editingOuvrier.tache_habituelle || 'Roulement'
                          : editingOuvrier.tache_habituelle,
                      })
                    }
                    className="rounded text-indigo-700 w-4 h-4"
                  />
                  <Repeat className="w-4 h-4 text-indigo-700" />
                  <span>Titulaire Roulement fixe sur la quinzaine (serre(s) fixe(s))</span>
                </label>

                {editingOuvrier.roulement_fixe && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    <div>
                      <label className="text-[10px] font-black uppercase text-slate-600 block mb-0.5">
                        Quinzaine de référence (optionnel)
                      </label>
                      <input
                        type="text"
                        value={editingOuvrier.quinzaine_ref || ''}
                        onChange={(e) =>
                          setEditingOuvrier({
                            ...editingOuvrier,
                            quinzaine_ref: e.target.value || null,
                          })
                        }
                        placeholder="ex: 2026-12-Q1"
                        className="w-full bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-800 outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black uppercase text-slate-600 block mb-0.5">
                        Forfait Quinzaine DH (optionnel)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={editingOuvrier.quinzaine_montant_forfait ?? ''}
                        onChange={(e) =>
                          setEditingOuvrier({
                            ...editingOuvrier,
                            quinzaine_montant_forfait: e.target.value
                              ? parseFloat(e.target.value)
                              : null,
                          })
                        }
                        placeholder="Vide = calcul par jours"
                        className="w-full bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-slate-800 outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <input
                  type="checkbox"
                  id="ouvrier_actif"
                  checked={editingOuvrier.actif !== false}
                  onChange={(e) =>
                    setEditingOuvrier({ ...editingOuvrier, actif: e.target.checked })
                  }
                  className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4"
                />
                <label htmlFor="ouvrier_actif" className="text-xs font-bold text-slate-800 cursor-pointer">
                  Travailleur actif (disponible pour les pointages)
                </label>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="min-h-10 px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-10 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-black px-5 py-2 rounded-xl disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
