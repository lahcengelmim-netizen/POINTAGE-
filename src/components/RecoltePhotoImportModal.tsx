import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Camera,
  ImagePlus,
  X,
  Trash2,
  Plus,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  ZoomIn,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  FileWarning,
  Save,
  WifiOff,
  Search,
} from 'lucide-react';
import type { Domaine, Ouvrier, RecolteEntry, RecolteOperationType, Serre, UserAccount } from '../types';
import { supabase } from '../services/supabaseClient';
import {
  CompressedNotebookPhoto,
  PhotoImportValidationState,
  buildRecolteEntriesForConfirmation,
  buildValidationStateFromExtraction,
  clearPhotoImportDraft,
  compressNotebookImageFile,
  computePhotosRawFingerprint,
  computeValidationStateContentSignature,
  computeValidationSummary,
  findDuplicatePhotoImport,
  getShortImportHash,
  isSerreCompatibleWithDomaine,
  loadPhotoImportDraft,
  matchSerreFromHint,
  recordPhotoImport,
  savePhotoImportDraft,
} from '../utils/recoltePhotoOcr';

interface RecoltePhotoImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: UserAccount;
  activeOuvriers: Ouvrier[];
  serres: Serre[];
  domaines: Domaine[];
  recoltes: RecolteEntry[];
  selectedDate: string;
  onConfirmSave: (
    entries: Array<{
      id?: string;
      date: string;
      serre_id: string;
      serre_nom: string;
      ouvrier_id: string;
      numero_ouvrier: number;
      nom_ouvrier: string;
      caisses: number;
      notes?: string;
      type_operation?: RecolteOperationType;
      domaine_id?: string | null;
      import_source?: 'manual' | 'photo_ocr';
      import_batch_id?: string;
      photo_content_signature?: string;
      photo_raw_hash?: string;
    }>,
    author: { id: string; nom: string }
  ) => { success: boolean; error?: string; code?: string; count: number; added: RecolteEntry[] };
  onSync?: () => Promise<{
    success: boolean;
    syncedCount: number;
    receivedCount: number;
    error?: string;
    statusCode?: number;
    code?: string;
  }>;
  onImportSuccess?: (summary: { count: number; totalCaisses: number; synced: boolean }) => void;
}

