/**
 * ÉCRAN SUIVI DU GAZOIL (Carburant D2 — Phase 1 Locale)
 * - Gestion du stock initial & seuil d'alerte (modifiables avec confirmation intégrée)
 * - Stock actuel = Stock initial + Entrées - Sorties (arrondi à 2 décimales, sans masquer un stock négatif)
 * - Enregistrement & modification locale d'entrées et de sorties (conservation d'ID)
 * - Suppression avec confirmation intégrée dans l'interface (zéro window.confirm / alert)
 * - Export Excel fiable par Blob + téléchargement compatible iFrame/mobile
 * - Commande Gazoil WhatsApp avec lien direct, validation > 0 L et solutions de repli
 * - Bouton Actualiser et état clair des données locales
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Fuel,
  PlusCircle,
  MinusCircle,
  MessageSquare,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Trash2,
  Pencil,
  Copy,
  Check,
  X,
  Truck,
  Tractor,
  Settings,
  Download,
  RefreshCw,
  Share2,
  ExternalLink,
} from 'lucide-react';
import { GazoilMouvement, GazoilMouvementType } from '../types';
import * as storage from '../services/storage';
import { getTodayIsoDate } from '../utils/dateUtils';
import {
  exportGazoilToExcel,
  filterAndSortGazoilMouvements,
  formatDateJJMM,
  GazoilHistoryFilter,
} from '../utils/gazoilExporter';

interface SuiviGazoilProps {
  companyName: string;
  gazoilStatus: {
    stockInitial: number;
    totalEntrees: number;
    totalSorties: number;
    stockActuel: number;
    seuilAlerte: number;
    isStockBas: boolean;
    isStockNegatif?: boolean;
    initialSet: boolean;
    commandeActive: {
      active: boolean;
      date: string;
      quantite: number;
      fournisseur_tel?: string;
    } | null;
  };
  mouvements: GazoilMouvement[];
  onSetStockInitial: (stock: number) => void;
  onSetSeuilAlerte?: (seuil: number) => void;
  onAddMouvement: (mvt: {
    type: GazoilMouvementType;
    date: string;
    quantite: number;
    engin_ou_tache?: string;
    remarque?: string;
  }) => { success: boolean; error?: string; mvt?: GazoilMouvement };
  onUpdateMouvement?: (
    id: string,
    patch: {
      type: GazoilMouvementType;
      date: string;
      quantite: number;
      engin_ou_tache?: string;
      remarque?: string;
    }
  ) => { success: boolean; error?: string; mvt?: GazoilMouvement };
  onDeleteMouvement: (id: string) => void;
  onLancerCommande: (
    quantite: number,
    dateStr: string,
    tel?: string
  ) => { success: boolean; error?: string } | void;
  onCloturerCommande: () => void;
  onRefreshLocal?: () => void;
  onSyncCloud?: () => Promise<{
    errors?: Array<{ module: string; error: string }>;
    pendingCounts?: Record<string, number>;
  } | null>;
  pendingGazoilCount?: number;
  gazoilSyncError?: string | null;
  onOpenGestion?: () => void;
  isReadOnly?: boolean;
}

function formatLitres(val: number): string {
  const num = Number(val);
  if (!Number.isFinite(num)) return '0';
  const rounded = Math.round(num * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, '');
}

function formatTimeHHMMSS(date: Date): string {
  return date.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export const SuiviGazoil: React.FC<SuiviGazoilProps> = ({
  companyName,
  gazoilStatus,
  mouvements,
  onSetStockInitial,
  onSetSeuilAlerte,
  onAddMouvement,
  onUpdateMouvement,
  onDeleteMouvement,
  onLancerCommande,
  onCloturerCommande,
  onRefreshLocal,
  onSyncCloud,
  pendingGazoilCount = 0,
  gazoilSyncError = null,
  isReadOnly = false,
}) => {
  // Modale Stock Initial & Seuil
  const [showInitialStockModal, setShowInitialStockModal] = useState<boolean>(
    !isReadOnly && !gazoilStatus.initialSet
  );
  const [initialStockInput, setInitialStockInput] = useState<string>(
    gazoilStatus.stockInitial > 0 ? String(gazoilStatus.stockInitial) : ''
  );
  const [seuilInput, setSeuilInput] = useState<string>(String(gazoilStatus.seuilAlerte ?? 20));
  const [confirmEditInitial, setConfirmEditInitial] = useState<boolean>(false);
  const [initialStockError, setInitialStockError] = useState<string | null>(null);

  // Modale Mouvement (Ajout ou Modification)
  const [modalMouvementType, setModalMouvementType] = useState<GazoilMouvementType | null>(null);
  const [editingMouvement, setEditingMouvement] = useState<GazoilMouvement | null>(null);
  const [mvtDate, setMvtDate] = useState<string>(getTodayIsoDate);
  const [mvtQuantite, setMvtQuantite] = useState<string>('');
  const [mvtEngin, setMvtEngin] = useState<string>('');
  const [mvtRemarque, setMvtRemarque] = useState<string>('');
  const [mvtError, setMvtError] = useState<string | null>(null);

  // Confirmation intégrée de suppression (zéro window.confirm)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Modale Commande WhatsApp
  const [showCommandeModal, setShowCommandeModal] = useState<boolean>(false);
  const [commandeQuantiteInput, setCommandeQuantiteInput] = useState<string>('100');
  const [commandeFournisseurTel, setCommandeFournisseurTel] = useState<string>('');
  const [copiedSuccess, setCopiedSuccess] = useState<boolean>(false);
  const [commandeError, setCommandeError] = useState<string | null>(null);
  const [commandeInfo, setCommandeInfo] = useState<string | null>(null);

  // Filtre historique & retours utilisateur intégrés
  const [historyFilter, setHistoryFilter] = useState<GazoilHistoryFilter>('tous');
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [lastLocalRefreshAt, setLastLocalRefreshAt] = useState<string>(() =>
    formatTimeHHMMSS(new Date())
  );
  const [isSyncingCloud, setIsSyncingCloud] = useState<boolean>(false);

  const showBanner = (type: 'success' | 'error', text: string) => {
    setStatusBanner({ type, text });
    setTimeout(() => {
      setStatusBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  // Fermer automatiquement la modale Stock Initial si les données existantes sont chargées
  useEffect(() => {
    if (gazoilStatus.initialSet) {
      setShowInitialStockModal(false);
      setConfirmEditInitial(false);
      setInitialStockError(null);
    }
  }, [gazoilStatus.initialSet]);

  useEffect(() => {
    setSeuilInput(String(gazoilStatus.seuilAlerte ?? 20));
  }, [gazoilStatus.seuilAlerte]);

  const suggestionsEngins = [
    'Tracteur 1',
    'Tracteur 2',
    'Pompe irrigation',
    'Groupe électrogène',
    'Pulvérisateur',
    'Camionnette',
  ];

  const parsedCommandeQty = useMemo(() => {
    const raw = parseFloat(commandeQuantiteInput.replace(',', '.'));
    if (!Number.isFinite(raw)) return 0;
    return Math.round(raw * 100) / 100;
  }, [commandeQuantiteInput]);

  const isCommandeQtyValid = parsedCommandeQty > 0;
  const todayIso = getTodayIsoDate();
  const todayFormatted = formatDateJJMM(todayIso);
  const formattedWhatsAppMessage = `Commande D2\nDATE : ${todayFormatted}\n${
    isCommandeQtyValid ? formatLitres(parsedCommandeQty) : '0'
  } L Gazoil\nAujourd'hui`;

  const whatsappUrl = useMemo(() => {
    let cleanTel = commandeFournisseurTel.replace(/[^0-9+]/g, '');
    if (cleanTel.startsWith('0')) {
      cleanTel = '212' + cleanTel.substring(1);
    }
    if (cleanTel.startsWith('+')) {
      cleanTel = cleanTel.substring(1);
    }
    const encodedText = encodeURIComponent(formattedWhatsAppMessage);
    return cleanTel
      ? `https://wa.me/${cleanTel}?text=${encodedText}`
      : `https://wa.me/?text=${encodedText}`;
  }, [commandeFournisseurTel, formattedWhatsAppMessage]);

  const isStockNegatif = Boolean(gazoilStatus.isStockNegatif || gazoilStatus.stockActuel < 0);

  // Stock disponible de référence pour la modale de mouvement (en tenant compte de l'édition)
  const availableStockForModal = useMemo(() => {
    if (!editingMouvement) return Math.round(gazoilStatus.stockActuel * 100) / 100;
    const oldDelta =
      editingMouvement.type === 'entree'
        ? Number(editingMouvement.quantite) || 0
        : -(Number(editingMouvement.quantite) || 0);
    return Math.round((gazoilStatus.stockActuel - oldDelta) * 100) / 100;
  }, [editingMouvement, gazoilStatus.stockActuel]);

  // Tri strict (date DESC, timestamp DESC) + filtre
  const filteredMouvements = useMemo(
    () => filterAndSortGazoilMouvements(mouvements, historyFilter),
    [mouvements, historyFilter]
  );

  // Actualisation locale + synchronisation bidirectionnelle Supabase
  const handleRefreshLocal = async () => {
    onRefreshLocal?.();
    setLastLocalRefreshAt(formatTimeHHMMSS(new Date()));

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      showBanner(
        'error',
        `Hors connexion : ${mouvements.length} mouvement(s) conservé(s) localement.`
      );
      return;
    }

    if (!onSyncCloud) {
      showBanner(
        'success',
        `Données locales actualisées (${mouvements.length} mouvement${mouvements.length > 1 ? 's' : ''}).`
      );
      return;
    }

    setIsSyncingCloud(true);
    try {
      const report = await onSyncCloud();
      onRefreshLocal?.();
      setLastLocalRefreshAt(formatTimeHHMMSS(new Date()));

      const gazoilErr = report?.errors?.find(
        (e) =>
          e.module.includes('gazoil') ||
          e.module === 'supabase' ||
          e.module === 'auth'
      );
      const pendingAfter = report?.pendingCounts?.gazoil ?? pendingGazoilCount;

      if (gazoilErr) {
        showBanner('error', `Synchro Supabase impossible : ${gazoilErr.error}`);
      } else if (pendingAfter > 0) {
        showBanner(
          'error',
          `${pendingAfter} opération(s) Gazoil encore en attente d’envoi vers Supabase.`
        );
      } else {
        showBanner('success', 'Données Gazoil synchronisées avec Supabase.');
      }
    } catch {
      showBanner('error', 'Échec de synchronisation Gazoil avec Supabase.');
    } finally {
      setIsSyncingCloud(false);
    }
  };

  // Validation Stock Initial + Seuil d'alerte
  const handleSaveInitialStock = () => {
    setInitialStockError(null);
    const val = parseFloat(initialStockInput.replace(',', '.'));
    if (isNaN(val) || val < 0) {
      setInitialStockError('Veuillez saisir un stock initial valide (nombre ≥ 0, ex : 150).');
      return;
    }

    const seuilVal = parseFloat(seuilInput.replace(',', '.'));
    if (onSetSeuilAlerte && (isNaN(seuilVal) || seuilVal < 0)) {
      setInitialStockError("Veuillez saisir un seuil d'alerte valide (nombre ≥ 0, ex : 20).");
      return;
    }

    if (gazoilStatus.initialSet && !confirmEditInitial) {
      setConfirmEditInitial(true);
      return;
    }

    storage.requestBrowserNotificationPermission();
    onSetStockInitial(Math.round(val * 100) / 100);
    if (onSetSeuilAlerte && !isNaN(seuilVal)) {
      onSetSeuilAlerte(Math.round(seuilVal * 100) / 100);
    }
    setShowInitialStockModal(false);
    setConfirmEditInitial(false);
    setInitialStockError(null);
    showBanner('success', `Stock initial enregistré à ${formatLitres(val)} L.`);
  };

  const openAddMouvementModal = (type: GazoilMouvementType) => {
    setEditingMouvement(null);
    setModalMouvementType(type);
    setMvtDate(getTodayIsoDate());
    setMvtQuantite('');
    setMvtEngin('');
    setMvtRemarque('');
    setMvtError(null);
  };

  const openEditMouvementModal = (mvt: GazoilMouvement) => {
    setEditingMouvement(mvt);
    setModalMouvementType(mvt.type);
    setMvtDate(mvt.date || getTodayIsoDate());
    setMvtQuantite(String(mvt.quantite));
    setMvtEngin(mvt.engin_ou_tache || '');
    setMvtRemarque(mvt.remarque || '');
    setMvtError(null);
    setConfirmDeleteId(null);
  };

  // Soumission ajout ou modification mouvement
  const handleSubmitMouvement = (e: React.FormEvent) => {
    e.preventDefault();
    setMvtError(null);

    if (!modalMouvementType) return;

    const cleanDate = String(mvtDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      setMvtError('Veuillez saisir une date valide.');
      return;
    }

    const rawQty = parseFloat(mvtQuantite.replace(',', '.'));
    const qty = Math.round(rawQty * 100) / 100;
    if (isNaN(qty) || qty <= 0) {
      setMvtError('Veuillez saisir une quantité strictement supérieure à 0 L.');
      return;
    }

    if (modalMouvementType === 'sortie' && qty > availableStockForModal) {
      setMvtError(
        `Impossible : la sortie demandée (${formatLitres(qty)} L) dépasse le stock disponible (${formatLitres(availableStockForModal)} L).`
      );
      return;
    }

    if (editingMouvement) {
      if (!onUpdateMouvement) {
        setMvtError('La modification locale n’est pas disponible.');
        return;
      }
      const res = onUpdateMouvement(editingMouvement.id, {
        type: modalMouvementType,
        date: cleanDate,
        quantite: qty,
        engin_ou_tache: modalMouvementType === 'sortie' ? mvtEngin : undefined,
        remarque: mvtRemarque,
      });
      if (!res.success) {
        setMvtError(res.error || 'Erreur lors de la modification du mouvement.');
        return;
      }
      showBanner('success', `Mouvement modifié (${formatLitres(qty)} L).`);
    } else {
      const res = onAddMouvement({
        type: modalMouvementType,
        date: cleanDate,
        quantite: qty,
        engin_ou_tache: modalMouvementType === 'sortie' ? mvtEngin : undefined,
        remarque: mvtRemarque,
      });
      if (!res.success) {
        setMvtError(res.error || "Erreur lors de l'enregistrement.");
        return;
      }
      showBanner(
        'success',
        `${modalMouvementType === 'entree' ? 'Entrée' : 'Sortie'} de ${formatLitres(qty)} L enregistrée.`
      );
    }

    setModalMouvementType(null);
    setEditingMouvement(null);
    setMvtQuantite('');
    setMvtEngin('');
    setMvtRemarque('');
    setMvtError(null);
  };

  // Copier le message WhatsApp avec repli textarea (sans alert)
  const handleCopyMessage = async () => {
    setCommandeError(null);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(formattedWhatsAppMessage);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = formattedWhatsAppMessage;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (!ok) throw new Error('copy_failed');
      }
      setCopiedSuccess(true);
      setCommandeInfo('Message copié dans le presse-papiers.');
      setTimeout(() => setCopiedSuccess(false), 2500);
    } catch {
      try {
        const textArea = document.createElement('textarea');
        textArea.value = formattedWhatsAppMessage;
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (ok) {
          setCopiedSuccess(true);
          setCommandeInfo('Message copié dans le presse-papiers.');
          setTimeout(() => setCopiedSuccess(false), 2500);
          return;
        }
      } catch {
        // Ignorer et afficher conseil de sélection manuelle
      }
      setCommandeError(
        'Copie automatique bloquée par le navigateur : maintenez appuyé sur le message ci-dessus pour le copier manuellement.'
      );
    }
  };

  // Partage natif de repli (Web Share API sur mobile)
  const handleShareFallback = async () => {
    setCommandeError(null);
    if (!isCommandeQtyValid) {
      setCommandeError('La quantité à commander doit être strictement supérieure à 0 L.');
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Commande Gazoil D2',
          text: formattedWhatsAppMessage,
        });
        setCommandeInfo('Message partagé.');
        return;
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
    await handleCopyMessage();
  };

  // Valider la commande lancée (refus strict si <= 0)
  const handleConfirmCommandeLancee = () => {
    setCommandeError(null);
    if (!isCommandeQtyValid) {
      setCommandeError('La quantité à commander doit être strictement supérieure à 0 L.');
      return;
    }
    const res = onLancerCommande(parsedCommandeQty, todayFormatted, commandeFournisseurTel);
    if (res && typeof res === 'object' && 'success' in res && !res.success) {
      setCommandeError(res.error || 'Quantité de commande invalide.');
      return;
    }
    setShowCommandeModal(false);
    setCommandeError(null);
    setCommandeInfo(null);
    showBanner('success', `Commande de ${formatLitres(parsedCommandeQty)} L enregistrée.`);
  };

  // Export Excel sécurisé (Blob + <a download> + gestion explicite des erreurs)
  const handleExportExcel = () => {
    const result = exportGazoilToExcel({
      companyName,
      gazoilStatus,
      allMouvements: mouvements,
      historyFilter,
      todayIso: getTodayIsoDate(),
    });
    if (result.success) {
      showBanner(
        'success',
        `Fichier "${result.fileName}" exporté (${result.exportedRowsCount ?? 0} mouvement(s)).`
      );
    } else {
      showBanner('error', result.error || "Impossible d'exporter le fichier Excel.");
    }
  };

  return (
    <div className="space-y-3 pb-24">
      {/* BARRE D'ÉTAT LOCALE + SYNCHRO SUPABASE + BOUTON ACTUALISER */}
      <div className="bg-white border border-slate-200 rounded-2xl px-3 py-2 shadow-2xs flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-black text-slate-800 truncate">
            Données : {mouvements.length} mouvement{mouvements.length > 1 ? 's' : ''}
            {pendingGazoilCount > 0 && (
              <span className="ml-1.5 text-amber-700 font-bold">
                • {pendingGazoilCount} en attente de synchro
              </span>
            )}
          </div>
          <div className="text-[10px] text-slate-500 truncate">
            {gazoilSyncError ? (
              <span className="text-rose-700 font-bold">{gazoilSyncError}</span>
            ) : (
              `Actualisé à ${lastLocalRefreshAt} • Stockage local conservé`
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={handleRefreshLocal}
          disabled={isSyncingCloud}
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-black text-[11px] transition active:scale-95 cursor-pointer"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 text-emerald-400 ${isSyncingCloud ? 'animate-spin' : ''}`}
          />
          <span>{isSyncingCloud ? 'Synchro...' : 'Actualiser'}</span>
        </button>
      </div>

      {/* RETOUR EXPLICITE DES ACTIONS (SUCCÈS / ERREUR) */}
      {statusBanner && (
        <div
          className={`p-3 rounded-2xl border text-xs font-bold flex items-center justify-between gap-2 ${
            statusBanner.type === 'error'
              ? 'bg-rose-50 border-rose-300 text-rose-900'
              : 'bg-emerald-50 border-emerald-300 text-emerald-900'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {statusBanner.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span>{statusBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-1 text-slate-500 hover:text-slate-800 shrink-0"
            aria-label="Fermer le message"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ALERTE ANOMALIE STOCK NÉGATIF (NE JAMAIS MASQUER) */}
      {isStockNegatif && (
        <div className="bg-rose-700 text-white p-3.5 rounded-2xl shadow-md border-2 border-rose-400 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-6 h-6 text-yellow-300 shrink-0" />
            <div>
              <div className="font-black text-sm tracking-wide">
                Anomalie détectée : stock gazoil négatif ({formatLitres(gazoilStatus.stockActuel)} L)
              </div>
              <div className="text-xs text-rose-100">
                Les sorties ({formatLitres(gazoilStatus.totalSorties)} L) dépassent le stock initial +
                entrées ({formatLitres(gazoilStatus.stockInitial + gazoilStatus.totalEntrees)} L).
                Vérifiez l’historique ou le stock initial.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ALERTE STOCK INITIAL NON CONFIGURÉ SI FERMÉE TEMPORAIREMENT */}
      {!isReadOnly && !gazoilStatus.initialSet && !showInitialStockModal && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 p-3 rounded-2xl flex items-center justify-between gap-2">
          <div className="text-xs font-semibold">
            Stock initial non encore défini pour le calcul du stock.
          </div>
          <button
            type="button"
            onClick={() => {
              setInitialStockInput(
                gazoilStatus.stockInitial > 0 ? String(gazoilStatus.stockInitial) : ''
              );
              setInitialStockError(null);
              setShowInitialStockModal(true);
            }}
            className="bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs px-3 py-1.5 rounded-xl shrink-0 cursor-pointer"
          >
            Définir
          </button>
        </div>
      )}

      {/* BANNIÈRE ROUGE D'ALERTE : STOCK BAS */}
      {gazoilStatus.isStockBas && !isStockNegatif && (
        <div className="bg-red-600 text-white p-3.5 rounded-2xl shadow-md border-2 border-red-500 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-6 h-6 text-yellow-300 shrink-0" />
            <div>
              <div className="font-black text-sm tracking-wide">
                Stock gazoil bas : {formatLitres(gazoilStatus.stockActuel)} L
              </div>
              <div className="text-xs text-red-100">
                Seuil d'alerte configuré à {formatLitres(gazoilStatus.seuilAlerte)} L
              </div>
            </div>
          </div>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => {
                setCommandeError(null);
                setCommandeInfo(null);
                setShowCommandeModal(true);
              }}
              className="bg-white text-red-700 hover:bg-red-50 font-black text-xs px-3 py-1.5 rounded-xl shadow-xs shrink-0 cursor-pointer transition active:scale-95"
            >
              Commander ➔
            </button>
          )}
        </div>
      )}

      {/* BADGE ORANGE : COMMANDE EN COURS */}
      {gazoilStatus.commandeActive?.active && (
        <div className="bg-amber-500 text-slate-950 p-3 rounded-2xl shadow-sm border border-amber-400 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-slate-950 text-amber-300 flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div>
              <div className="font-black text-xs sm:text-sm">
                Commande en cours : {formatLitres(gazoilStatus.commandeActive.quantite)} L le{' '}
                {gazoilStatus.commandeActive.date}
              </div>
              <div className="text-[11px] text-amber-950 font-medium">
                Se clôturera automatiquement lors de la réception
              </div>
            </div>
          </div>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => {
                onCloturerCommande();
                showBanner('success', 'Commande marquée comme reçue.');
              }}
              className="bg-slate-950 hover:bg-slate-900 text-white font-bold text-xs px-2.5 py-1.5 rounded-xl shrink-0 transition active:scale-95 cursor-pointer"
              title="Marquer comme reçue"
            >
              Reçue ✓
            </button>
          )}
        </div>
      )}

      {/* CARTE PRINCIPALE : STOCK ACTUEL EN GROS */}
      <div className="bg-linear-to-br from-slate-900 via-slate-850 to-slate-800 text-white rounded-3xl p-5 shadow-xl border border-slate-700 relative overflow-hidden">
        <div className="absolute -right-6 -bottom-6 opacity-10 pointer-events-none">
          <Fuel className="w-40 h-40 text-emerald-400" />
        </div>

        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className="w-3 h-3 rounded-full bg-emerald-400" />
            <span className="text-xs font-black uppercase tracking-wider text-emerald-300">
              Suivi Gazoil • Lahcen Pointeur
            </span>
          </div>

          {!isReadOnly && (
            <button
              type="button"
              onClick={() => {
                setInitialStockInput(String(gazoilStatus.stockInitial));
                setSeuilInput(String(gazoilStatus.seuilAlerte ?? 20));
                setConfirmEditInitial(false);
                setInitialStockError(null);
                setShowInitialStockModal(true);
              }}
              className="text-[11px] font-bold text-slate-300 hover:text-white bg-slate-800/80 hover:bg-slate-700 px-2.5 py-1 rounded-lg border border-slate-600 transition flex items-center gap-1 cursor-pointer"
              title="Modifier le stock initial et le seuil"
            >
              <Settings className="w-3 h-3" />
              Stock initial
            </button>
          )}
        </div>

        <div className="py-2 text-center">
          <div className="text-[11px] font-medium text-slate-400 uppercase tracking-widest">
            Stock Disponible Actuel
          </div>
          <div className="flex items-baseline justify-center gap-2 mt-1">
            <span
              className={`text-5xl sm:text-6xl font-black tracking-tight ${
                gazoilStatus.isStockBas || isStockNegatif ? 'text-red-400' : 'text-emerald-400'
              }`}
            >
              {formatLitres(gazoilStatus.stockActuel)}
            </span>
            <span className="text-2xl font-bold text-slate-300">Litres</span>
          </div>
          <div className="text-[10px] text-slate-400 mt-1">
            Seuil d’alerte : {formatLitres(gazoilStatus.seuilAlerte)} L
          </div>
        </div>

        {/* DÉCOMPOSITION : INITIAL + ENTRÉES - SORTIES */}
        <div className="mt-3 pt-3 border-t border-slate-700/60 grid grid-cols-3 gap-2 text-center text-xs">
          <div className="bg-slate-800/60 rounded-xl p-2">
            <div className="text-[10px] text-slate-400 uppercase font-semibold">Initial</div>
            <div className="font-bold text-slate-200 mt-0.5">
              {formatLitres(gazoilStatus.stockInitial)} L
            </div>
          </div>
          <div className="bg-slate-800/60 rounded-xl p-2">
            <div className="text-[10px] text-emerald-400 uppercase font-semibold">+ Entrées</div>
            <div className="font-bold text-emerald-400 mt-0.5">
              +{formatLitres(gazoilStatus.totalEntrees)} L
            </div>
          </div>
          <div className="bg-slate-800/60 rounded-xl p-2">
            <div className="text-[10px] text-rose-400 uppercase font-semibold">− Sorties</div>
            <div className="font-bold text-rose-400 mt-0.5">
              -{formatLitres(gazoilStatus.totalSorties)} L
            </div>
          </div>
        </div>
      </div>

      {/* BOUTONS D'ACTIONS PRINCIPALES */}
      {!isReadOnly && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => openAddMouvementModal('entree')}
              className="bg-emerald-600 hover:bg-emerald-700 text-white p-3.5 rounded-2xl shadow-sm flex items-center justify-center gap-2 font-black text-sm transition active:scale-95 cursor-pointer"
            >
              <PlusCircle className="w-5 h-5 text-emerald-200" />
              <span>+ Entrée (Achat)</span>
            </button>

            <button
              type="button"
              onClick={() => openAddMouvementModal('sortie')}
              className="bg-rose-600 hover:bg-rose-700 text-white p-3.5 rounded-2xl shadow-sm flex items-center justify-center gap-2 font-black text-sm transition active:scale-95 cursor-pointer"
            >
              <MinusCircle className="w-5 h-5 text-rose-200" />
              <span>− Sortie (Engin)</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setCommandeError(null);
              setCommandeInfo(null);
              setShowCommandeModal(true);
            }}
            className="w-full bg-linear-to-r from-[#075E54] to-[#128C7E] hover:from-[#128C7E] hover:to-[#075E54] active:scale-[0.99] text-white p-3.5 rounded-2xl shadow-md flex items-center justify-between transition cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                <MessageSquare className="w-5 h-5 text-[#25D366]" />
              </div>
              <div className="text-left">
                <div className="font-black text-sm flex items-center gap-1.5">
                  <span>Commande gazoil</span>
                  <span className="bg-[#25D366] text-slate-950 text-[10px] px-1.5 py-0.5 rounded-md font-bold uppercase">
                    WhatsApp
                  </span>
                </div>
                <div className="text-[11px] text-emerald-100">
                  Message D2 prêt à l'envoi • Par défaut 100 L
                </div>
              </div>
            </div>
            <div className="bg-white text-emerald-950 font-black text-xs px-3 py-2 rounded-xl shrink-0 shadow-2xs">
              Commander ➔
            </div>
          </button>
        </>
      )}

      {/* HISTORIQUE DES MOUVEMENTS */}
      <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="text-sm font-black text-slate-800">Historique des Mouvements</h3>
            <p className="text-[11px] text-slate-500">
              Trié par date décroissante puis plus récent
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleExportExcel}
              className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold px-3 py-1.5 rounded-xl shadow-2xs transition active:scale-95 cursor-pointer"
              title="Exporter le suivi gazoil en Excel"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>Exporter</span>
            </button>

            <div className="flex items-center bg-slate-100 p-0.5 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setHistoryFilter('tous')}
                className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                  historyFilter === 'tous' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                }`}
              >
                Tous ({mouvements.length})
              </button>
              <button
                type="button"
                onClick={() => setHistoryFilter('entree')}
                className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                  historyFilter === 'entree'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'text-slate-500'
                }`}
              >
                Entrées
              </button>
              <button
                type="button"
                onClick={() => setHistoryFilter('sortie')}
                className={`px-2 py-1 rounded-lg transition cursor-pointer ${
                  historyFilter === 'sortie'
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : 'text-slate-500'
                }`}
              >
                Sorties
              </button>
            </div>
          </div>
        </div>

        {filteredMouvements.length === 0 ? (
          <div className="text-center py-8 text-slate-400">
            <Fuel className="w-10 h-10 mx-auto mb-2 text-slate-300" />
            <p className="text-xs font-medium">Aucun mouvement pour ce filtre.</p>
            <p className="text-[11px] text-slate-400 mt-1">
              Utilisez les boutons ci-dessus pour ajouter des entrées ou des sorties.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto pr-1">
            {filteredMouvements.map((mvt) => {
              const isConfirmingDelete = confirmDeleteId === mvt.id;
              return (
                <div
                  key={mvt.id}
                  className="py-2.5 px-1.5 hover:bg-slate-50/80 rounded-xl transition space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 font-black text-xs ${
                          mvt.type === 'entree'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : 'bg-rose-100 text-rose-800 border border-rose-300'
                        }`}
                      >
                        {mvt.type === 'entree' ? (
                          <Truck className="w-4 h-4 text-emerald-700" />
                        ) : (
                          <Tractor className="w-4 h-4 text-rose-700" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-black text-slate-800">
                            {mvt.type === 'entree'
                              ? 'Entrée / Livraison'
                              : 'Sortie / Consommation'}
                          </span>
                          <span className="text-[10px] text-slate-500 font-semibold">
                            {formatDateJJMM(mvt.date)}
                          </span>
                        </div>

                        <div className="text-[11px] text-slate-600 truncate flex items-center gap-1.5 mt-0.5">
                          {mvt.engin_ou_tache && (
                            <span className="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-semibold text-[10px]">
                              {mvt.engin_ou_tache}
                            </span>
                          )}
                          {mvt.remarque && (
                            <span className="text-slate-500 italic">"{mvt.remarque}"</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div
                        className={`text-sm font-black mr-1 ${
                          mvt.type === 'entree' ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {mvt.type === 'entree'
                          ? `+${formatLitres(mvt.quantite)} L`
                          : `-${formatLitres(mvt.quantite)} L`}
                      </div>

                      {!isReadOnly && (
                        <>
                          {onUpdateMouvement && (
                            <button
                              type="button"
                              onClick={() => openEditMouvementModal(mvt)}
                              className="p-1.5 text-slate-400 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg transition cursor-pointer"
                              title="Modifier ce mouvement"
                              aria-label="Modifier ce mouvement"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmDeleteId(isConfirmingDelete ? null : mvt.id)
                            }
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                            title="Supprimer ce mouvement"
                            aria-label="Supprimer ce mouvement"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* CONFIRMATION INTÉGRÉE DE SUPPRESSION (SANS window.confirm) */}
                  {!isReadOnly && isConfirmingDelete && (
                    <div className="bg-rose-50 border border-rose-200 rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <span className="text-rose-900 font-semibold">
                        Supprimer {formatLitres(mvt.quantite)} L du {formatDateJJMM(mvt.date)} ? Le
                        stock sera recalculé.
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-bold hover:bg-slate-100 cursor-pointer"
                        >
                          Annuler
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteMouvement(mvt.id);
                            setConfirmDeleteId(null);
                            showBanner(
                              'success',
                              `Mouvement de ${formatLitres(mvt.quantite)} L supprimé et stock recalculé.`
                            );
                          }}
                          className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-black hover:bg-rose-700 cursor-pointer"
                        >
                          Confirmer
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* MODALE 1 : CONFIGURATION DU STOCK INITIAL & SEUIL D'ALERTE */}
      {/* ========================================================================= */}
      {!isReadOnly && showInitialStockModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center">
                  <Fuel className="w-5 h-5 text-emerald-700" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-800">Stock Initial (L)</h3>
                  <p className="text-xs text-slate-500">Point de départ de la jauge</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowInitialStockModal(false);
                  setConfirmEditInitial(false);
                  setInitialStockError(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600 mb-3 leading-relaxed">
              {gazoilStatus.initialSet
                ? 'Vous modifiez la valeur de base du stock initial. Le stock actuel sera recalculé selon : Stock initial + Entrées − Sorties.'
                : 'Indiquez la quantité de gazoil actuellement présente dans vos cuves ou fûts.'}
            </p>

            {initialStockError && (
              <div className="bg-rose-50 border border-rose-300 text-rose-900 p-2.5 rounded-xl text-xs font-semibold mb-3">
                {initialStockError}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Quantité de gazoil en Litres
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={initialStockInput}
                    onChange={(e) => {
                      setInitialStockError(null);
                      setInitialStockInput(e.target.value);
                    }}
                    placeholder="Ex : 150"
                    className="w-full text-2xl font-black text-center py-3 bg-slate-50 border-2 border-slate-300 rounded-2xl focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-500/20 outline-none transition"
                  />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                    Litres
                  </span>
                </div>
              </div>

              {onSetSeuilAlerte && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Seuil d'alerte stock bas (L)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={seuilInput}
                    onChange={(e) => {
                      setInitialStockError(null);
                      setSeuilInput(e.target.value);
                    }}
                    className="w-full text-sm font-bold p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:border-emerald-600 focus:bg-white outline-none"
                  />
                </div>
              )}

              {confirmEditInitial && (
                <div className="bg-amber-50 border border-amber-300 p-3 rounded-xl text-xs text-amber-900 font-medium">
                  ⚠️ <strong>Confirmation demandée :</strong> Êtes-vous sûr de vouloir remplacer le
                  stock initial par <strong>{initialStockInput} L</strong> ?
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowInitialStockModal(false);
                    setConfirmEditInitial(false);
                    setInitialStockError(null);
                  }}
                  className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-3 rounded-xl transition text-xs cursor-pointer"
                >
                  {gazoilStatus.initialSet ? 'Annuler' : 'Plus tard'}
                </button>

                <button
                  type="button"
                  onClick={handleSaveInitialStock}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-black py-3 rounded-xl shadow-md transition active:scale-95 text-xs cursor-pointer"
                >
                  {confirmEditInitial
                    ? 'Confirmer'
                    : gazoilStatus.initialSet
                    ? 'Modifier le stock'
                    : 'Enregistrer'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODALE 2 : AJOUT OU MODIFICATION D'ENTRÉE / SORTIE */}
      {/* ========================================================================= */}
      {modalMouvementType && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                    modalMouvementType === 'entree'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {modalMouvementType === 'entree' ? (
                    <PlusCircle className="w-5 h-5 text-emerald-700" />
                  ) : (
                    <MinusCircle className="w-5 h-5 text-rose-700" />
                  )}
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-800">
                    {editingMouvement
                      ? modalMouvementType === 'entree'
                        ? 'Modifier Entrée Gazoil'
                        : 'Modifier Sortie Gazoil'
                      : modalMouvementType === 'entree'
                      ? 'Nouvelle Entrée Gazoil'
                      : 'Nouvelle Sortie Gazoil'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {modalMouvementType === 'entree'
                      ? 'Achat, livraison cuve ou fût'
                      : 'Consommation engins ou pompes'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModalMouvementType(null);
                  setEditingMouvement(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {mvtError && (
              <div className="bg-rose-50 border border-rose-300 text-rose-900 p-3 rounded-xl text-xs font-semibold mb-3">
                {mvtError}
              </div>
            )}

            <form onSubmit={handleSubmitMouvement} className="space-y-3">
              {editingMouvement && (
                <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setMvtError(null);
                      setModalMouvementType('entree');
                    }}
                    className={`py-1.5 rounded-lg transition cursor-pointer ${
                      modalMouvementType === 'entree'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    Entrée
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMvtError(null);
                      setModalMouvementType('sortie');
                    }}
                    className={`py-1.5 rounded-lg transition cursor-pointer ${
                      modalMouvementType === 'sortie'
                        ? 'bg-rose-600 text-white'
                        : 'text-slate-600'
                    }`}
                  >
                    Sortie
                  </button>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  value={mvtDate}
                  onChange={(e) => setMvtDate(e.target.value)}
                  required
                  className="w-full text-sm font-semibold p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:border-emerald-600 focus:bg-white outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-slate-700">Quantité en Litres</label>
                  {modalMouvementType === 'sortie' && (
                    <span className="text-[11px] font-bold text-slate-500">
                      Dispo :{' '}
                      <span
                        className={
                          availableStockForModal < 0 ? 'text-rose-700' : 'text-emerald-700'
                        }
                      >
                        {formatLitres(availableStockForModal)} L
                      </span>
                    </span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    value={mvtQuantite}
                    onChange={(e) => {
                      setMvtError(null);
                      setMvtQuantite(e.target.value);
                    }}
                    placeholder="Ex: 50"
                    required
                    autoFocus
                    className="w-full text-2xl font-black text-center py-2.5 bg-slate-50 border-2 border-slate-300 rounded-xl focus:border-emerald-600 focus:bg-white outline-none"
                  />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                    Litres
                  </span>
                </div>
              </div>

              {modalMouvementType === 'sortie' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Engin ou Matériel (optionnel)
                  </label>
                  <input
                    type="text"
                    value={mvtEngin}
                    onChange={(e) => setMvtEngin(e.target.value)}
                    placeholder="Ex: Tracteur 1, Pompe irrigation..."
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:border-emerald-600 focus:bg-white outline-none"
                  />
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {suggestionsEngins.map((sug) => (
                      <button
                        key={sug}
                        type="button"
                        onClick={() => setMvtEngin(sug)}
                        className={`text-[10px] px-2 py-0.5 rounded-lg border transition cursor-pointer ${
                          mvtEngin === sug
                            ? 'bg-rose-100 border-rose-300 text-rose-800 font-bold'
                            : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {sug}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Remarque / N° Bon (optionnel)
                </label>
                <input
                  type="text"
                  value={mvtRemarque}
                  onChange={(e) => setMvtRemarque(e.target.value)}
                  placeholder={
                    modalMouvementType === 'entree'
                      ? 'Ex: Bon Afriquia #402, citerne...'
                      : 'Ex: Plein pour labour parcelle 3...'
                  }
                  className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:border-emerald-600 focus:bg-white outline-none"
                />
              </div>

              {!editingMouvement &&
                modalMouvementType === 'entree' &&
                gazoilStatus.commandeActive?.active && (
                  <div className="bg-emerald-50 border border-emerald-200 p-2.5 rounded-xl text-[11px] text-emerald-900">
                    ℹ️ L'enregistrement de cette entrée marquera automatiquement la commande en
                    cours comme <strong>reçue</strong>.
                  </div>
                )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalMouvementType(null);
                    setEditingMouvement(null);
                  }}
                  className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-2.5 rounded-xl transition text-xs cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className={`flex-1 text-white font-black py-2.5 rounded-xl shadow-md transition active:scale-95 text-xs cursor-pointer ${
                    modalMouvementType === 'entree'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-rose-600 hover:bg-rose-700'
                  }`}
                >
                  {editingMouvement
                    ? 'Enregistrer modification'
                    : modalMouvementType === 'entree'
                    ? 'Ajouter entrée'
                    : 'Enregistrer sortie'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODALE 3 : COMMANDE GAZOIL (WHATSAPP D2) */}
      {/* ========================================================================= */}
      {showCommandeModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center">
                  <MessageSquare className="w-5 h-5 text-[#25D366]" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-800">Commande Gazoil</h3>
                  <p className="text-xs text-slate-500">Envoi WhatsApp au fournisseur</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCommandeModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {commandeError && (
              <div className="bg-rose-50 border border-rose-300 text-rose-900 p-2.5 rounded-xl text-xs font-semibold mb-3">
                {commandeError}
              </div>
            )}
            {commandeInfo && !commandeError && (
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 p-2.5 rounded-xl text-xs font-semibold mb-3">
                {commandeInfo}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Quantité à commander (L)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={commandeQuantiteInput}
                    onChange={(e) => {
                      setCommandeError(null);
                      setCommandeQuantiteInput(e.target.value);
                    }}
                    className={`w-full text-xl font-black text-center py-2 bg-slate-50 border rounded-xl outline-none ${
                      isCommandeQtyValid
                        ? 'border-slate-300 focus:border-emerald-600 focus:bg-white'
                        : 'border-rose-400 bg-rose-50'
                    }`}
                  />
                  <div className="flex gap-1">
                    {[50, 100, 200].map((quick) => (
                      <button
                        key={quick}
                        type="button"
                        onClick={() => {
                          setCommandeError(null);
                          setCommandeQuantiteInput(String(quick));
                        }}
                        className={`text-xs px-2.5 py-2 rounded-xl font-bold border transition cursor-pointer ${
                          parsedCommandeQty === quick
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'
                        }`}
                      >
                        {quick}L
                      </button>
                    ))}
                  </div>
                </div>
                {!isCommandeQtyValid && (
                  <p className="text-[11px] font-bold text-rose-600 mt-1">
                    Quantité invalide : saisissez un nombre strictement supérieur à 0 L.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Téléphone du Fournisseur (optionnel)
                </label>
                <input
                  type="tel"
                  value={commandeFournisseurTel}
                  onChange={(e) => setCommandeFournisseurTel(e.target.value)}
                  placeholder="Ex : 0612345678 (laisser vide pour choisir contact)"
                  className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:border-emerald-600 focus:bg-white outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    Message généré pour WhatsApp
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyMessage}
                    className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 flex items-center gap-1 cursor-pointer"
                  >
                    {copiedSuccess ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Copié !</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copier</span>
                      </>
                    )}
                  </button>
                </div>
                <div className="bg-slate-900 text-emerald-300 p-3 rounded-xl font-mono text-xs whitespace-pre-line border border-slate-700 select-all">
                  {formattedWhatsAppMessage}
                </div>
              </div>

              {/* LIEN DIRECT WHATSAPP + SOLUTIONS DE REPLI */}
              <div className="pt-1 space-y-2">
                {isCommandeQtyValid ? (
                  <a
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() =>
                      setCommandeInfo(
                        'Lien WhatsApp ouvert. Si WhatsApp ne s’ouvre pas dans cet aperçu, utilisez Partager ou Copier.'
                      )
                    }
                    className="w-full bg-[#25D366] hover:bg-[#1ebd5a] active:scale-[0.99] text-slate-950 font-black py-3 rounded-xl shadow-md flex items-center justify-center gap-2 text-sm transition cursor-pointer"
                  >
                    <MessageSquare className="w-5 h-5" />
                    <span>Envoyer via WhatsApp</span>
                    <ExternalLink className="w-4 h-4 opacity-70" />
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setCommandeError(
                        'La quantité à commander doit être strictement supérieure à 0 L.'
                      )
                    }
                    className="w-full bg-slate-200 text-slate-500 font-black py-3 rounded-xl flex items-center justify-center gap-2 text-sm cursor-not-allowed"
                  >
                    <MessageSquare className="w-5 h-5" />
                    <span>Envoyer via WhatsApp</span>
                  </button>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleShareFallback}
                    className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Partager</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyMessage}
                    className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copier texte</span>
                  </button>
                </div>

                <div className="bg-amber-50 border border-amber-200 p-3 rounded-2xl text-center space-y-2">
                  <div className="text-xs font-semibold text-amber-950">
                    Avez-vous envoyé la commande au fournisseur ?
                  </div>
                  <button
                    type="button"
                    onClick={handleConfirmCommandeLancee}
                    className={`w-full font-black py-2.5 rounded-xl shadow-xs transition active:scale-95 text-xs flex items-center justify-center gap-1.5 ${
                      isCommandeQtyValid
                        ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 cursor-pointer'
                        : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      Marquer "Commande lancée (
                      {isCommandeQtyValid ? formatLitres(parsedCommandeQty) : '0'} L)"
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