export const RecoltePhotoImportModal: React.FC<RecoltePhotoImportModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  activeOuvriers,
  serres,
  domaines,
  recoltes,
  selectedDate,
  onConfirmSave,
  onSync,
  onImportSuccess,
}) => {
  const companyId = currentUser.company_id;
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const savingLockRef = useRef(false);

  const isAdminUser = currentUser?.role === 'admin';

  const [step, setStep] = useState<'upload' | 'validate'>('upload');
  const [photos, setPhotos] = useState<CompressedNotebookPhoto[]>([]);
  const [rawFilesHash, setRawFilesHash] = useState<string>('');
  const [hintDate, setHintDate] = useState<string>(selectedDate);
  const [hintDomaineId, setHintDomaineId] = useState<string>('ALL');
  const [operationType, setOperationType] = useState<RecolteOperationType>('RECOLTE');

  const [isCompressing, setIsCompressing] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [validationState, setValidationState] = useState<PhotoImportValidationState | null>(null);
  const [savedDraftAvailable, setSavedDraftAvailable] = useState<PhotoImportValidationState | null>(null);
  const [zoomPhotoIndex, setZoomPhotoIndex] = useState<number | null>(null);
  const [workerPickerRowId, setWorkerPickerRowId] = useState<string | null>(null);
  const [workerSearchQuery, setWorkerSearchQuery] = useState('');

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!isOpen || !isAdminUser) return;
    setHintDate(selectedDate);
    setErrorMsg(null);
    const draft = loadPhotoImportDraft(companyId);
    setSavedDraftAvailable(draft);
  }, [isOpen, isAdminUser, companyId, selectedDate]);

  useEffect(() => {
    if (step === 'validate' && validationState && companyId && isAdminUser) {
      savePhotoImportDraft(companyId, validationState);
    }
  }, [step, validationState, companyId, isAdminUser]);

  useEffect(() => {
    let active = true;
    if (photos.length === 0) {
      setRawFilesHash('');
      return;
    }
    computePhotosRawFingerprint(photos).then((fp) => {
      if (active) {
        setRawFilesHash(fp);
      }
    });
    return () => {
      active = false;
    };
  }, [photos]);

  const activeWorkersSorted = useMemo(() => {
    return activeOuvriers
      .filter((w) => w && w.actif !== false)
      .sort((a, b) => a.numero - b.numero);
  }, [activeOuvriers]);

  const activeSerresList = useMemo(() => {
    const active = serres.filter((s) => s.actif !== false);
    return (active.length > 0 ? active : serres).sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }, [serres]);

  // Contrôle complémentaire sur les fichiers photos bruts dès l'étape d'import
  const duplicateRawCheck = useMemo(() => {
    if (!rawFilesHash) return { isDuplicate: false };
    return findDuplicatePhotoImport({
      companyId,
      rawFilesHash,
      existingRecoltes: recoltes,
    });
  }, [companyId, rawFilesHash, recoltes]);

  // Signature métier principale calculée dynamiquement sur le contenu validé
  const currentContentSignature = useMemo(() => {
    if (!validationState) return '';
    return computeValidationStateContentSignature(
      companyId,
      validationState,
      activeWorkersSorted,
      activeSerresList
    );
  }, [companyId, validationState, activeWorkersSorted, activeSerresList]);

  // Contrôle anti-doublon principal (signature métier) + complémentaire (hash brut)
  const validationDuplicateCheck = useMemo(() => {
    if (!validationState || (!currentContentSignature && !validationState.rawFilesHash)) {
      return { isDuplicate: false };
    }
    return findDuplicatePhotoImport({
      companyId,
      contentSignature: currentContentSignature,
      rawFilesHash: validationState.rawFilesHash || validationState.fingerprint || '',
      existingRecoltes: recoltes,
    });
  }, [companyId, validationState, currentContentSignature, recoltes]);

  const summary = useMemo(() => {
    if (!validationState) return null;
    return computeValidationSummary(validationState, activeWorkersSorted, activeSerresList);
  }, [validationState, activeWorkersSorted, activeSerresList]);

  if (!isOpen || !isAdminUser) return null;

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    setIsCompressing(true);
    try {
      const files = Array.from(fileList);
      const remainingSlots = Math.max(0, 10 - photos.length);
      if (files.length > remainingSlots) {
        setErrorMsg(`Maximum 10 photos par importation (${remainingSlots} place(s) restante(s)).`);
      }
      const slice = files.slice(0, remainingSlots);
      const compressed: CompressedNotebookPhoto[] = [];
      for (const file of slice) {
        const result = await compressNotebookImageFile(file);
        compressed.push(result);
      }
      setPhotos((prev) => [...prev, ...compressed]);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors du chargement des images.');
    } finally {
      setIsCompressing(false);
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      if (galleryInputRef.current) galleryInputRef.current.value = '';
    }
  };

  const handleMovePhoto = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= photos.length) return;
    setPhotos((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const handleRemovePhoto = (idx: number) => {
    setPhotos((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleExtractOcr = async () => {
    if (!isAdminUser) {
      setErrorMsg('Accès refusé : cette fonctionnalité est réservée exclusivement à l\'Administrateur.');
      return;
    }
    if (photos.length === 0 || isExtracting) return;
    if (!isOnline) {
      setErrorMsg('Connexion Internet requise pour l\'extraction IA OCR. Une fois extrait, le brouillon reste exploitable hors ligne.');
      return;
    }
    if (duplicateRawCheck.isDuplicate) {
      setErrorMsg('Import bloqué : cette photo de carnet a déjà été importée et enregistrée pour cette entreprise.');
      return;
    }

    setErrorMsg(null);
    setIsExtracting(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token;
      if (!accessToken) {
        throw new Error('Session authentifiée introuvable. Veuillez vous reconnecter.');
      }

      const response = await fetch('/api/recolte/ocr-extract', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'x-company-id': companyId,
        },
        body: JSON.stringify({
          companyId,
          images: photos.map((p, index) => ({
            mimeType: p.mimeType,
            base64: p.base64,
            pageIndex: index,
          })),
          activeWorkers: activeWorkersSorted.map((w) => ({
            id: w.id,
            numero: w.numero,
            nom: w.nom,
          })),
          serres: activeSerresList.map((s) => ({
            id: s.id,
            code: s.code,
            nom: s.nom,
            domaine_id: s.domaine_id || 'dom_d2',
          })),
          domaines: domaines.map((d) => ({ id: d.id, nom: d.nom })),
          hintDate,
          hintDomaineId: hintDomaineId !== 'ALL' ? hintDomaineId : undefined,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success || !payload.extraction) {
        throw new Error(payload.error || `Échec extraction OCR (HTTP ${response.status}).`);
      }

      const computedRawHash = rawFilesHash || (await computePhotosRawFingerprint(photos));
      const fallbackDom =
        hintDomaineId !== 'ALL'
          ? hintDomaineId
          : domaines[0]?.id || 'dom_d2';

      const builtState = buildValidationStateFromExtraction({
        extraction: payload.extraction,
        rawFilesHash: computedRawHash,
        fallbackDate: hintDate,
        fallbackDomaineId: fallbackDom,
        adminUser: { id: currentUser.id, nom: currentUser.nom },
        operationType,
        activeOuvriers: activeWorkersSorted,
        serres: activeSerresList,
        domaines,
      });

      setValidationState(builtState);
      setStep('validate');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de l\'analyse IA du carnet.');
    } finally {
      setIsExtracting(false);
    }
  };

  const handleResumeDraft = () => {
    if (!savedDraftAvailable) return;
    setValidationState(savedDraftAvailable);
    setStep('validate');
    setErrorMsg(null);
  };

  const handleDiscardDraft = () => {
    clearPhotoImportDraft(companyId);
    setSavedDraftAvailable(null);
  };

  const updateValidationField = <K extends keyof PhotoImportValidationState>(
    key: K,
    value: PhotoImportValidationState[K]
  ) => {
    setValidationState((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleChangeDomaineInValidation = (newDomaineId: string) => {
    setValidationState((prev) => {
      if (!prev) return prev;
      const remappedCols = prev.columns.map((col) => {
        const candidate = matchSerreFromHint(col.labelRaw, col.serreNumber, activeSerresList, newDomaineId);
        return {
          ...col,
          serreId: candidate ? candidate.id : '',
        };
      });
      return { ...prev, domaineId: newDomaineId, columns: remappedCols };
    });
  };

  const handleChangeColumnSerre = (columnKey: string, serreId: string) => {
    setValidationState((prev) => {
      if (!prev) return prev;
      const serreObj = activeSerresList.find((s) => s.id === serreId);
      return {
        ...prev,
        columns: prev.columns.map((c) =>
          c.columnKey === columnKey
            ? {
                ...c,
                serreId,
                labelRaw: serreObj ? serreObj.nom : c.labelRaw,
              }
            : c
        ),
      };
    });
  };

  const handleAddSerreColumn = () => {
    setValidationState((prev) => {
      if (!prev) return prev;
      const usedSerreIds = new Set(prev.columns.map((c) => c.serreId));
      const nextSerre =
        activeSerresList.find(
          (s) => (s.domaine_id || 'dom_d2') === prev.domaineId && !usedSerreIds.has(s.id)
        ) || activeSerresList.find((s) => !usedSerreIds.has(s.id)) || activeSerresList[0];

      const newColKey = `col_manual_${Date.now()}`;
      const nextRows = prev.rows.map((r) => ({
        ...r,
        cells: {
          ...r.cells,
          [newColKey]: { caisses: 0, rawText: '', uncertain: false, edited: true },
        },
      }));

      return {
        ...prev,
        columns: [
          ...prev.columns,
          {
            columnKey: newColKey,
            labelRaw: nextSerre?.nom || `Serre ${prev.columns.length + 1}`,
            serreNumber: null,
            serreId: nextSerre?.id || '',
            handwrittenTotal: null,
            totalUncertain: false,
          },
        ],
        rows: nextRows,
      };
    });
  };

  const handleRemoveSerreColumn = (columnKey: string) => {
    setValidationState((prev) => {
      if (!prev || prev.columns.length <= 1) return prev;
      const nextCols = prev.columns.filter((c) => c.columnKey !== columnKey);
      const nextRows = prev.rows.map((r) => {
        const nextCells = { ...r.cells };
        delete nextCells[columnKey];
        return { ...r, cells: nextCells };
      });
      return { ...prev, columns: nextCols, rows: nextRows };
    });
  };

  const handleAssignWorker = (rowId: string, ouvrierId: string) => {
    setValidationState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                ouvrierId,
                matchConfidence: ouvrierId ? 'exact' : 'unknown',
                matchReason: ouvrierId ? 'Sélectionné manuellement' : 'Non associé',
              }
            : r
        ),
      };
    });
    setWorkerPickerRowId(null);
    setWorkerSearchQuery('');
  };

  const handleChangeCellQuantity = (rowId: string, columnKey: string, valStr: string) => {
    const parsed = parseFloat(valStr.replace(',', '.'));
    const safeVal = !Number.isFinite(parsed) || parsed < 0 ? 0 : Math.round(parsed * 10000) / 10000;
    setValidationState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                cells: {
                  ...r.cells,
                  [columnKey]: {
                    ...(r.cells[columnKey] || { rawText: '', uncertain: false }),
                    caisses: safeVal,
                    uncertain: false,
                    edited: true,
                  },
                },
              }
            : r
        ),
      };
    });
  };

  const handleAddRow = () => {
    setValidationState((prev) => {
      if (!prev) return prev;
      const cells: PhotoImportValidationState['rows'][number]['cells'] = {};
      for (const col of prev.columns) {
        cells[col.columnKey] = { caisses: 0, rawText: '', uncertain: false, edited: true };
      }
      const newRow = {
        rowId: `row_manual_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        pageIndex: 0,
        rawWorkerName: 'Ajout manuel',
        rawWorkerNumber: null,
        ouvrierId: '',
        matchConfidence: 'unknown' as const,
        matchReason: 'Sélectionnez un ouvrier actif',
        handwrittenRowTotal: null,
        cells,
      };
      return { ...prev, rows: [...prev.rows, newRow] };
    });
  };

  const handleRemoveRow = (rowId: string) => {
    setValidationState((prev) => {
      if (!prev) return prev;
      return { ...prev, rows: prev.rows.filter((r) => r.rowId !== rowId) };
    });
  };

  const handleConfirmAndSave = async () => {
    if (!isAdminUser) {
      setErrorMsg('Action interdite : seul un compte Administrateur peut valider un import photo.');
      return;
    }
    if (!validationState || !summary || !summary.canConfirm) return;
    if (savingLockRef.current || isSaving) return;

    if (validationDuplicateCheck.isDuplicate) {
      setErrorMsg(
        validationDuplicateCheck.matchType === 'content_signature'
          ? 'Doublon bloqué : un carnet contenant exactement ces mêmes récoltes (date, domaine, ouvriers, serres et quantités) est déjà enregistré.'
          : 'Doublon bloqué : cette photo de carnet a déjà été importée précédemment.'
      );
      return;
    }

    const { batchId, contentSignature, rawFilesHash: builtRawHash, entries } =
      buildRecolteEntriesForConfirmation(
        companyId,
        validationState,
        activeWorkersSorted,
        activeSerresList
      );

    if (entries.length === 0) {
      setErrorMsg('Aucune ligne valide (> 0 caisse) à enregistrer.');
      return;
    }

    savingLockRef.current = true;
    setIsSaving(true);
    setErrorMsg(null);

    try {
      const saveRes = onConfirmSave(entries, {
        id: currentUser.id,
        nom: currentUser.nom,
      });

      if (!saveRes.success) {
        throw new Error(saveRes.error || 'Échec lors de l\'enregistrement de la récolte.');
      }

      recordPhotoImport({
        batchId,
        contentSignature,
        shortContentHash: getShortImportHash(contentSignature, 12),
        rawFilesHash: builtRawHash,
        shortRawHash: builtRawHash ? getShortImportHash(builtRawHash, 8) : '',
        companyId,
        date: validationState.date,
        domaineId: validationState.domaineId,
        operationType: validationState.operationType,
        totalCaisses: summary.calculatedGrandTotal,
        workersCount: summary.distinctWorkersCount,
        entriesCount: saveRes.count,
        importedAt: new Date().toISOString(),
        importedById: currentUser.id,
        importedByNom: currentUser.nom,
      });

      clearPhotoImportDraft(companyId);
      setSavedDraftAvailable(null);

      let synced = false;
      if (onSync && typeof navigator !== 'undefined' && navigator.onLine) {
        const syncRes = await onSync().catch((err: any) => ({
          success: false,
          syncedCount: 0,
          receivedCount: 0,
          error: err?.message || 'Erreur réseau',
          statusCode: undefined as number | undefined,
          code: undefined as string | undefined,
        }));

        if (!syncRes.success && (syncRes.code === 'DUPLICATE_PHOTO_IMPORT' || syncRes.statusCode === 409)) {
          setErrorMsg(
            `Conflit serveur détecté : ${syncRes.error || 'Ce carnet a déjà été enregistré depuis un autre appareil.'} Les anciennes données sont préservées et l'opération reste en attente dans la file de synchronisation.`
          );
          return;
        }
        if (
          !syncRes.success &&
          (syncRes.code === 'PHOTO_IMPORT_RPC_NOT_DEPLOYED' ||
            syncRes.statusCode === 503 ||
            syncRes.statusCode === 403 ||
            syncRes.statusCode === 400)
        ) {
          setErrorMsg(
            `Synchronisation serveur refusée (${syncRes.statusCode || syncRes.code}) : ${syncRes.error || 'Migration SQL ou validation serveur requise.'} Les données locales et la file d'attente (outbox) sont conservées intactes.`
          );
          return;
        }
        synced = Boolean(syncRes?.success);
      }

      onImportSuccess?.({
        count: saveRes.count,
        totalCaisses: summary.calculatedGrandTotal,
        synced,
      });

      setPhotos([]);
      setValidationState(null);
      setStep('upload');
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur pendant l\'enregistrement.');
    } finally {
      savingLockRef.current = false;
      setIsSaving(false);
    }
  };

  const pickerRow = validationState?.rows.find((r) => r.rowId === workerPickerRowId) || null;
  const filteredWorkerChoices = activeWorkersSorted.filter((w) => {
    const q = workerSearchQuery.trim().toLowerCase();
    if (!q) return true;
    return w.numero.toString().includes(q) || w.nom.toLowerCase().includes(q);
  });

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
      <div className="bg-slate-50 rounded-3xl w-full max-w-4xl max-h-[94vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in">
        {/* En-tête Modale */}
        <div className="bg-white px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-700 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Camera className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-xs sm:text-sm font-black text-slate-900">
                {step === 'upload'
                  ? 'Importer Carnet Récolte par Photo'
                  : 'Validation Manuelle du Carnet Extrait'}
              </h3>
              <p className="text-[10px] text-slate-500 font-medium">
                {step === 'upload'
                  ? 'Prenez en photo ou importez une ou plusieurs pages du carnet papier'
                  : 'Vérifiez et corrigez chaque ouvrier, serre et quantité avant enregistrement'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isExtracting || isSaving}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
            title="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corps scrollable */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3">
          {!isOnline && (
            <div className="bg-amber-50 border border-amber-300 text-amber-950 rounded-2xl p-2.5 text-xs flex items-center gap-2 font-bold">
              <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Mode hors connexion détecté : l'analyse photo par IA nécessite Internet, mais un brouillon déjà extrait peut être validé et enregistré en local pour synchronisation ultérieure.
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="bg-red-50 border border-red-300 text-red-900 rounded-2xl p-3 text-xs font-bold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* ======================= ÉTAPE 1 : IMPORT DES PHOTOS ======================= */}
          {step === 'upload' && (
            <div className="space-y-3">
              {savedDraftAvailable && (
                <div className="bg-blue-50 border border-blue-300 rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-blue-950">
                    <p className="font-black">Brouillon d'extraction non enregistré disponible</p>
                    <p className="text-[11px] text-blue-800">
                      Date : {savedDraftAvailable.date} • {savedDraftAvailable.rows.length} ligne(s) •{' '}
                      {savedDraftAvailable.columns.length} serre(s)
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleDiscardDraft}
                      className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-slate-600 bg-white border border-slate-300 hover:bg-slate-100"
                    >
                      Supprimer
                    </button>
                    <button
                      type="button"
                      onClick={handleResumeDraft}
                      className="px-3 py-1.5 rounded-xl text-[11px] font-black text-white bg-blue-700 hover:bg-blue-800 shadow-xs"
                    >
                      Reprendre validation →
                    </button>
                  </div>
                </div>
              )}

              {/* Contexte optionnel pour guider l'OCR */}
              <div className="bg-white rounded-2xl p-3 border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold text-slate-600 block mb-1">
                    Date suggérée :
                  </label>
                  <input
                    type="date"
                    value={hintDate}
                    onChange={(e) => setHintDate(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-600 block mb-1">
                    Domaine suggéré :
                  </label>
                  <select
                    value={hintDomaineId}
                    onChange={(e) => setHintDomaineId(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900"
                  >
                    <option value="ALL">Détection automatique</option>
                    {domaines.map((d) => (
                      <option key={d.id} value={d.id}>
                        Domaine {d.nom}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-600 block mb-1">
                    Type d'opération :
                  </label>
                  <select
                    value={operationType}
                    onChange={(e) => setOperationType(e.target.value as RecolteOperationType)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900"
                  >
                    <option value="RECOLTE">🍇 Récolte (Cueillette)</option>
                    <option value="CHARGEMENT">🚚 Chargement</option>
                    <option value="DECHARGEMENT">📦 Déchargement</option>
                  </select>
                </div>
              </div>

              {/* Boutons Caméra & Galerie */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => handleFilesSelected(e.target.files)}
                  className="hidden"
                />
                <input
                  ref={galleryInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={(e) => handleFilesSelected(e.target.files)}
                  className="hidden"
                />

                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  disabled={isCompressing || isExtracting || photos.length >= 10}
                  className="bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white rounded-2xl p-4 flex items-center justify-center gap-2.5 font-black text-xs shadow-sm transition active:scale-98"
                >
                  <Camera className="w-5 h-5" />
                  <span>Prendre une Photo (Caméra)</span>
                </button>

                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  disabled={isCompressing || isExtracting || photos.length >= 10}
                  className="bg-white hover:bg-slate-100 disabled:bg-slate-100 text-slate-900 border-2 border-dashed border-slate-300 rounded-2xl p-4 flex items-center justify-center gap-2.5 font-black text-xs transition active:scale-98"
                >
                  <ImagePlus className="w-5 h-5 text-emerald-700" />
                  <span>Importer Photos Existantes (Multi-pages)</span>
                </button>
              </div>

              {isCompressing && (
                <div className="text-center py-3 text-xs font-bold text-emerald-800">
                  Préparation et optimisation des photos en cours...
                </div>
              )}

              {/* Prévisualisation multi-pages */}
              {photos.length > 0 ? (
                <div className="bg-white rounded-2xl p-3 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black text-slate-900">
                      Pages sélectionnées ({photos.length}/10)
                    </h4>
                    <span className="text-[10px] font-bold text-slate-500">
                      Cliquez sur une page pour l'agrandir
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {photos.map((photo, idx) => (
                      <div
                        key={photo.id}
                        className="relative bg-slate-100 rounded-xl border border-slate-300 overflow-hidden group"
                      >
                        <button
                          type="button"
                          onClick={() => setZoomPhotoIndex(idx)}
                          className="w-full h-36 block relative"
                        >
                          <img
                            src={photo.dataUrl}
                            alt={`Page ${idx + 1}`}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute top-1.5 left-1.5 bg-slate-900/80 text-white text-[10px] font-black px-2 py-0.5 rounded-md">
                            Page {idx + 1}
                          </span>
                          <span className="absolute bottom-1.5 right-1.5 bg-white/90 text-slate-800 p-1 rounded-md shadow-xs">
                            <ZoomIn className="w-3.5 h-3.5" />
                          </span>
                        </button>

                        <div className="flex items-center justify-between p-1.5 bg-white border-t border-slate-200 text-[10px]">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleMovePhoto(idx, -1)}
                              disabled={idx === 0}
                              className="p-1 rounded hover:bg-slate-100 disabled:opacity-30"
                              title="Déplacer avant"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMovePhoto(idx, 1)}
                              disabled={idx === photos.length - 1}
                              className="p-1 rounded hover:bg-slate-100 disabled:opacity-30"
                              title="Déplacer après"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <span className="text-slate-400 font-mono">
                            {Math.round(photo.sizeBytes / 1024)} Ko
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemovePhoto(idx)}
                            className="p-1 rounded text-red-500 hover:bg-red-50"
                            title="Retirer cette page"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {duplicateRawCheck.isDuplicate && (
                    <div className="bg-red-50 border-2 border-red-300 rounded-xl p-3 text-xs text-red-950 space-y-1">
                      <div className="flex items-start gap-2 font-black">
                        <FileWarning className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                        <span>
                          Import bloqué (doublon photo) : ces photos ont déjà été importées et enregistrées
                          {duplicateRawCheck.previousImport
                            ? ` le ${new Date(duplicateRawCheck.previousImport.importedAt).toLocaleDateString('fr-FR')} (${duplicateRawCheck.previousImport.totalCaisses} caisses)`
                            : duplicateRawCheck.existingDate
                            ? ` pour le ${duplicateRawCheck.existingDate} (${duplicateRawCheck.existingTotalCaisses || 0} caisses)`
                            : ''}
                          . Supprimez d'abord l'import existant dans le Journal si vous devez le remplacer.
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="bg-white rounded-2xl p-8 border border-slate-200 text-center space-y-2">
                  <Camera className="w-10 h-10 text-slate-300 mx-auto" />
                  <p className="text-xs font-black text-slate-700">
                    Aucune photo de carnet sélectionnée
                  </p>
                  <p className="text-[11px] text-slate-500 max-w-md mx-auto">
                    Prenez une photo nette et bien éclairée du carnet papier du Caporal. Si le carnet comporte plusieurs pages, ajoutez toutes les pages avant de lancer l'extraction IA.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* ======================= ÉTAPE 2 : ÉCRAN DE VALIDATION OBLIGATOIRE ======================= */}
          {step === 'validate' && validationState && summary && (
            <div className="space-y-3">
              {/* Bannière règle de sécurité */}
              <div className="bg-emerald-50 border border-emerald-300 rounded-2xl p-2.5 text-[11px] font-bold text-emerald-950 flex items-center justify-between gap-2">
                <span>
                  Vérifiez toutes les lignes avant confirmation : aucune caisse n'est enregistrée tant que vous n'avez pas cliqué sur « CONFIRMER ET ENREGISTRER ».
                </span>
                {photos.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setZoomPhotoIndex(0)}
                    className="shrink-0 bg-white border border-emerald-400 text-emerald-900 px-2.5 py-1 rounded-xl font-black flex items-center gap-1 hover:bg-emerald-100"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                    <span>Voir Photo ({photos.length})</span>
                  </button>
                )}
              </div>

              {/* Métadonnées éditables */}
              <div className="bg-white rounded-2xl p-3 border border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-2">
                <div>
                  <label className="text-[10px] font-bold text-slate-500 block mb-0.5">
                    Date de récolte :
                    {validationState.dateRaw && (
                      <span className="text-slate-400 ml-1">(Lu : {validationState.dateRaw})</span>
                    )}
                  </label>
                  <input
                    type="date"
                    value={validationState.date}
                    onChange={(e) => updateValidationField('date', e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2 py-1.5 text-xs font-black text-slate-900"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-500 block mb-0.5">
                    Domaine :
                    {validationState.domaineRaw && (
                      <span className="text-slate-400 ml-1">(Lu : {validationState.domaineRaw})</span>
                    )}
                  </label>
                  <select
                    value={validationState.domaineId}
                    onChange={(e) => handleChangeDomaineInValidation(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2 py-1.5 text-xs font-black text-slate-900"
                  >
                    {domaines.map((d) => (
                      <option key={d.id} value={d.id}>
                        Domaine {d.nom}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-500 block mb-0.5">
                    Importé par (Admin) :
                  </label>
                  <div className="w-full bg-emerald-50 border border-emerald-200 rounded-xl px-2.5 py-1.5 text-xs font-black text-emerald-950 truncate">
                    {currentUser.nom}
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-500 block mb-0.5">
                    Note (optionnelle) :
                  </label>
                  <input
                    type="text"
                    value={validationState.globalNotes}
                    onChange={(e) => updateValidationField('globalNotes', e.target.value)}
                    placeholder="Ex: Page 1-2, parcelle nord..."
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-2 py-1.5 text-xs font-medium text-slate-900"
                  />
                </div>
              </div>

              {/* Cartes de comparaison des totaux */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-2.5 text-center">
                  <span className="text-[10px] font-bold text-emerald-700 uppercase block">
                    Total Calculé Ouvriers
                  </span>
                  <span className="text-lg font-black text-emerald-950 font-mono">
                    {summary.calculatedGrandTotal} c.
                  </span>
                </div>

                <div
                  className={`border rounded-2xl p-2.5 text-center ${
                    summary.grandTotalDiscrepancy !== null
                      ? 'bg-red-50 border-red-300'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <span className="text-[10px] font-bold text-slate-600 uppercase block">
                    Total Carnet (Manuscrit)
                  </span>
                  <span
                    className={`text-lg font-black font-mono ${
                      summary.grandTotalDiscrepancy !== null ? 'text-red-700' : 'text-slate-900'
                    }`}
                  >
                    {summary.handwrittenGrandTotal !== null ? `${summary.handwrittenGrandTotal} c.` : 'Non lu'}
                  </span>
                  {summary.grandTotalDiscrepancy !== null && (
                    <span className="block text-[10px] font-black text-red-700">
                      Écart : {summary.grandTotalDiscrepancy > 0 ? '+' : ''}
                      {summary.grandTotalDiscrepancy} c.
                    </span>
                  )}
                </div>

                <div className="bg-blue-50 border border-blue-200 rounded-2xl p-2.5 text-center">
                  <span className="text-[10px] font-bold text-blue-700 uppercase block">
                    Ouvriers Actifs
                  </span>
                  <span className="text-lg font-black text-blue-950 font-mono">
                    {summary.distinctWorkersCount}
                  </span>
                  {validationState.handwrittenWorkersCount !== null && (
                    <span className="block text-[10px] text-blue-700 font-bold">
                      Carnet : {validationState.handwrittenWorkersCount}
                    </span>
                  )}
                </div>

                <div
                  className={`border rounded-2xl p-2.5 text-center ${
                    summary.blockingErrors.length > 0
                      ? 'bg-red-50 border-red-300'
                      : summary.reviewWarnings.length > 0
                      ? 'bg-amber-50 border-amber-300'
                      : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <span className="text-[10px] font-bold text-slate-600 uppercase block">
                    Points à vérifier
                  </span>
                  <span className="text-lg font-black text-slate-900 font-mono">
                    {summary.unknownWorkersRowsCount + summary.uncertainCellsCount + summary.uncertainWorkersRowsCount}
                  </span>
                </div>
              </div>

              {/* Blocage strict anti-doublon (signature métier principale ou hash photo brut) */}
              {validationDuplicateCheck.isDuplicate && (
                <div className="bg-red-50 border-2 border-red-400 rounded-2xl p-3 text-xs text-red-950 space-y-1">
                  <p className="font-black flex items-center gap-1.5 text-red-800">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      ENREGISTREMENT BLOQUÉ — DOUBLON DÉTECTÉ (
                      {validationDuplicateCheck.matchType === 'content_signature'
                        ? 'Signature métier identique'
                        : 'Photo identique'}
                      )
                    </span>
                  </p>
                  <p className="text-[11px] font-bold text-red-900">
                    {validationDuplicateCheck.matchType === 'content_signature'
                      ? 'Un carnet avec exactement la même date, le même domaine, les mêmes ouvriers, serres et quantités est déjà enregistré'
                      : 'Cette même photo de carnet a déjà été enregistrée'}
                    {validationDuplicateCheck.existingDate
                      ? ` (${validationDuplicateCheck.existingDate}${
                          validationDuplicateCheck.existingTotalCaisses
                            ? `, ${validationDuplicateCheck.existingTotalCaisses} caisses`
                            : ''
                        })`
                      : ''}
                    . Par sécurité, un même carnet ne peut pas être enregistré deux fois.
                  </p>
                </div>
              )}

              {/* Alertes bloquantes & avertissements */}
              {summary.blockingErrors.length > 0 && (
                <div className="bg-red-50 border border-red-300 rounded-2xl p-2.5 space-y-1">
                  {summary.blockingErrors.map((err, i) => (
                    <p key={i} className="text-[11px] font-black text-red-800 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{err}</span>
                    </p>
                  ))}
                </div>
              )}

              {(summary.reviewWarnings.length > 0 || validationState.pageWarnings.length > 0) && (
                <div className="bg-amber-50 border border-amber-300 rounded-2xl p-2.5 space-y-1">
                  {summary.reviewWarnings.map((w, i) => (
                    <p key={`rw_${i}`} className="text-[11px] font-bold text-amber-900 flex items-center gap-1.5">
                      <FileWarning className="w-3.5 h-3.5 shrink-0" />
                      <span>{w}</span>
                    </p>
                  ))}
                  {validationState.pageWarnings.map((w, i) => (
                    <p key={`pw_${i}`} className="text-[11px] font-medium text-amber-800">
                      • Note OCR : {w}
                    </p>
                  ))}
                </div>
              )}

              {/* Actions tableau */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-black text-slate-800">
                  Tableau de validation ({validationState.rows.length} ligne(s))
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-[11px] font-black flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Ajouter ligne</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAddSerreColumn}
                    className="px-2.5 py-1.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-[11px] font-black flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5 text-purple-700" />
                    <span>Ajouter serre</span>
                  </button>
                </div>
              </div>

              {/* TABLEAU ÉDITABLE : Ouvrier | Serre 1 | Serre 2 | ... | Total */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto shadow-xs">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-100">
                    <tr>
                      <th className="py-2.5 px-3 text-left text-[10px] font-black text-slate-700 uppercase sticky left-0 bg-slate-100 z-10 min-w-[210px]">
                        Ouvrier (Liste active)
                      </th>
                      {validationState.columns.map((col) => (
                        <th key={col.columnKey} className="py-2 px-2 text-center min-w-[125px]">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-1 text-[9px] font-bold text-slate-500">
                              <span className="truncate">Lu : {col.labelRaw}</span>
                              {validationState.columns.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveSerreColumn(col.columnKey)}
                                  className="text-slate-400 hover:text-red-600"
                                  title="Supprimer cette colonne"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                            <select
                              value={col.serreId}
                              onChange={(e) => handleChangeColumnSerre(col.columnKey, e.target.value)}
                              className={`w-full rounded-lg border px-1.5 py-1 text-[10px] font-black outline-none ${
                                col.serreId
                                  ? 'bg-white border-slate-300 text-slate-900'
                                  : 'bg-red-50 border-red-400 text-red-800'
                              }`}
                            >
                              <option value="">-- Choisir Serre --</option>
                              {(() => {
                                const domaineSerres = activeSerresList.filter((s) =>
                                  isSerreCompatibleWithDomaine(s, validationState.domaineId)
                                );
                                const optionsList = domaineSerres.length > 0 ? domaineSerres : activeSerresList;
                                return optionsList.map((s) => {
                                  const domNom =
                                    domaines.find((d) => d.id === (s.domaine_id || 'dom_d2'))?.nom || '';
                                  return (
                                    <option key={s.id} value={s.id}>
                                      {s.nom} ({domNom || s.code})
                                    </option>
                                  );
                                });
                              })()}
                            </select>
                          </div>
                        </th>
                      ))}
                      <th className="py-2.5 px-3 text-right text-[10px] font-black text-emerald-900 bg-emerald-50 whitespace-nowrap">
                        Total Ouvrier
                      </th>
                      <th className="py-2.5 px-2 text-center text-[10px] font-black text-slate-500">
                        Suppr
                      </th>
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-slate-100 bg-white">
                    {validationState.rows.map((row) => {
                      const workerObj = activeWorkersSorted.find((w) => w.id === row.ouvrierId) || null;
                      const rowTotal = summary.rowTotals[row.rowId] || 0;
                      const rowDiff = summary.rowDiscrepancies[row.rowId];
                      const isUnknown = !workerObj;
                      const isUncertainWorker = !isUnknown && row.matchConfidence === 'uncertain';

                      return (
                        <tr
                          key={row.rowId}
                          className={
                            isUnknown
                              ? 'bg-red-50/40'
                              : isUncertainWorker
                              ? 'bg-amber-50/40'
                              : 'hover:bg-slate-50'
                          }
                        >
                          <td className="py-2 px-3 sticky left-0 bg-inherit z-10 border-r border-slate-100">
                            <div className="space-y-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setWorkerPickerRowId(row.rowId);
                                  setWorkerSearchQuery('');
                                }}
                                className={`w-full text-left px-2 py-1.5 rounded-xl border text-[11px] font-black flex items-center justify-between gap-1 ${
                                  isUnknown
                                    ? 'bg-red-50 border-red-400 text-red-900'
                                    : isUncertainWorker
                                    ? 'bg-amber-50 border-amber-400 text-amber-950'
                                    : 'bg-slate-50 border-slate-300 text-slate-900 hover:border-emerald-500'
                                }`}
                              >
                                <span className="truncate">
                                  {workerObj
                                    ? `#${workerObj.numero} ${workerObj.nom}`
                                    : '⚠️ Associer un ouvrier...'}
                                </span>
                                <Search className="w-3 h-3 shrink-0 opacity-60" />
                              </button>

                              <div className="flex items-center justify-between gap-1 text-[9px]">
                                <span className="text-slate-500 truncate">
                                  Carnet : « {row.rawWorkerName || '—'} »
                                </span>
                                {isUnknown ? (
                                  <span className="text-red-700 font-black shrink-0">Inconnu</span>
                                ) : isUncertainWorker ? (
                                  <span className="text-amber-700 font-black shrink-0">À vérifier</span>
                                ) : (
                                  <span className="text-emerald-700 font-black shrink-0">OK</span>
                                )}
                              </div>
                            </div>
                          </td>

                          {validationState.columns.map((col) => {
                            const cell = row.cells[col.columnKey] || {
                              caisses: 0,
                              rawText: '',
                              uncertain: false,
                              edited: false,
                            };
                            const isUncertainCell = cell.uncertain && !cell.edited;
                            return (
                              <td
                                key={col.columnKey}
                                className={`py-2 px-2 text-center ${
                                  isUncertainCell ? 'bg-amber-100/70' : ''
                                }`}
                              >
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  value={cell.caisses === 0 ? '' : cell.caisses}
                                  placeholder="0"
                                  onChange={(e) =>
                                    handleChangeCellQuantity(row.rowId, col.columnKey, e.target.value)
                                  }
                                  className={`w-20 text-center font-mono font-black text-xs rounded-lg border py-1.5 px-1 outline-none ${
                                    isUncertainCell
                                      ? 'bg-amber-50 border-amber-500 text-amber-950'
                                      : cell.caisses > 0
                                      ? 'bg-emerald-50/40 border-emerald-300 text-slate-900'
                                      : 'bg-slate-50 border-slate-200 text-slate-500'
                                  }`}
                                />
                                {isUncertainCell && (
                                  <span className="block text-[9px] font-bold text-amber-800 mt-0.5">
                                    ? ({cell.rawText || 'à vérifier'})
                                  </span>
                                )}
                              </td>
                            );
                          })}

                          <td className="py-2 px-3 text-right font-mono font-black text-emerald-900 bg-emerald-50/60">
                            <div>{rowTotal} c.</div>
                            {rowDiff !== null && (
                              <span className="text-[9px] text-amber-800 font-bold block">
                                Carnet : {row.handwrittenRowTotal}
                              </span>
                            )}
                          </td>

                          <td className="py-2 px-2 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveRow(row.rowId)}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg"
                              title="Supprimer cette ligne"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>

                  <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-black text-xs">
                    <tr>
                      <td className="py-2.5 px-3 sticky left-0 bg-slate-100 z-10">
                        TOTAL CALCULÉ ({summary.distinctWorkersCount} ouvriers)
                      </td>
                      {validationState.columns.map((col) => (
                        <td key={col.columnKey} className="py-2.5 px-2 text-center font-mono text-slate-900">
                          {summary.columnTotals[col.columnKey] || 0}
                        </td>
                      ))}
                      <td className="py-2.5 px-3 text-right font-mono text-emerald-950 bg-emerald-100 text-sm">
                        {summary.calculatedGrandTotal}
                      </td>
                      <td />
                    </tr>

                    {(summary.handwrittenGrandTotal !== null ||
                      validationState.columns.some((c) => c.handwrittenTotal !== null)) && (
                      <tr className="bg-slate-50 border-t border-slate-200 text-[11px]">
                        <td className="py-2 px-3 sticky left-0 bg-slate-50 z-10 text-slate-600">
                          TOTAL MANUSCRIT CARNET
                        </td>
                        {validationState.columns.map((col) => {
                          const disc = summary.columnDiscrepancies[col.columnKey];
                          return (
                            <td
                              key={col.columnKey}
                              className={`py-2 px-2 text-center font-mono ${
                                disc !== null ? 'text-red-700 bg-red-50' : 'text-slate-600'
                              }`}
                            >
                              {col.handwrittenTotal !== null ? col.handwrittenTotal : '—'}
                              {disc !== null && (
                                <span className="block text-[9px]">
                                  ({disc > 0 ? '+' : ''}
                                  {disc})
                                </span>
                              )}
                            </td>
                          );
                        })}
                        <td
                          className={`py-2 px-3 text-right font-mono ${
                            summary.grandTotalDiscrepancy !== null
                              ? 'text-red-700 bg-red-100'
                              : 'text-emerald-800 bg-emerald-50'
                          }`}
                        >
                          {summary.handwrittenGrandTotal !== null ? summary.handwrittenGrandTotal : '—'}
                        </td>
                        <td />
                      </tr>
                    )}
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Pied de modale */}
        <div className="bg-white px-4 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          {step === 'upload' ? (
            <>
              <button
                type="button"
                onClick={onClose}
                disabled={isExtracting}
                className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
              >
                Annuler
              </button>

              <button
                type="button"
                onClick={handleExtractOcr}
                disabled={
                  photos.length === 0 ||
                  isCompressing ||
                  isExtracting ||
                  !isOnline ||
                  duplicateRawCheck.isDuplicate
                }
                className="flex-1 sm:flex-none px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white text-xs font-black flex items-center justify-center gap-2 shadow-sm transition"
              >
                {isExtracting ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Analyse IA en cours...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Extraire les données ({photos.length} page{photos.length > 1 ? 's' : ''})</span>
                  </>
                )}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setStep('upload');
                  setErrorMsg(null);
                }}
                disabled={isSaving}
                className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Photos</span>
              </button>

              <button
                type="button"
                onClick={handleConfirmAndSave}
                disabled={!summary?.canConfirm || validationDuplicateCheck.isDuplicate || isSaving}
                className="flex-1 sm:flex-none px-5 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white text-xs font-black uppercase tracking-wide flex items-center justify-center gap-2 shadow-md transition"
              >
                {isSaving ? (
                  <span>Enregistrement en cours...</span>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>CONFIRMER ET ENREGISTRER ({summary?.calculatedGrandTotal || 0} c.)</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Modale sélecteur d'ouvrier actif (strictement sans création automatique) */}
      {pickerRow && (
        <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-3">
          <div className="bg-white rounded-2xl max-w-md w-full max-h-[80vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            <div className="p-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-black text-slate-900">Associer un ouvrier actif</h4>
                <p className="text-[10px] text-slate-500">
                  Texte carnet : « {pickerRow.rawWorkerName || '—'} »
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWorkerPickerRowId(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-2.5 border-b border-slate-100">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  autoFocus
                  value={workerSearchQuery}
                  onChange={(e) => setWorkerSearchQuery(e.target.value)}
                  placeholder="Rechercher par numéro ou nom..."
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl py-2 pl-8 pr-3 text-xs font-bold outline-none focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {filteredWorkerChoices.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500 font-bold">
                  Aucun ouvrier actif ne correspond à cette recherche.
                </p>
              ) : (
                filteredWorkerChoices.map((w) => {
                  const selected = pickerRow.ouvrierId === w.id;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => handleAssignWorker(pickerRow.rowId, w.id)}
                      className={`w-full px-3 py-2.5 text-left text-xs flex items-center justify-between hover:bg-emerald-50 transition ${
                        selected ? 'bg-emerald-50 font-black text-emerald-950' : 'text-slate-800 font-bold'
                      }`}
                    >
                      <span>
                        <span className="font-mono text-emerald-800 mr-2">#{w.numero}</span>
                        {w.nom}
                      </span>
                      {selected && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Lightbox zoom photo */}
      {zoomPhotoIndex !== null && photos[zoomPhotoIndex] && (
        <div className="fixed inset-0 z-[70] bg-black/95 flex flex-col">
          <div className="p-3 flex items-center justify-between text-white">
            <span className="text-xs font-black">
              Page {zoomPhotoIndex + 1} / {photos.length}
            </span>
            <div className="flex items-center gap-2">
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setZoomPhotoIndex((idx) => (idx !== null && idx > 0 ? idx - 1 : photos.length - 1))
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold"
                  >
                    ◀ Préc.
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setZoomPhotoIndex((idx) => (idx !== null && idx < photos.length - 1 ? idx + 1 : 0))
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold"
                  >
                    Suiv. ▶
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setZoomPhotoIndex(null)}
                className="p-2 rounded-lg bg-white/15 hover:bg-white/25"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto flex items-center justify-center p-2">
            <img
              src={photos[zoomPhotoIndex].dataUrl}
              alt={`Page ${zoomPhotoIndex + 1}`}
              className="max-w-full max-h-full object-contain rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );
};
