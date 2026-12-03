/**
 * Écran indépendant : EXPORT PAIEMENT EXCEL (RÉSERVÉ ADMINISTRATEUR)
 * Application : LAHCEN POINTEUR / AGRIPOINTEUR
 *
 * - Source : Pointage Matin (lecture seule, localStorage + Supabase)
 * - Conservation intégrale du modèle Excel original (.xlsx) à 21 colonnes exactes
 * - Tarifs automatiques configurables dans "PARAMÈTRES DES TARIFS DE PAIEMENT" (synchro multi-appareils)
 * - Non-rétroactivité stricte : snapshots illimités figés et re-téléchargeables (.xlsx) à l'identique
 * - Détection explicite des erreurs de chargement Supabase (session, RLS, réseau)
 * - Accès bloqué pour Caporal, Caporal Contractuelles et Tariq
 */

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  FileSpreadsheet,
  Calendar,
  Download,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Lock,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Save,
  History,
  Upload,
  WifiOff,
  Plus,
  Edit2,
  Power,
  Wrench,
} from 'lucide-react';
import {
  AffectationTache,
  Company,
  Domaine,
  Ouvrier,
  Pointage,
  RecolteEntry,
  Serre,
  Tache,
  TacheSerreConfig,
  UserAccount,
} from '../types';
import * as storage from '../services/storage';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';
import {
  CustomTaskTariffRule,
  DEFAULT_PAIEMENT_TARIFFS,
  PAIEMENT_ALL_SERRES_LABEL,
  PAIEMENT_TEMPLATE_FILENAME,
  PAIEMENT_TEMPLATE_PUBLIC_URL,
  PAIEMENT_TEMPLATE_STORAGE_KEY,
  PaiementExportSnapshot,
  PaiementHoursOverride,
  PaiementManualAmountOverride,
  PaiementSnapshotStatus,
  PaiementTariffMode,
  PaiementTariffsConfig,
  RecolteVarietyChoice,
  normalizePaiementSnapshotStatus,
  buildPaiementRows,
  classifySupabaseLoadErrors,
  computeEffectiveWorkedHours,
  exportPaiementExcel,
  flushPaiementSyncQueue,
  formatDHDisplay,
  isAdminPaiementAuthorized,
  loadHoursOverridesForDate,
  loadManualAmountsForDate,
  loadPaiementExportHistory,
  loadPaiementTariffs,
  loadVarietyOverridesForDate,
  reexportPaiementSnapshotExcel,
  resetPaiementTariffsToDefaults,
  resolvePauseHours,
  roundPaiementAmount,
  saveHoursOverridesForDate,
  saveManualAmountsForDate,
  saveVarietyOverridesForDate,
  syncLoadPaiementDayOverridesFromSupabase,
  syncLoadPaiementSnapshotsFromSupabase,
  syncLoadPaiementTariffsFromSupabase,
  syncSavePaiementDayOverrideToSupabase,
  syncSavePaiementSnapshotToSupabase,
  syncSavePaiementTariffsToSupabase,
  validatePaiementExcelTemplate,
} from '../utils/paiementExporter';
import { DEFAULT_PAIEMENT_TEMPLATE_B64 } from '../utils/defaultPaiementTemplateB64';

const DOMAINE_FILTER_OPTIONS = ['ALL', 'D1', 'D2', 'D3', 'D4', 'D5'] as const;

const DEMO_DEFAULT_NAMES_BY_NUM: Record<number, string> = {
  1: 'Mohammed Amine',
  2: 'Fatima Zahra',
  3: 'Youssef El Idrissi',
  4: 'Hassan Benali',
  5: 'Khadija Mansouri',
  6: 'Brahim Oukacha',
  7: 'Aïcha Tazi',
  8: 'Omar Naciri',
  9: 'Salma Daoudi',
  10: 'Khalid Berrada',
  11: 'Zineb Alaoui',
  12: 'Mustapha Chaoui',
  13: 'Nadia El Fassi',
  14: 'Rachid Bouzid',
  15: 'Samira Bennani',
};

function isProvisionalDemoWorker(w: Partial<Ouvrier>): boolean {
  if (!w || !w.numero) return false;
  const expected = DEMO_DEFAULT_NAMES_BY_NUM[Number(w.numero)];
  return Boolean(expected && w.id === `ouv_${w.numero}` && String(w.nom || '').trim() === expected);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface ExportPaiementViewProps {
  currentUser: UserAccount;
  currentCompany: Company;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  allOuvriers: Ouvrier[];
  taches: Tache[];
  domaines: Domaine[];
  serres: Serre[];
  defaultDomaineId: string;
  allRecoltes: RecolteEntry[];
  tacheSerresConfigs: TacheSerreConfig[];
}

export const ExportPaiementView: React.FC<ExportPaiementViewProps> = ({
  currentUser,
  currentCompany,
  selectedDate,
  onSelectDate,
  allOuvriers,
  taches,
  domaines,
  serres,
  defaultDomaineId,
  allRecoltes,
  tacheSerresConfigs,
}) => {
  const authorized = isAdminPaiementAuthorized(currentUser);
  const isReadOnly = currentUser?.role === 'lecteur';
  const canView = authorized || isReadOnly;
  const companyId = currentCompany?.id || currentUser?.company_id || 'cie_lahcen_pointeur';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [domaineFilter, setDomaineFilter] = useState<string>('ALL');
  const [loadingRemote, setLoadingRemote] = useState<boolean>(false);
  const [remoteVerified, setRemoteVerified] = useState<boolean>(false);
  const [remoteLoadError, setRemoteLoadError] = useState<{
    message: string;
    details: string[];
  } | null>(null);
  const [remotePointages, setRemotePointages] = useState<Pointage[]>([]);
  const [remoteAffectations, setRemoteAffectations] = useState<AffectationTache[]>([]);
  const [remoteRecoltes, setRemoteRecoltes] = useState<RecolteEntry[]>([]);
  const [remoteOuvriers, setRemoteOuvriers] = useState<Ouvrier[]>([]);
  const [remoteTaches, setRemoteTaches] = useState<Tache[]>([]);
  const [remoteSerres, setRemoteSerres] = useState<Serre[]>([]);
  const [remoteDomaines, setRemoteDomaines] = useState<Domaine[]>([]);
  const [storageTick, setStorageTick] = useState<number>(0);

  // Modèle Excel original (.xlsx) obligatoire
  const [templateBuffer, setTemplateBuffer] = useState<Uint8Array | null>(null);
  const [templateStatus, setTemplateStatus] = useState<{
    state: 'loading' | 'ready' | 'missing' | 'invalid';
    source: 'public' | 'local' | 'embedded' | 'none';
    message: string;
  }>({
    state: 'loading',
    source: 'none',
    message: `Vérification du modèle Excel original "${PAIEMENT_TEMPLATE_FILENAME}"...`,
  });

  // Paramètres des tarifs (Admin + synchro Supabase)
  const [showTariffSettings, setShowTariffSettings] = useState<boolean>(false);
  const [savedTariffs, setSavedTariffs] = useState<PaiementTariffsConfig>(() =>
    loadPaiementTariffs(companyId)
  );
  const [draftTariffs, setDraftTariffs] = useState<PaiementTariffsConfig>(() =>
    loadPaiementTariffs(companyId)
  );
  const [tariffFeedback, setTariffFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Ajustements d'heures & choix explicites de variété
  const [hoursOverrides, setHoursOverrides] = useState<Record<string, PaiementHoursOverride>>(() =>
    loadHoursOverridesForDate(companyId, selectedDate)
  );
  const [varietyOverrides, setVarietyOverrides] = useState<Record<string, RecolteVarietyChoice>>(() =>
    loadVarietyOverridesForDate(companyId, selectedDate)
  );
  const [manualPaymentAmounts, setManualPaymentAmounts] = useState<
    Record<string, PaiementManualAmountOverride>
  >(() => loadManualAmountsForDate(companyId, selectedDate));
  const [manualDraftInputs, setManualDraftInputs] = useState<Record<string, string>>({});
  const [manualValidationErrors, setManualValidationErrors] = useState<Record<string, string>>({});
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null);
  const [editHeureDeb, setEditHeureDeb] = useState<string>('07:00');
  const [editHeureFin, setEditHeureFin] = useState<string>('16:00');
  const [editPause, setEditPause] = useState<string>('1');
  const [editCaisses, setEditCaisses] = useState<string>('');
  const [editSerreIds, setEditSerreIds] = useState<string[]>([]);
  const [editTacheId, setEditTacheId] = useState<string>('');
  const [editDomaineId, setEditDomaineId] = useState<string>('');
  const [quickCaissesDrafts, setQuickCaissesDrafts] = useState<Record<string, string>>({});
  const [quickFixFeedback, setQuickFixFeedback] = useState<Record<string, string>>({});

  // Éditeur de règles tarifaires personnalisées
  const [editingCustomKey, setEditingCustomKey] = useState<string | null>(null);
  const [customRuleSelectedTacheId, setCustomRuleSelectedTacheId] = useState<string>('');
  const [customRuleLabel, setCustomRuleLabel] = useState<string>('');
  const [customRuleMode, setCustomRuleMode] = useState<PaiementTariffMode>('FORFAIT_JOUR');
  const [customRuleValue, setCustomRuleValue] = useState<string>('');
  const [customRuleUnite, setCustomRuleUnite] = useState<string>('');
  const [customRuleQuantiteRef, setCustomRuleQuantiteRef] = useState<string>('400');
  const [customRuleCoeff, setCustomRuleCoeff] = useState<string>('');

  // Historique & export
  const [exportHistory, setExportHistory] = useState<PaiementExportSnapshot[]>(() =>
    loadPaiementExportHistory(companyId)
  );
  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [reexportingId, setReexportingId] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [lastExportFile, setLastExportFile] = useState<{
    filename: string;
    url: string;
  } | null>(null);
  const lastExportUrlRef = useRef<string | null>(null);

  const clearLastExportFile = useCallback(() => {
    if (lastExportUrlRef.current && typeof URL !== 'undefined') {
      URL.revokeObjectURL(lastExportUrlRef.current);
      lastExportUrlRef.current = null;
    }
    setLastExportFile(null);
  }, []);

  const updateLastExportFile = useCallback((buffer?: Uint8Array, filename?: string) => {
    if (lastExportUrlRef.current && typeof URL !== 'undefined') {
      URL.revokeObjectURL(lastExportUrlRef.current);
      lastExportUrlRef.current = null;
    }
    if (!buffer || !filename || typeof URL === 'undefined' || typeof Blob === 'undefined') {
      setLastExportFile(null);
      return;
    }
    const blob = new Blob([buffer as BlobPart], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    lastExportUrlRef.current = url;
    setLastExportFile({ filename, url });
  }, []);

  useEffect(() => {
    return () => {
      if (lastExportUrlRef.current && typeof URL !== 'undefined') {
        URL.revokeObjectURL(lastExportUrlRef.current);
        lastExportUrlRef.current = null;
      }
    };
  }, []);

  // Charger le modèle Excel original (.xlsx) depuis /templates/, localStorage ou fallback intégré
  useEffect(() => {
    if (!canView) return;
    let cancelled = false;

    const loadTemplate = async () => {
      try {
        let res = await fetch(PAIEMENT_TEMPLATE_PUBLIC_URL, { cache: 'no-cache' }).catch(() => null);
        if (!res || !res.ok) {
          res = await fetch(PAIEMENT_TEMPLATE_PUBLIC_URL);
        }
        if (res.ok) {
          const ab = await res.arrayBuffer();
          const check = await validatePaiementExcelTemplate(ab);
          if (check.valid && !cancelled) {
            setTemplateBuffer(new Uint8Array(ab));
            setTemplateStatus({
              state: 'ready',
              source: 'public',
              message: `Modèle Excel original prêt (${PAIEMENT_TEMPLATE_FILENAME} · 21 colonnes).`,
            });
            return;
          }
        }
      } catch {
        // Fallback vers localStorage / intégré ci-dessous
      }

      try {
        const savedB64 = localStorage.getItem(PAIEMENT_TEMPLATE_STORAGE_KEY);
        if (savedB64) {
          const bytes = base64ToUint8(savedB64);
          const check = await validatePaiementExcelTemplate(bytes);
          if (check.valid && !cancelled) {
            setTemplateBuffer(bytes);
            setTemplateStatus({
              state: 'ready',
              source: 'local',
              message: `Modèle Excel original importé prêt (${PAIEMENT_TEMPLATE_FILENAME} · 21 colonnes).`,
            });
            return;
          }
        }
      } catch {
        // Fallback vers modèle intégré ci-dessous
      }

      try {
        if (DEFAULT_PAIEMENT_TEMPLATE_B64) {
          const embeddedBytes = base64ToUint8(DEFAULT_PAIEMENT_TEMPLATE_B64);
          const check = await validatePaiementExcelTemplate(embeddedBytes);
          if (check.valid && !cancelled) {
            setTemplateBuffer(embeddedBytes);
            setTemplateStatus({
              state: 'ready',
              source: 'embedded',
              message: `Modèle Excel original intégré prêt (${PAIEMENT_TEMPLATE_FILENAME} · 21 colonnes).`,
            });
            return;
          }
        }
      } catch {
        // Ignoré
      }

      if (!cancelled) {
        setTemplateBuffer(null);
        setTemplateStatus({
          state: 'missing',
          source: 'none',
          message: `Modèle Excel original "${PAIEMENT_TEMPLATE_FILENAME}" requis. Importez-le avant de générer l'export.`,
        });
      }
    };

    loadTemplate();
    return () => {
      cancelled = true;
    };
  }, [canView]);

  useEffect(() => {
    const loaded = loadPaiementTariffs(companyId);
    setSavedTariffs(loaded);
    setDraftTariffs(loaded);
    setExportHistory(loadPaiementExportHistory(companyId));
  }, [companyId]);

  useEffect(() => {
    setHoursOverrides(loadHoursOverridesForDate(companyId, selectedDate));
    setVarietyOverrides(loadVarietyOverridesForDate(companyId, selectedDate));
    setManualPaymentAmounts(loadManualAmountsForDate(companyId, selectedDate));
    setManualDraftInputs({});
    setManualValidationErrors({});
    setEditingRowKey(null);
    setQuickCaissesDrafts({});
    setQuickFixFeedback({});
  }, [companyId, selectedDate]);

  useEffect(() => {
    return storage.subscribeToStorage(() => setStorageTick((t) => t + 1));
  }, []);

  const loadReadOnlyFromSupabase = useCallback(async () => {
    if (!canView || !companyId || !selectedDate) return;
    setRemotePointages([]);
    setRemoteAffectations([]);
    setRemoteRecoltes([]);
    setRemoteLoadError(null);
    setRemoteVerified(false);

    if (!isSupabaseConfigured) {
      setLoadingRemote(false);
      setRemoteLoadError({
        message:
          "ERREUR DE CHARGEMENT DES DONNÉES — Les données n'ont pas pu être vérifiées. Vérifiez votre connexion avant de générer le paiement.",
        details: ['Configuration Supabase absente : affichage des données locales uniquement.'],
      });
      return;
    }

    setLoadingRemote(true);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const hasSession = Boolean(sessionData?.session);
      if (sessionError || !hasSession) {
        const classified = classifySupabaseLoadErrors({
          hasSession,
          sessionError,
        });
        setRemoteLoadError({
          message:
            classified.userMessage ||
            "ERREUR DE CHARGEMENT DES DONNÉES — Les données n'ont pas pu être vérifiées. Vérifiez votre connexion avant de générer le paiement.",
          details: classified.technicalDetails,
        });
        setLoadingRemote(false);
        return;
      }

      const [ptRes, affRes, recRes, ouvRes, tchRes, serRes, domRes] = await Promise.all([
        supabase.from('pointages').select('*').eq('company_id', companyId).eq('date', selectedDate),
        supabase.from('affectations').select('*').eq('company_id', companyId).eq('date', selectedDate),
        supabase.from('recolte_entries').select('*').eq('company_id', companyId).eq('date', selectedDate),
        supabase.from('ouvriers').select('*').eq('company_id', companyId).order('numero', { ascending: true }),
        supabase.from('taches').select('*').eq('company_id', companyId),
        supabase.from('serres').select('*').eq('company_id', companyId).order('ordre', { ascending: true }),
        supabase.from('domaines').select('*').eq('company_id', companyId).order('ordre', { ascending: true }),
      ]);

      const classified = classifySupabaseLoadErrors({
        hasSession: true,
        outcomes: [
          { label: 'pointages', critical: true, error: ptRes.error },
          { label: 'affectations', critical: true, error: affRes.error },
          { label: 'recolte_entries', critical: true, error: recRes.error },
          { label: 'ouvriers', critical: true, error: ouvRes.error },
          { label: 'taches', critical: false, error: tchRes.error },
          { label: 'serres', critical: false, error: serRes.error },
          { label: 'domaines', critical: false, error: domRes.error },
        ],
      });

      if (!ptRes.error && Array.isArray(ptRes.data)) setRemotePointages(ptRes.data as Pointage[]);
      if (!affRes.error && Array.isArray(affRes.data)) setRemoteAffectations(affRes.data as AffectationTache[]);
      if (!recRes.error && Array.isArray(recRes.data)) setRemoteRecoltes(recRes.data as RecolteEntry[]);
      if (!ouvRes.error && Array.isArray(ouvRes.data)) setRemoteOuvriers(ouvRes.data as Ouvrier[]);
      if (!tchRes.error && Array.isArray(tchRes.data)) setRemoteTaches(tchRes.data as Tache[]);
      if (!serRes.error && Array.isArray(serRes.data)) setRemoteSerres(serRes.data as Serre[]);
      if (!domRes.error && Array.isArray(domRes.data)) setRemoteDomaines(domRes.data as Domaine[]);

      if (classified.hasError) {
        setRemoteLoadError({
          message: classified.userMessage!,
          details: classified.technicalDetails,
        });
        setRemoteVerified(false);
      } else {
        setRemoteLoadError(null);
        setRemoteVerified(true);
      }

      // Pousser d'abord les éventuelles modifications paiement en attente hors ligne (admin uniquement)
      if (!isReadOnly) {
        await flushPaiementSyncQueue(currentUser, companyId, supabase).catch((err) => {
          console.warn('[ExportPaiementView] Échec flush file paiement:', err);
        });
      }

      // Synchronisation non-destructive des tarifs Admin, historique figé et ajustements du jour
      const [tarSync, snapSync, daySync] = await Promise.all([
        syncLoadPaiementTariffsFromSupabase(companyId, supabase),
        syncLoadPaiementSnapshotsFromSupabase(companyId, supabase),
        syncLoadPaiementDayOverridesFromSupabase(companyId, selectedDate, supabase),
      ]);
      if (tarSync.ok) {
        setSavedTariffs(tarSync.config);
        setDraftTariffs(tarSync.config);
      }
      if (snapSync.snapshots.length > 0) {
        setExportHistory(snapSync.snapshots);
      }
      if (daySync.ok) {
        setHoursOverrides(daySync.hoursOverrides);
        setVarietyOverrides(daySync.varietyOverrides);
      }
    } catch (err: unknown) {
      const classified = classifySupabaseLoadErrors({
        hasSession: true,
        thrownError: err,
      });
      setRemoteLoadError({
        message: classified.userMessage!,
        details: classified.technicalDetails,
      });
      setRemoteVerified(false);
    } finally {
      setLoadingRemote(false);
    }
  }, [canView, isReadOnly, currentUser, companyId, selectedDate]);

  useEffect(() => {
    loadReadOnlyFromSupabase();
  }, [loadReadOnlyFromSupabase]);

  const mergedOuvriers = useMemo<Ouvrier[]>(() => {
    const rawLocal = allOuvriers?.length ? allOuvriers : storage.getOuvriers(companyId);
    const localList = rawLocal.filter((w) => !w.company_id || w.company_id === companyId);
    const remoteList = remoteOuvriers.filter((w) => !w.company_id || w.company_id === companyId);
    const hasNonDemoLocal = localList.some((w) => !isProvisionalDemoWorker(w));
    const hasRemote = remoteList.length > 0;

    const byNum = new Map<number, Ouvrier>();
    const extras: Ouvrier[] = [];

    for (const w of localList) {
      if (!w) continue;
      if (hasRemote && !hasNonDemoLocal && isProvisionalDemoWorker(w)) continue;
      if (w.numero && Number(w.numero) > 0) byNum.set(Number(w.numero), w);
      else extras.push(w);
    }

    for (const rw of remoteList) {
      if (!rw) continue;
      if (rw.numero && Number(rw.numero) > 0) {
        const existing = byNum.get(Number(rw.numero));
        if (!existing || isProvisionalDemoWorker(existing) || hasRemote) {
          byNum.set(Number(rw.numero), rw);
        }
      } else {
        extras.push(rw);
      }
    }

    return [...Array.from(byNum.values()), ...extras];
  }, [allOuvriers, remoteOuvriers, companyId, storageTick]);

  const mergedTaches = useMemo<Tache[]>(() => {
    const map = new Map<string, Tache>();
    [...(taches || []), ...(storage.getTaches(companyId) || []), ...remoteTaches].forEach((t) => {
      if (t?.id && (!t.company_id || t.company_id === companyId)) map.set(t.id, t);
    });
    return Array.from(map.values());
  }, [taches, remoteTaches, companyId, storageTick]);

  const mergedDomaines = useMemo<Domaine[]>(() => {
    const map = new Map<string, Domaine>();
    [...(domaines || []), ...(storage.getDomaines(companyId) || []), ...remoteDomaines].forEach((d: any) => {
      if (d?.id && (!d.company_id || d.company_id === companyId)) map.set(d.id, d);
    });
    return Array.from(map.values()).sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }, [domaines, remoteDomaines, companyId, storageTick]);

  const mergedSerres = useMemo<Serre[]>(() => {
    const map = new Map<string, Serre>();
    [...(serres || []), ...(storage.getSerres(companyId) || []), ...remoteSerres].forEach((s) => {
      if (s?.id && (!s.company_id || s.company_id === companyId)) map.set(s.id, s);
    });
    return Array.from(map.values());
  }, [serres, remoteSerres, companyId, storageTick]);

  const mergedPointages = useMemo<Pointage[]>(() => {
    const localPtgs = storage.getPointages(companyId, selectedDate);
    const byKey = new Map<string, Pointage>();
    [...remotePointages, ...localPtgs].forEach((p) => {
      if (!p || p.date !== selectedDate) return;
      if (p.company_id && p.company_id !== companyId) return;
      const baseKey = p.ouvrier_id
        ? `id:${p.ouvrier_id}`
        : p.numero_ouvrier && Number(p.numero_ouvrier) > 0
        ? `num:${p.numero_ouvrier}`
        : `ptg:${p.id}`;
      const domKey = (p.domaine_id || defaultDomaineId || 'dom_d2').trim();
      const k = `${baseKey}__dom:${domKey}`;
      const prev = byKey.get(k);
      if (!prev || Number(p.timestamp || 0) >= Number(prev.timestamp || 0)) {
        byKey.set(k, p);
      }
    });
    return Array.from(byKey.values());
  }, [companyId, selectedDate, defaultDomaineId, remotePointages, storageTick]);

  const mergedAffectations = useMemo<AffectationTache[]>(() => {
    const localAffs = storage.getAffectations(companyId, selectedDate);
    const byId = new Map<string, AffectationTache>();
    [...remoteAffectations, ...localAffs].forEach((a) => {
      if (!a || a.date !== selectedDate) return;
      if (a.company_id && a.company_id !== companyId) return;
      const k = a.id || `${a.ouvrier_id}_${a.tache_id}_${a.domaine_id}_${a.serre_id}`;
      byId.set(k, a);
    });
    return Array.from(byId.values());
  }, [companyId, selectedDate, remoteAffectations, storageTick]);

  const mergedRecoltes = useMemo<RecolteEntry[]>(() => {
    const localRecs = (allRecoltes?.length ? allRecoltes : storage.getRecoltes(companyId)).filter(
      (r) => r.date === selectedDate && (!r.company_id || r.company_id === companyId)
    );
    const byId = new Map<string, RecolteEntry>();
    [...remoteRecoltes, ...localRecs].forEach((r) => {
      if (!r || r.date !== selectedDate) return;
      if (r.company_id && r.company_id !== companyId) return;
      byId.set(r.id, r);
    });
    return Array.from(byId.values());
  }, [allRecoltes, remoteRecoltes, companyId, selectedDate, storageTick]);

  const scopedTacheSerresConfigs = useMemo(
    () => (tacheSerresConfigs || []).filter((c) => !c.company_id || c.company_id === companyId),
    [tacheSerresConfigs, companyId]
  );

  const preview = useMemo(() => {
    return buildPaiementRows({
      companyId,
      dateIso: selectedDate,
      domaineFilter,
      ouvriers: mergedOuvriers,
      taches: mergedTaches,
      domaines: mergedDomaines,
      serres: mergedSerres,
      pointages: mergedPointages,
      affectations: mergedAffectations,
      recoltes: mergedRecoltes,
      tacheSerresConfigs: scopedTacheSerresConfigs,
      defaultDomaineId,
      tariffs: savedTariffs,
      hoursOverrides,
      varietyOverrides,
      manualAmountOverrides: manualPaymentAmounts,
      respectFrozenSnapshot: true,
    });
  }, [
    companyId,
    selectedDate,
    domaineFilter,
    mergedOuvriers,
    mergedTaches,
    mergedDomaines,
    mergedSerres,
    mergedPointages,
    mergedAffectations,
    mergedRecoltes,
    scopedTacheSerresConfigs,
    defaultDomaineId,
    savedTariffs,
    hoursOverrides,
    varietyOverrides,
    manualPaymentAmounts,
    exportHistory,
  ]);

  if (!canView) {
    return (
      <div className="bg-white rounded-2xl p-6 text-center border border-amber-300 shadow-xs space-y-3">
        <div className="w-12 h-12 bg-amber-100 text-amber-800 rounded-2xl flex items-center justify-center mx-auto">
          <ShieldAlert className="w-7 h-7" />
        </div>
        <h2 className="font-bold text-slate-900 text-base">Accès strictement réservé à l’Administrateur</h2>
        <p className="text-xs text-slate-600 leading-relaxed">
          Le module EXPORT PAIEMENT EXCEL et les paramètres de tarifs sont réservés au compte Administrateur et au rôle Lecteur.
        </p>
      </div>
    );
  }

  const handleImportTemplateFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isReadOnly) return;
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const ab = await file.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const check = await validatePaiementExcelTemplate(bytes);
      if (!check.valid) {
        setTemplateStatus({
          state: 'invalid',
          source: 'none',
          message: check.error || 'Fichier modèle Excel invalide.',
        });
        setExportFeedback({
          type: 'error',
          message: check.error || 'Modèle Excel refusé (21 colonnes exactes sur feuille "Pointage" requises).',
        });
        return;
      }

      try {
        localStorage.setItem(PAIEMENT_TEMPLATE_STORAGE_KEY, uint8ToBase64(bytes));
      } catch {
        // Quota localStorage éventuel : mémoire active conservée
      }
      setTemplateBuffer(bytes);
      setTemplateStatus({
        state: 'ready',
        source: 'local',
        message: `Modèle original "${file.name}" validé et prêt (21 colonnes · feuille "Pointage").`,
      });
      setExportFeedback(null);
    } catch {
      setTemplateStatus({
        state: 'invalid',
        source: 'none',
        message: 'Impossible de lire le fichier .xlsx sélectionné.',
      });
    }
  };

  const handleSaveTariffs = async (overrideDraft?: PaiementTariffsConfig) => {
    if (isReadOnly) return;
    const configToSave = overrideDraft || draftTariffs;
    if (
      !Number.isFinite(configToSave.chariotQuantiteRef) ||
      configToSave.chariotQuantiteRef <= 0 ||
      !Number.isFinite(configToSave.transfertCaisseQuantiteRef) ||
      configToSave.transfertCaisseQuantiteRef <= 0
    ) {
      setTariffFeedback({
        type: 'error',
        message: 'La quantité de référence (Chariot / Transfert Caisse) doit être strictement supérieure à 0.',
      });
      return;
    }

    const res = await syncSavePaiementTariffsToSupabase(
      currentUser,
      companyId,
      configToSave,
      isSupabaseConfigured ? supabase : null
    );
    if (res.success && res.config) {
      setSavedTariffs(res.config);
      setDraftTariffs(res.config);
      setTariffFeedback({
        type: 'success',
        message: res.syncedToSupabase
          ? `Tarifs enregistrés et synchronisés (v${res.config.version}). Ils s'appliquent aux prochains exports ; l'historique figé reste inchangé.`
          : `Tarifs enregistrés localement (v${res.config.version}). ${res.syncError ? `Synchro distante différée : ${res.syncError}` : 'Ils s’appliquent aux prochains exports.'}`,
      });
    } else {
      setTariffFeedback({
        type: 'error',
        message: res.error || 'Erreur lors de la sauvegarde des tarifs.',
      });
    }
  };

  const resetCustomRuleForm = () => {
    setEditingCustomKey(null);
    setCustomRuleSelectedTacheId('');
    setCustomRuleLabel('');
    setCustomRuleMode('FORFAIT_JOUR');
    setCustomRuleValue('');
    setCustomRuleUnite('');
    setCustomRuleQuantiteRef('400');
    setCustomRuleCoeff('');
  };

  const handleSaveCustomRule = async () => {
    if (isReadOnly) return;
    const linkedTask = mergedTaches.find((t) => t.id === customRuleSelectedTacheId);
    const label = (customRuleLabel || linkedTask?.nom || '').trim();
    const key = (editingCustomKey || linkedTask?.id || label).trim();
    if (!key || !label) {
      setTariffFeedback({
        type: 'error',
        message: 'Sélectionnez une tâche ou saisissez un libellé pour la règle personnalisée.',
      });
      return;
    }
    const valNum = Number(customRuleValue.replace(',', '.'));
    if (!Number.isFinite(valNum) || valNum < 0) {
      setTariffFeedback({
        type: 'error',
        message: 'Montant/tarif invalide pour la règle personnalisée.',
      });
      return;
    }
    const qRefNum = Number(customRuleQuantiteRef.replace(',', '.'));
    if (customRuleMode === 'CAISSE_SEUIL' && (!Number.isFinite(qRefNum) || qRefNum <= 0)) {
      setTariffFeedback({
        type: 'error',
        message: 'La quantité de référence du seuil doit être supérieure à 0.',
      });
      return;
    }
    const coeffNum = customRuleCoeff.trim()
      ? Number(customRuleCoeff.replace(',', '.'))
      : undefined;
    if (customRuleMode === 'RECOLTE_COEFF' && coeffNum !== undefined && (!Number.isFinite(coeffNum) || coeffNum < 0)) {
      setTariffFeedback({
        type: 'error',
        message: 'Coefficient invalide.',
      });
      return;
    }

    const existingRule = draftTariffs.customTaskTariffs?.[key];
    const newRule: CustomTaskTariffRule = {
      tacheKey: key,
      label,
      mode: customRuleMode,
      value: valNum,
      unite: customRuleUnite.trim() || undefined,
      quantiteRef: customRuleMode === 'CAISSE_SEUIL' ? qRefNum : undefined,
      coefficient:
        customRuleMode === 'RECOLTE_COEFF'
          ? coeffNum !== undefined
            ? coeffNum
            : valNum
          : undefined,
      actif: existingRule ? existingRule.actif !== false : true,
    };

    const nextDraft: PaiementTariffsConfig = {
      ...draftTariffs,
      customTaskTariffs: {
        ...(draftTariffs.customTaskTariffs || {}),
        [key]: newRule,
      },
    };
    setDraftTariffs(nextDraft);
    resetCustomRuleForm();
    await handleSaveTariffs(nextDraft);
  };

  const handleToggleCustomRuleActive = async (key: string) => {
    if (isReadOnly) return;
    const existing = draftTariffs.customTaskTariffs?.[key];
    if (!existing) return;
    const nextDraft: PaiementTariffsConfig = {
      ...draftTariffs,
      customTaskTariffs: {
        ...(draftTariffs.customTaskTariffs || {}),
        [key]: {
          ...existing,
          actif: existing.actif === false,
        },
      },
    };
    setDraftTariffs(nextDraft);
    await handleSaveTariffs(nextDraft);
  };

  const handleEditCustomRule = (key: string, rule: CustomTaskTariffRule) => {
    setEditingCustomKey(key);
    const linkedTask = mergedTaches.find(
      (t) => t.id === rule.tacheKey || t.nom === rule.label || t.code === rule.tacheKey
    );
    setCustomRuleSelectedTacheId(linkedTask?.id || '');
    setCustomRuleLabel(rule.label || '');
    setCustomRuleMode(rule.mode);
    setCustomRuleValue(String(rule.value ?? ''));
    setCustomRuleUnite(rule.unite || '');
    setCustomRuleQuantiteRef(String(rule.quantiteRef || 400));
    setCustomRuleCoeff(rule.coefficient !== undefined ? String(rule.coefficient) : '');
  };

  const handleResetTariffs = async () => {
    if (isReadOnly) return;
    const res = resetPaiementTariffsToDefaults(currentUser, companyId);
    if (res.success && res.config) {
      setSavedTariffs(res.config);
      setDraftTariffs(res.config);
      await syncSavePaiementTariffsToSupabase(
        currentUser,
        companyId,
        res.config,
        isSupabaseConfigured ? supabase : null
      );
      setTariffFeedback({
        type: 'success',
        message: 'Tarifs réinitialisés aux valeurs officielles par défaut.',
      });
    }
  };

  const handleManualDraftChange = (rowKey: string, val: string) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    setManualDraftInputs((prev) => ({ ...prev, [rowKey]: val }));
    setManualValidationErrors((prev) => {
      if (!prev[rowKey]) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    setManualPaymentAmounts((prev) => {
      if (!prev[rowKey]) return prev;
      const next = { ...prev };
      delete next[rowKey];
      saveManualAmountsForDate(companyId, selectedDate, next);
      return next;
    });
  };

  const handleValidateManualPayment = (rowKey: string) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const raw = (manualDraftInputs[rowKey] ?? '').replace(',', '.').trim();
    const amount = Number(raw);
    if (!raw || !Number.isFinite(amount) || amount < 0) {
      const errMsg =
        "Veuillez saisir un montant valide (>= 0 DH) pour l'ouvrier n°35 avant de cliquer sur Valider manuellement.";
      setManualValidationErrors((prev) => ({
        ...prev,
        [rowKey]: errMsg,
      }));
      setExportFeedback({
        type: 'error',
        message: errMsg,
      });
      return;
    }
    setManualValidationErrors((prev) => {
      if (!prev[rowKey]) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    setExportFeedback(null);
    setManualPaymentAmounts((prev) => {
      const next = {
        ...prev,
        [rowKey]: {
          amount: roundPaiementAmount(amount),
          validated: true,
          validatedAt: new Date().toISOString(),
        },
      };
      saveManualAmountsForDate(companyId, selectedDate, next);
      return next;
    });
  };

  const handleResetManualValidation = (rowKey: string) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    setManualValidationErrors((prev) => {
      if (!prev[rowKey]) return prev;
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    setManualPaymentAmounts((prev) => {
      const next = { ...prev };
      delete next[rowKey];
      saveManualAmountsForDate(companyId, selectedDate, next);
      return next;
    });
  };

  const handleExportExcel = async (snapshotStatus: PaiementSnapshotStatus = 'VALIDÉE') => {
    if (isReadOnly) return;
    if (preview.isHistoricalFrozen && preview.frozenSnapshot) {
      await handleReexportSnapshot(preview.frozenSnapshot);
      return;
    }
    if (exportBlockingReasons.length > 0) {
      clearLastExportFile();
      setExportFeedback({
        type: 'error',
        message: `Export bloqué : ${exportBlockingReasons.join(' · ')}`,
      });
      return;
    }
    setIsExporting(true);
    setExportFeedback(null);
    clearLastExportFile();
    try {
      const res = await exportPaiementExcel({
        companyId,
        preview,
        domaineFilter,
        domaines: mergedDomaines,
        currentUser,
        templateBuffer,
        includeTotauxSheet: true,
        persistSnapshot: true,
        snapshotStatus,
      });
      if (res.success) {
        setExportHistory(loadPaiementExportHistory(companyId));
        updateLastExportFile(res.buffer, res.filename);
        const baseMsg = `${
          snapshotStatus === 'BROUILLON'
            ? 'Brouillon recalculé et exporté'
            : 'Export VALIDÉE définitivement figé'
        } : ${res.filename} (${res.totalLignes} ligne(s) · ${formatDHDisplay(res.grandTotalDH)} DH)`;
        setExportFeedback({
          type: 'success',
          message: res.warning ? `${baseMsg} — Attention : ${res.warning}` : baseMsg,
        });
        if (res.snapshot) {
          void syncSavePaiementSnapshotToSupabase(
            currentUser,
            res.snapshot,
            isSupabaseConfigured ? supabase : null
          ).catch((err) => {
            console.warn('[ExportPaiementView] Échec synchro snapshot vers Supabase:', err);
          });
        }
      } else {
        setExportFeedback({
          type: 'error',
          message: res.error || 'Échec de l’export Excel.',
        });
      }
    } catch (err: unknown) {
      setExportFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Erreur inattendue lors de l’export Excel.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleReexportSnapshot = async (snapshot: PaiementExportSnapshot) => {
    if (!templateBuffer) {
      clearLastExportFile();
      setExportFeedback({
        type: 'error',
        message: `Téléchargement bloqué : le modèle Excel original "${PAIEMENT_TEMPLATE_FILENAME}" est manquant ou en cours de chargement.`,
      });
      return;
    }
    setReexportingId(snapshot.id);
    setExportFeedback(null);
    clearLastExportFile();
    try {
      const res = await reexportPaiementSnapshotExcel({
        snapshot,
        currentUser,
        templateBuffer,
        includeTotauxSheet: true,
      });
      if (res.success) {
        updateLastExportFile(res.buffer, res.filename);
        setExportFeedback({
          type: 'success',
          message: `Snapshot historique téléchargé à l'identique : ${res.filename} (${res.totalLignes} ligne(s) · ${formatDHDisplay(res.grandTotalDH)} DH)`,
        });
      } else {
        setExportFeedback({
          type: 'error',
          message: res.error || 'Impossible de re-télécharger ce snapshot.',
        });
      }
    } catch (err: unknown) {
      setExportFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Erreur inattendue lors du téléchargement du snapshot.',
      });
    } finally {
      setReexportingId(null);
    }
  };

  const handleVarietyChoice = (rowKey: string, variety: RecolteVarietyChoice) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const next = { ...varietyOverrides, [rowKey]: variety };
    setVarietyOverrides(next);
    saveVarietyOverridesForDate(companyId, selectedDate, next);
    syncSavePaiementDayOverrideToSupabase(
      currentUser,
      companyId,
      selectedDate,
      'variety',
      rowKey,
      { choice: variety },
      isSupabaseConfigured ? supabase : null
    ).catch((err) => {
      console.warn('[ExportPaiementView] Échec synchro variety override:', err);
    });
  };

  const isCrateMode = (mode: PaiementTariffMode): boolean =>
    mode === 'CAISSE_SEUIL' || mode === 'RECOLTE_COEFF' || mode === 'RECOLTE_UNITE';

  const patchRowOverride = (rowKey: string, patch: Partial<PaiementHoursOverride>) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const current = hoursOverrides[rowKey] || {};
    const merged: PaiementHoursOverride = { ...current, ...patch };
    (Object.keys(merged) as Array<keyof PaiementHoursOverride>).forEach((k) => {
      if (merged[k] === undefined || merged[k] === '') {
        delete merged[k];
      }
    });
    const next = {
      ...hoursOverrides,
      [rowKey]: merged,
    };
    setHoursOverrides(next);
    saveHoursOverridesForDate(companyId, selectedDate, next);
    syncSavePaiementDayOverrideToSupabase(
      currentUser,
      companyId,
      selectedDate,
      'hours',
      rowKey,
      merged,
      isSupabaseConfigured ? supabase : null
    ).catch((err) => {
      console.warn('[ExportPaiementView] Échec synchro hours override:', err);
    });
  };

  const handleQuickSaveCaisses = (rowKey: string, requirePositive: boolean) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const raw = (quickCaissesDrafts[rowKey] ?? '').replace(',', '.').trim();
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed) || (requirePositive ? parsed <= 0 : parsed < 0)) {
      setQuickFixFeedback((prev) => ({
        ...prev,
        [rowKey]: requirePositive
          ? 'Veuillez saisir un nombre de caisses strictement supérieur à 0.'
          : 'Veuillez saisir un nombre de caisses valide (>= 0).',
      }));
      return;
    }
    setQuickFixFeedback((prev) => {
      const next = { ...prev };
      delete next[rowKey];
      return next;
    });
    patchRowOverride(rowKey, { caisses: parsed });
  };

  const matchSerreId = (token: string): string => {
    const clean = token.trim();
    if (!clean) return '';
    if (clean === PAIEMENT_ALL_SERRES_LABEL || clean === '__ALL__') {
      return PAIEMENT_ALL_SERRES_LABEL;
    }
    const found = mergedSerres.find(
      (s) =>
        s.id === clean ||
        s.code?.toUpperCase() === clean.toUpperCase() ||
        s.nom?.toUpperCase() === clean.toUpperCase()
    );
    if (found) return found.id;
    const m = clean.match(/S0*(\d+)$/i);
    if (m) {
      const num = parseInt(m[1], 10);
      const byNum = mergedSerres.find((s) => s.ordre === num);
      if (byNum) return byNum.id;
    }
    return clean;
  };

  const toggleEditSerre = (idOrAll: string) => {
    setEditSerreIds((prev) => {
      if (idOrAll === PAIEMENT_ALL_SERRES_LABEL) {
        return prev.includes(PAIEMENT_ALL_SERRES_LABEL) ? [] : [PAIEMENT_ALL_SERRES_LABEL];
      }
      const withoutAll = prev.filter((x) => x !== PAIEMENT_ALL_SERRES_LABEL);
      return withoutAll.includes(idOrAll)
        ? withoutAll.filter((x) => x !== idOrAll)
        : [...withoutAll, idOrAll];
    });
  };

  const openRowEditor = (row: (typeof preview.rows)[number]) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const existingOvr = hoursOverrides[row.rowKey];
    setEditingRowKey(row.rowKey);
    setEditHeureDeb(row.heureDeb || '07:00');
    setEditHeureFin(row.heureFin || '16:00');
    setEditPause(row.dureeRep === '' ? '0' : String(row.dureeRep));
    const currentCaisses = existingOvr?.caisses ?? row.quantiteMetrique;
    setEditCaisses(currentCaisses !== undefined && currentCaisses !== '' ? String(currentCaisses) : '');

    let initialSerres: string[] = [];
    if (Array.isArray(existingOvr?.serreIds) && existingOvr.serreIds.length > 0) {
      initialSerres = existingOvr.serreIds.map(matchSerreId).filter(Boolean);
    } else if (existingOvr?.serreId) {
      initialSerres = existingOvr.serreId
        .split(/[,+]/)
        .map(matchSerreId)
        .filter(Boolean);
    } else if (
      row.serreId === PAIEMENT_ALL_SERRES_LABEL &&
      (!row.serreCodes || row.serreCodes.length === 0)
    ) {
      initialSerres = [PAIEMENT_ALL_SERRES_LABEL];
    } else if (Array.isArray(row.serreCodes) && row.serreCodes.length > 0) {
      initialSerres = row.serreCodes.map(matchSerreId).filter(Boolean);
    } else if (row.serreId) {
      initialSerres = [matchSerreId(row.serreId)].filter(Boolean);
    }
    setEditSerreIds(Array.from(new Set(initialSerres)));
    setEditTacheId(existingOvr?.tacheId || row.tacheId || '');
    setEditDomaineId(existingOvr?.domaineId || row.domaineId || '');
    setQuickFixFeedback((prev) => {
      if (!prev[row.rowKey]) return prev;
      const next = { ...prev };
      delete next[row.rowKey];
      return next;
    });
  };

  const saveRowHours = (row: (typeof preview.rows)[number]) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const allowCaissesOverride = isCrateMode(row.mode);
    const pauseNum = Math.max(0, Number(editPause) || 0);
    const existing = hoursOverrides[row.rowKey] || {};

    let nextCaisses: number | undefined = existing.caisses;
    if (allowCaissesOverride) {
      if (editCaisses.trim() !== '') {
        const parsedCaisses = Number(editCaisses.replace(',', '.'));
        if (!Number.isFinite(parsedCaisses) || parsedCaisses < 0) {
          setQuickFixFeedback((prev) => ({
            ...prev,
            [row.rowKey]: 'Nombre de caisses invalide (>= 0 requis).',
          }));
          return;
        }
        nextCaisses = parsedCaisses;
      } else {
        nextCaisses = undefined;
      }
    }

    const cleanedSerreIds = Array.from(new Set(editSerreIds.map((s) => s.trim()).filter(Boolean)));

    const overridePayload: PaiementHoursOverride = {
      ...existing,
      heureDeb: editHeureDeb || '07:00',
      heureFin: editHeureFin || '16:00',
      dureeRep: pauseNum,
      caisses: nextCaisses,
      serreId: undefined,
      serreIds: cleanedSerreIds.length > 0 ? cleanedSerreIds : undefined,
      tacheId: editTacheId && editTacheId !== row.tacheId ? editTacheId : existing.tacheId,
      domaineId: editDomaineId && editDomaineId !== row.domaineId ? editDomaineId : existing.domaineId,
    };

    delete overridePayload.serreId;
    if (!overridePayload.serreIds) delete overridePayload.serreIds;
    if (!overridePayload.tacheId) delete overridePayload.tacheId;
    if (!overridePayload.domaineId) delete overridePayload.domaineId;
    if (overridePayload.caisses === undefined) delete overridePayload.caisses;

    setQuickFixFeedback((prev) => {
      const next = { ...prev };
      delete next[row.rowKey];
      return next;
    });

    const next = {
      ...hoursOverrides,
      [row.rowKey]: overridePayload,
    };
    setHoursOverrides(next);
    saveHoursOverridesForDate(companyId, selectedDate, next);
    setEditingRowKey(null);
    syncSavePaiementDayOverrideToSupabase(
      currentUser,
      companyId,
      selectedDate,
      'hours',
      row.rowKey,
      overridePayload,
      isSupabaseConfigured ? supabase : null
    ).catch((err) => {
      console.warn('[ExportPaiementView] Échec synchro hours override:', err);
    });
  };

  const clearRowHours = (rowKey: string) => {
    if (isReadOnly || preview.isHistoricalFrozen) return;
    const next = { ...hoursOverrides };
    delete next[rowKey];
    setHoursOverrides(next);
    saveHoursOverridesForDate(companyId, selectedDate, next);
    setEditingRowKey(null);
    setQuickFixFeedback((prev) => {
      if (!prev[rowKey]) return prev;
      const copy = { ...prev };
      delete copy[rowKey];
      return copy;
    });
    syncSavePaiementDayOverrideToSupabase(
      currentUser,
      companyId,
      selectedDate,
      'hours',
      rowKey,
      null,
      isSupabaseConfigured ? supabase : null
    ).catch((err) => {
      console.warn('[ExportPaiementView] Échec suppression hours override:', err);
    });
  };

  const handleTariffInput = (key: keyof typeof DEFAULT_PAIEMENT_TARIFFS, raw: string) => {
    const cleaned = raw.replace(',', '.');
    const num = cleaned === '' ? 0 : Number(cleaned);
    setDraftTariffs((prev) => ({
      ...prev,
      [key]: Number.isFinite(num) && num >= 0 ? num : 0,
    }));
  };

  const manualValidationRows = preview.rows.filter((r) => r.requiresManualPaymentValidation);

  const exportBlockingReasons: string[] = [];
  if (templateStatus.state === 'loading') {
    exportBlockingReasons.push('Chargement du modèle Excel original en cours...');
  } else if (templateStatus.state !== 'ready' || !templateBuffer) {
    exportBlockingReasons.push(
      `Modèle Excel original "${PAIEMENT_TEMPLATE_FILENAME}" manquant ou invalide (utilisez "Importer .xlsx" ci-dessus).`
    );
  }
  if (preview.rows.length > 0 && !preview.isHistoricalFrozen) {
    preview.rows.forEach((r) => {
      if (r.needsVarietySelection) {
        exportBlockingReasons.push(
          `${r.nomOuvrier} (${r.DT}) : sélection de variété requise (Cerise ou Ronde) dans la fiche ci-dessous.`
        );
      }
      if (r.missingQuantityBlocked) {
        exportBlockingReasons.push(
          `${r.nomOuvrier} (${r.DT}) : nombre de caisses (> 0) requis pour ${r.tache} dans la fiche ci-dessous.`
        );
      }
      if (r.manualPaymentBlocked) {
        exportBlockingReasons.push(
          `${r.ouvrierId || `n°${r.numeroOuvrier}`} (${r.nomOuvrier} · ${r.DT}) : saisissez le montant puis cliquez sur "Valider manuellement".`
        );
      }
    });
  }

  const canRunExport =
    !isExporting &&
    preview.rows.length > 0 &&
    exportBlockingReasons.length === 0;

  return (
    <div className="space-y-3 pb-24">
      <input
        ref={fileInputRef}
        type="file"
        accept=".xlsx"
        onChange={handleImportTemplateFile}
        className="hidden"
      />

      {/* En-tête principal */}
      <section className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-emerald-800 text-white flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base font-black tracking-tight text-slate-900">
                EXPORT PAIEMENT EXCEL
              </h1>
              <p className="text-xs text-slate-600">
                Calcul automatique depuis Pointage Matin (lecture seule)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadReadOnlyFromSupabase}
            disabled={loadingRemote}
            className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
            title="Actualiser depuis Pointage Matin"
          >
            <RefreshCw className={`w-4 h-4 ${loadingRemote ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Statut du modèle Excel original (.xlsx) obligatoire */}
        <div
          className={`rounded-xl border p-3 text-xs flex items-center justify-between gap-2 ${
            templateStatus.state === 'ready'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-300 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            {templateStatus.state === 'ready' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <p className="font-bold">Modèle Excel original (21 colonnes)</p>
              <p className="text-[11px] opacity-90 break-words">{templateStatus.message}</p>
            </div>
          </div>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-bold text-[11px] flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{templateStatus.state === 'ready' ? 'Remplacer .xlsx' : 'Importer .xlsx'}</span>
            </button>
          )}
        </div>

        {/* Alerte explicite d'erreur Supabase (jamais de faux vide silencieux) */}
        {remoteLoadError && (
          <div className="rounded-xl bg-red-50 border border-red-300 p-3 text-xs text-red-950 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 font-bold">
                <WifiOff className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <span>{remoteLoadError.message}</span>
              </div>
              <button
                type="button"
                onClick={loadReadOnlyFromSupabase}
                disabled={loadingRemote}
                className="min-h-[34px] px-2.5 rounded-lg bg-red-700 hover:bg-red-800 text-white font-bold text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingRemote ? 'animate-spin' : ''}`} />
                <span>Réessayer</span>
              </button>
            </div>
            {preview.rows.length > 0 && (
              <p className="text-[11px] font-semibold text-amber-900 bg-amber-100/80 border border-amber-300 rounded-lg px-2 py-1">
                Attention : les lignes ci-dessous proviennent uniquement du cache local (données locales non vérifiées / non synchronisées).
              </p>
            )}
            {remoteLoadError.details.length > 0 && (
              <p className="text-[11px] text-red-800">
                Détail technique : {remoteLoadError.details[0]}
              </p>
            )}
          </div>
        )}

        {/* Sélecteurs Date + Domaine */}
        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              Date de pointage
            </label>
            <div className="relative">
              <Calendar className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => onSelectDate(e.target.value)}
                className="w-full min-h-[44px] pl-9 pr-2.5 rounded-xl border border-slate-300 bg-slate-50 text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-600 focus:bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">
              Domaine
            </label>
            <select
              value={domaineFilter}
              onChange={(e) => setDomaineFilter(e.target.value)}
              className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-slate-50 text-sm font-bold text-slate-900 focus:outline-none focus:border-emerald-600 focus:bg-white"
            >
              {DOMAINE_FILTER_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt === 'ALL' ? 'Tous les domaines' : `Domaine ${opt}`}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Indicateur historique figé VALIDÉE (strictement immuable) */}
        {preview.isHistoricalFrozen && preview.frozenSnapshot && (
          <div className="space-y-2">
            <div className="rounded-xl bg-slate-900 text-white p-3 flex items-start gap-2.5 text-xs">
              <Lock className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Paiement VALIDÉE figé (strictement immuable · non-rétroactif)</p>
                <p className="text-slate-300 text-[11px] mt-0.5">
                  Validé le {new Date(preview.frozenSnapshot.exportedAt).toLocaleString('fr-FR')} par{' '}
                  {preview.frozenSnapshot.exportedByNom}. Aucune modification ni aucun nouveau pointage ne modifie cet export validé.
                </p>
              </div>
            </div>
            {preview.newDataDetectedSinceLastExport && (
              <div className="rounded-xl bg-amber-50 border border-amber-300 text-amber-950 p-2.5 text-[11px] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  <strong>Nouvelles données détectées après validation :</strong>{' '}
                  {preview.snapshotDiffSummary || `${preview.newPointagesCountSinceSnapshot || 0} élément(s)`}.
                  Cet export VALIDÉE reste intact pour éviter tout double paiement silencieux.
                </span>
              </div>
            )}
          </div>
        )}

        {/* Indicateur BROUILLON recalculable (ne bloque jamais les nouveaux pointages) */}
        {!preview.isHistoricalFrozen && preview.draftSnapshot && (
          <div className="rounded-xl bg-amber-50 border border-amber-300 text-amber-950 p-3 flex items-start justify-between gap-2.5 text-xs">
            <div className="flex items-start gap-2">
              <History className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">
                  Snapshot BROUILLON existant ({new Date(preview.draftSnapshot.exportedAt).toLocaleString('fr-FR')})
                </p>
                <p className="text-[11px] text-amber-900 mt-0.5">
                  {preview.newDataDetectedSinceLastExport
                    ? `Nouvelles données détectées depuis le brouillon (${preview.snapshotDiffSummary}). L'aperçu ci-dessous est recalculé en direct.`
                    : 'Le brouillon reste recalculable tant qu’il n’est pas validé définitivement.'}
                </p>
              </div>
            </div>
            {preview.newDataDetectedSinceLastExport && (
              <span className="shrink-0 text-[10px] font-black bg-amber-200 text-amber-950 px-2 py-0.5 rounded-md border border-amber-300">
                À jour / Recalculé
              </span>
            )}
          </div>
        )}

        {/* Chiffres clés */}
        <div className="grid grid-cols-3 gap-2 pt-1">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
            <p className="text-[11px] text-slate-500 font-semibold">Ouvriers présents</p>
            <p className="text-lg font-black text-slate-900 tabular-nums mt-0.5">
              {preview.totalOuvriersDistincts}
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5">
            <p className="text-[11px] text-slate-500 font-semibold">Tâches pointées</p>
            <p className="text-lg font-black text-slate-900 tabular-nums mt-0.5">
              {preview.rows.length}
            </p>
          </div>
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5">
            <p className="text-[11px] text-emerald-800 font-semibold">Total Paiement</p>
            <p className="text-lg font-black text-emerald-950 tabular-nums mt-0.5">
              {formatDHDisplay(preview.grandTotalDH)} <span className="text-xs font-bold">DH</span>
            </p>
          </div>
        </div>

        {/* Demande obligatoire du montant de paiement et validation manuelle pour l'ouvrier n°35 */}
        {manualValidationRows.length > 0 && !preview.isHistoricalFrozen && !isReadOnly && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2.5">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="text-xs font-black text-amber-950">
                  Validation manuelle requise — Ouvrier n°35
                </p>
                <p className="text-[11px] text-amber-900">
                  Saisissez le montant du paiement de l’ouvrier n°35 et validez manuellement avant de confirmer l’export.
                </p>
              </div>
            </div>

            <div className="space-y-2">
              {manualValidationRows.map((row) => {
                const validatedEntry = manualPaymentAmounts[row.rowKey];
                const isValidated = Boolean(validatedEntry?.validated);
                const draftVal =
                  manualDraftInputs[row.rowKey] ??
                  (isValidated ? String(validatedEntry.amount) : '');
                return (
                  <div
                    key={row.rowKey}
                    className={`rounded-xl border p-2.5 space-y-2 ${
                      isValidated
                        ? 'bg-emerald-50 border-emerald-300'
                        : 'bg-white border-amber-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-black text-emerald-900 tabular-nums mr-1.5">
                          {row.ouvrierId}
                        </span>
                        <span className="font-bold text-slate-900">{row.nomOuvrier}</span>
                        <span className="text-[11px] text-slate-600 ml-1.5">
                          · DT = {row.domaineShort} ({row.DT}) · {row.tache}
                        </span>
                      </div>
                      {isValidated ? (
                        <span className="text-[11px] font-black text-emerald-800 shrink-0">
                          Validé : {formatDHDisplay(validatedEntry.amount)} DH
                        </span>
                      ) : (
                        <span className="text-[11px] font-bold text-amber-800 shrink-0">
                          En attente
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        step="any"
                        min="0"
                        inputMode="decimal"
                        value={draftVal}
                        onChange={(e) => handleManualDraftChange(row.rowKey, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !isValidated) {
                            e.preventDefault();
                            handleValidateManualPayment(row.rowKey);
                          }
                        }}
                        placeholder="Montant du paiement n°35 (DH)"
                        aria-label={`Montant du paiement pour ${row.ouvrierId}`}
                        className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-black text-slate-900 tabular-nums focus:outline-none focus:border-emerald-600"
                      />
                      {isValidated ? (
                        <button
                          type="button"
                          onClick={() => handleResetManualValidation(row.rowKey)}
                          className="min-h-[40px] px-3 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs cursor-pointer shrink-0"
                        >
                          Modifier
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleValidateManualPayment(row.rowKey)}
                          className="min-h-[40px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Valider manuellement</span>
                        </button>
                      )}
                    </div>
                    {manualValidationErrors[row.rowKey] && (
                      <p className="text-[11px] font-bold text-red-700">
                        {manualValidationErrors[row.rowKey]}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Boutons Export Excel : VALIDÉE (immuable) ou BROUILLON (recalculable) */}
        {!isReadOnly && (
          <div className="space-y-2">
            {preview.isHistoricalFrozen && preview.frozenSnapshot ? (
              <button
                type="button"
                onClick={() => void handleReexportSnapshot(preview.frozenSnapshot!)}
                disabled={reexportingId === preview.frozenSnapshot.id}
                className={`w-full min-h-[48px] px-4 rounded-xl font-black text-sm flex items-center justify-center gap-2 transition active:scale-[0.99] cursor-pointer shadow-xs ${
                  !templateBuffer || reexportingId === preview.frozenSnapshot.id
                    ? 'bg-slate-200 text-slate-500'
                    : 'bg-slate-900 hover:bg-slate-800 text-white'
                }`}
              >
                <Download className="w-5 h-5" />
                <span>TÉLÉCHARGER L’EXPORT VALIDÉE FIGÉ (.xlsx)</span>
              </button>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleExportExcel('BROUILLON')}
                  disabled={isExporting || preview.rows.length === 0}
                  className={`w-full min-h-[46px] px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition active:scale-[0.99] border-2 ${
                    isExporting || preview.rows.length === 0
                      ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                      : !canRunExport
                      ? 'bg-amber-50/70 border-amber-300 text-amber-800 cursor-pointer'
                      : 'bg-amber-50 hover:bg-amber-100 border-amber-400 text-amber-950 cursor-pointer'
                  }`}
                >
                  <History className="w-4 h-4" />
                  <span>
                    {preview.draftSnapshot
                      ? 'RECALCULER & EXPORTER BROUILLON'
                      : 'EXPORTER EN BROUILLON (.xlsx)'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportExcel('VALIDÉE')}
                  disabled={isExporting || preview.rows.length === 0}
                  className={`w-full min-h-[46px] px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition active:scale-[0.99] shadow-xs ${
                    isExporting || preview.rows.length === 0
                      ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      : !canRunExport
                      ? 'bg-slate-300 text-slate-700 hover:bg-slate-400 cursor-pointer'
                      : 'bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer'
                  }`}
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {isExporting
                      ? 'Génération Excel en cours...'
                      : 'VALIDER & EXPORTER PAIEMENT (.xlsx)'}
                  </span>
                </button>
              </div>
            )}
            {!canRunExport &&
              !preview.isHistoricalFrozen &&
              preview.rows.length > 0 &&
              exportBlockingReasons.length > 0 && (
                <div className="rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 text-[11px] text-amber-950 space-y-1">
                  <p className="font-bold">Action(s) requise(s) avant l’export Excel :</p>
                  <ul className="list-disc pl-4 space-y-0.5">
                    {exportBlockingReasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                </div>
              )}
          </div>
        )}

        {exportFeedback && (
          <div
            className={`rounded-xl p-3 text-xs font-semibold flex flex-col gap-2 ${
              exportFeedback.type === 'success'
                ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                : 'bg-red-50 border border-red-200 text-red-900'
            }`}
          >
            <div className="flex items-start gap-2">
              {exportFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              )}
              <span>{exportFeedback.message}</span>
            </div>
            {exportFeedback.type === 'success' && lastExportFile && (
              <a
                href={lastExportFile.url}
                download={lastExportFile.filename}
                rel="noopener"
                className="inline-flex items-center justify-center gap-1.5 self-start min-h-[36px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Télécharger {lastExportFile.filename}</span>
              </a>
            )}
          </div>
        )}
      </section>

      {/* Paramètres des tarifs de paiement (Admin uniquement) */}
      {!isReadOnly && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTariffSettings((s) => !s)}
          className="w-full min-h-[52px] px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50 transition cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-slate-700" />
            <div>
              <h2 className="text-sm font-black text-slate-900">
                PARAMÈTRES DES TARIFS DE PAIEMENT
              </h2>
              <p className="text-[11px] text-slate-500">
                Version {savedTariffs.version} · Tarifs automatiques · Futurs exports uniquement
              </p>
            </div>
          </div>
          {showTariffSettings ? (
            <ChevronUp className="w-5 h-5 text-slate-500" />
          ) : (
            <ChevronDown className="w-5 h-5 text-slate-500" />
          )}
        </button>

        {showTariffSettings && (
          <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3">
            <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-xl p-2.5">
              Toute modification s’applique uniquement aux prochains exports. Les paiements déjà exportés restent figés sans recalcul rétroactif.
            </p>

            <div className="grid grid-cols-2 gap-2.5">
              <TariffInput
                label="Récolte Cerise"
                value={draftTariffs.recolteCeriseCoeff}
                unit="DH / caisse"
                onChange={(val) => handleTariffInput('recolteCeriseCoeff', val)}
              />
              <TariffInput
                label="Récolte Ronde"
                value={draftTariffs.recolteRondeTarif}
                unit="DH / caisse"
                onChange={(val) => handleTariffInput('recolteRondeTarif', val)}
              />
              <TariffInput
                label="TTT D2"
                value={draftTariffs.tttD2Heure}
                unit="DH / heure"
                onChange={(val) => handleTariffInput('tttD2Heure', val)}
              />
              <TariffInput
                label="TTT D3"
                value={draftTariffs.tttD3Heure}
                unit="DH / heure"
                onChange={(val) => handleTariffInput('tttD3Heure', val)}
              />
              <TariffInput
                label="Travail normal"
                value={draftTariffs.travailNormalJour}
                unit="DH / jour"
                onChange={(val) => handleTariffInput('travailNormalJour', val)}
              />
              <TariffInput
                label="Stationnaire"
                value={draftTariffs.stationnaireJour}
                unit="DH / jour"
                onChange={(val) => handleTariffInput('stationnaireJour', val)}
              />
              <TariffInput
                label="Gardien"
                value={draftTariffs.gardienJour}
                unit="DH / jour"
                onChange={(val) => handleTariffInput('gardienJour', val)}
              />
              <TariffInput
                label="Ébourgeonnage D5"
                value={draftTariffs.ebourgeonnageD5Jour}
                unit="DH / jour"
                onChange={(val) => handleTariffInput('ebourgeonnageD5Jour', val)}
              />
              <TariffInput
                label="Chariot (Tarif réf)"
                value={draftTariffs.chariotTarifRef}
                unit="DH"
                onChange={(val) => handleTariffInput('chariotTarifRef', val)}
              />
              <TariffInput
                label="Chariot (Qté réf)"
                value={draftTariffs.chariotQuantiteRef}
                unit="caisses"
                onChange={(val) => handleTariffInput('chariotQuantiteRef', val)}
              />
              <TariffInput
                label="Transfert Caisse (Tarif réf)"
                value={draftTariffs.transfertCaisseTarifRef}
                unit="DH"
                onChange={(val) => handleTariffInput('transfertCaisseTarifRef', val)}
              />
              <TariffInput
                label="Transfert Caisse (Qté réf)"
                value={draftTariffs.transfertCaisseQuantiteRef}
                unit="caisses"
                onChange={(val) => handleTariffInput('transfertCaisseQuantiteRef', val)}
              />
            </div>

            <p className="text-[11px] text-slate-500">
              Règle Chariot &amp; Transfert Caisse : unité PLATEAUX · tarif exceptionnel = Tarif réf / Qté réf (ex. 95 / 400 = 0,2375 DH / plateau) × nombre de plateaux (quel que soit le nombre).
            </p>

            {tariffFeedback && (
              <div
                className={`rounded-xl p-2.5 text-xs font-semibold ${
                  tariffFeedback.type === 'success'
                    ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border border-red-200 text-red-900'
                }`}
              >
                {tariffFeedback.message}
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleSaveTariffs()}
                className="flex-1 min-h-[44px] px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>Enregistrer les tarifs</span>
              </button>
              <button
                type="button"
                onClick={handleResetTariffs}
                className="min-h-[44px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                title="Réinitialiser les tarifs officiels par défaut"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Défaut</span>
              </button>
            </div>

            {/* Règles tarifaires personnalisées par tâche (sans recalcul rétroactif des snapshots) */}
            <div className="pt-3 border-t border-slate-200 space-y-2.5">
              <div>
                <h3 className="text-xs font-black text-slate-900">
                  Règles tarifaires personnalisées (tâche spécifique)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Ajoutez, modifiez ou désactivez un tarif dédié à une tâche sans affecter l’historique déjà exporté.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      Tâche existante
                    </label>
                    <select
                      value={customRuleSelectedTacheId}
                      onChange={(e) => {
                        const tid = e.target.value;
                        setCustomRuleSelectedTacheId(tid);
                        const found = mergedTaches.find((t) => t.id === tid);
                        if (found) {
                          setCustomRuleLabel(found.nom);
                        }
                      }}
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    >
                      <option value="">-- Saisie libre ou choisir une tâche --</option>
                      {mergedTaches.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.nom} {t.code ? `(${t.code})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      Libellé / Nom de tâche
                    </label>
                    <input
                      type="text"
                      value={customRuleLabel}
                      onChange={(e) => setCustomRuleLabel(e.target.value)}
                      placeholder="Ex: PALISSAGE D2"
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      Mode de calcul
                    </label>
                    <select
                      value={customRuleMode}
                      onChange={(e) => setCustomRuleMode(e.target.value as PaiementTariffMode)}
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    >
                      <option value="FORFAIT_JOUR">Forfait fixe / jour</option>
                      <option value="NORMAL_JOUR">Normal / jour (prorata 8h)</option>
                      <option value="HEURE">Taux horaire (DH / heure)</option>
                      <option value="RECOLTE_UNITE">À l’unité / caisse</option>
                      <option value="RECOLTE_COEFF">Coefficient récolte</option>
                      <option value="CAISSE_SEUIL">Seuil caisses + prorata</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      Tarif / Valeur (DH)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={customRuleValue}
                      onChange={(e) => setCustomRuleValue(e.target.value)}
                      placeholder="Ex: 120"
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      Unité (optionnel)
                    </label>
                    <input
                      type="text"
                      value={customRuleUnite}
                      onChange={(e) => setCustomRuleUnite(e.target.value)}
                      placeholder="JOUR, HEURE, CAISSES..."
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                    />
                  </div>

                  {customRuleMode === 'CAISSE_SEUIL' && (
                    <div>
                      <label className="block text-[10px] font-bold text-slate-600 mb-1">
                        Quantité référence (seuil)
                      </label>
                      <input
                        type="number"
                        step="any"
                        min="1"
                        value={customRuleQuantiteRef}
                        onChange={(e) => setCustomRuleQuantiteRef(e.target.value)}
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                      />
                    </div>
                  )}

                  {customRuleMode === 'RECOLTE_COEFF' && (
                    <div>
                      <label className="block text-[10px] font-bold text-slate-600 mb-1">
                        Coefficient (si différent du tarif)
                      </label>
                      <input
                        type="number"
                        step="any"
                        min="0"
                        value={customRuleCoeff}
                        onChange={(e) => setCustomRuleCoeff(e.target.value)}
                        placeholder="Ex: 3.8"
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                      />
                    </div>
                  )}
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleSaveCustomRule}
                    className="flex-1 min-h-[38px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>
                      {editingCustomKey ? 'Mettre à jour la règle' : 'Ajouter la règle'}
                    </span>
                  </button>
                  {editingCustomKey && (
                    <button
                      type="button"
                      onClick={resetCustomRuleForm}
                      className="min-h-[38px] px-3 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs cursor-pointer"
                    >
                      Annuler
                    </button>
                  )}
                </div>
              </div>

              {Object.entries(draftTariffs.customTaskTariffs || {}).filter(
                ([k, r]) => k !== '__threshold_tariffs' && r && typeof r === 'object'
              ).length > 0 && (
                <div className="space-y-1.5">
                  {Object.entries(draftTariffs.customTaskTariffs || {})
                    .filter(([k, r]) => k !== '__threshold_tariffs' && r && typeof r === 'object')
                    .map(([key, rule]) => {
                      const isActive = rule.actif !== false;
                      return (
                        <div
                          key={key}
                          className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 text-xs ${
                            isActive
                              ? 'bg-white border-slate-200'
                              : 'bg-slate-100 border-slate-200 opacity-75'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-slate-900 truncate">{rule.label}</span>
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                                  isActive
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                    : 'bg-slate-200 border-slate-300 text-slate-700'
                                }`}
                              >
                                {isActive ? 'Actif' : 'Désactivé'}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 tabular-nums">
                              {rule.mode} · {rule.value} DH
                              {rule.quantiteRef ? ` / ${rule.quantiteRef} c.` : ''}
                              {rule.unite ? ` (${rule.unite})` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleEditCustomRule(key, rule)}
                              className="min-h-[32px] px-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                              title="Modifier cette règle"
                            >
                              <Edit2 className="w-3 h-3" />
                              <span>Modifier</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleCustomRuleActive(key)}
                              className={`min-h-[32px] px-2 rounded-lg font-bold text-[11px] flex items-center gap-1 cursor-pointer ${
                                isActive
                                  ? 'bg-amber-100 hover:bg-amber-200 text-amber-900'
                                  : 'bg-emerald-100 hover:bg-emerald-200 text-emerald-900'
                              }`}
                              title={isActive ? 'Désactiver cette règle' : 'Réactiver cette règle'}
                            >
                              <Power className="w-3 h-3" />
                              <span>{isActive ? 'Désactiver' : 'Activer'}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
      )}

      {/* Détail des paiements calculés (Ouvriers pointés dans Pointage Matin) */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-black text-slate-900">
              Détail calculé du jour
            </h2>
            <p className="text-[11px] text-slate-500">
              {preview.totalOuvriersDistincts} ouvrier(s) présent(s) · Absents exclus ·{' '}
              {remoteVerified ? 'Source Supabase vérifiée' : 'Mode local'}
            </p>
          </div>
          <span className="text-sm font-black text-emerald-800 tabular-nums">
            {formatDHDisplay(preview.grandTotalDH)} DH
          </span>
        </div>

        {preview.rows.length === 0 ? (
          remoteLoadError ? (
            <div className="p-6 text-center text-xs font-semibold text-red-700">
              Impossible de vérifier la liste des ouvriers : erreur de chargement des données Supabase.
            </div>
          ) : (
            <div className="p-6 text-center text-xs text-slate-500">
              Aucun ouvrier présent dans Pointage Matin pour cette date et ce domaine.
            </div>
          )
        ) : (
          <div className="divide-y divide-slate-100">
            {preview.rows.map((row) => {
              const isEditing = editingRowKey === row.rowKey;
              const hasCustomHours = Boolean(hoursOverrides[row.rowKey]);
              return (
                <div key={row.rowKey} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-black text-emerald-800 tabular-nums shrink-0">
                          {row.ouvrierId}
                        </span>
                        <span className="text-sm font-bold text-slate-900 truncate">
                          {row.nomOuvrier}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                            row.statut === 'VALIDÉE'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-slate-100 border-slate-200 text-slate-700'
                          }`}
                        >
                          {row.statut}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span>{row.tache} · DT : {row.domaineShort} ({row.DT})</span>
                        {row.serreId === PAIEMENT_ALL_SERRES_LABEL ? (
                          <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900">
                            {PAIEMENT_ALL_SERRES_LABEL}
                            {row.serreCodes && row.serreCodes.length > 1
                              ? ` (${row.serreCodes.join(', ')})`
                              : ''}
                          </span>
                        ) : row.serreId ? (
                          <span>· {row.serreId}</span>
                        ) : (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-50 border border-amber-300 text-amber-900">
                            Aucune serre renseignée
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-black text-slate-900 tabular-nums">
                        {row.manualPaymentBlocked
                          ? 'À valider'
                          : row.needsVarietySelection || row.missingQuantityBlocked
                          ? 'Bloqué'
                          : `${formatDHDisplay(row.remuneration)} DH`}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {row.tarifAppliqueLabel}
                      </p>
                    </div>
                  </div>

                  {row.manualPaymentBlocked && (
                    <div className="rounded-xl bg-amber-50 border border-amber-300 p-2 text-[11px] font-bold text-amber-950 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                      <span>
                        {row.manualPaymentReason || "Saisie du montant et validation manuelle requises pour l'ouvrier n°35 avant confirmation."}
                      </span>
                    </div>
                  )}

                  {row.missingQuantityBlocked && (
                    <div className="rounded-xl bg-red-50 border border-red-300 p-2.5 text-[11px] text-red-950 space-y-2">
                      <div className="font-bold flex items-start gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-red-700 shrink-0 mt-0.5" />
                        <span>
                          {row.missingQuantityReason || 'Saisie individuelle des caisses obligatoire (> 0).'}
                        </span>
                      </div>
                      {!preview.isHistoricalFrozen && !isReadOnly && (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="1"
                            step="any"
                            inputMode="decimal"
                            value={
                              quickCaissesDrafts[row.rowKey] ??
                              (hoursOverrides[row.rowKey]?.caisses !== undefined
                                ? String(hoursOverrides[row.rowKey].caisses)
                                : '')
                            }
                            onChange={(e) =>
                              setQuickCaissesDrafts((prev) => ({
                                ...prev,
                                [row.rowKey]: e.target.value,
                              }))
                            }
                            placeholder="Nombre de caisses (> 0)"
                            className="flex-1 min-h-[36px] px-2.5 rounded-lg border border-red-300 bg-white text-xs font-black text-slate-900 tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => handleQuickSaveCaisses(row.rowKey, true)}
                            className="min-h-[36px] px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[11px] shrink-0 cursor-pointer"
                          >
                            Enregistrer
                          </button>
                        </div>
                      )}
                      {quickFixFeedback[row.rowKey] && (
                        <p className="text-[11px] font-bold text-red-700">
                          {quickFixFeedback[row.rowKey]}
                        </p>
                      )}
                    </div>
                  )}

                  {!row.missingQuantityBlocked &&
                    row.mode === 'CAISSE_SEUIL' &&
                    row.quantiteMetrique === '' &&
                    !row.requiresManualPaymentValidation &&
                    !preview.isHistoricalFrozen &&
                    !isReadOnly && (
                      <div className="rounded-xl bg-amber-50 border border-amber-300 p-2.5 text-[11px] text-amber-950 space-y-2">
                        <div className="font-bold flex items-start gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                          <span>
                            {row.uniteMetrique === 'PLATEAUX'
                              ? 'Aucun plateau saisi (0 DH) — saisissez les plateaux :'
                              : 'Aucune caisse saisie (0 DH) — saisissez les caisses :'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="1"
                            inputMode="decimal"
                            value={
                              quickCaissesDrafts[row.rowKey] ??
                              (hoursOverrides[row.rowKey]?.caisses !== undefined
                                ? String(hoursOverrides[row.rowKey].caisses)
                                : '')
                            }
                            onChange={(e) =>
                              setQuickCaissesDrafts((prev) => ({
                                ...prev,
                                [row.rowKey]: e.target.value,
                              }))
                            }
                            placeholder={row.uniteMetrique === 'PLATEAUX' ? 'Nombre de plateaux' : 'Nombre de caisses'}
                            className="flex-1 min-h-[36px] px-2.5 rounded-lg border border-amber-300 bg-white text-xs font-black text-slate-900 tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => handleQuickSaveCaisses(row.rowKey, false)}
                            className="min-h-[36px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] shrink-0 cursor-pointer"
                          >
                            Enregistrer
                          </button>
                        </div>
                        {quickFixFeedback[row.rowKey] && (
                          <p className="text-[11px] font-bold text-red-700">
                            {quickFixFeedback[row.rowKey]}
                          </p>
                        )}
                      </div>
                    )}

                  {/* Sélection explicite requise uniquement si tâche générique RECOLTE sans variété certaine */}
                  {row.needsVarietySelection && !preview.isHistoricalFrozen && !isReadOnly && (
                    <div className="rounded-xl bg-amber-50 border border-amber-300 p-2.5 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-amber-900">
                        Variété requise pour calculer :
                      </span>
                      <div className="flex gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleVarietyChoice(row.rowKey, 'CERISE')}
                          className="min-h-[34px] px-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[11px] cursor-pointer"
                        >
                          Cerise ({savedTariffs.recolteCeriseCoeff} DH)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleVarietyChoice(row.rowKey, 'RONDE')}
                          className="min-h-[34px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold text-[11px] cursor-pointer"
                        >
                          Ronde ({savedTariffs.recolteRondeTarif} DH)
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                    <div className="flex items-center gap-3 tabular-nums flex-wrap">
                      <span>
                        {row.heureDeb}–{row.heureFin} (pause {row.dureeRep}h · {row.dureeTravaillee}h)
                      </span>
                      {typeof row.quantiteMetrique === 'number' && (
                        <span className="font-bold text-emerald-800">
                          {row.mode === 'CAISSE_SEUIL'
                            ? row.uniteMetrique === 'PLATEAUX'
                              ? 'Plateaux'
                              : 'Caisses'
                            : 'Récolte'}{' '}
                          : {row.quantiteMetrique}
                        </span>
                      )}
                      {row.coefficient !== '' && (
                        <span className="font-bold text-slate-800">
                          Coeff : {row.coefficient}
                        </span>
                      )}
                    </div>

                    {!preview.isHistoricalFrozen && !isReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          isEditing ? setEditingRowKey(null) : openRowEditor(row)
                        }
                        className={`min-h-[34px] px-2.5 rounded-lg font-semibold flex items-center gap-1 shrink-0 cursor-pointer ${
                          hasCustomHours
                            ? 'bg-emerald-100 hover:bg-emerald-200 text-emerald-900'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>
                          {hasCustomHours
                            ? 'Corrigé'
                            : isCrateMode(row.mode)
                            ? 'Corriger / Caisses'
                            : 'Corriger'}
                        </span>
                      </button>
                    )}
                  </div>

                  {isEditing && !isReadOnly && (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2.5">
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Début
                          </label>
                          <input
                            type="time"
                            value={editHeureDeb}
                            onChange={(e) => setEditHeureDeb(e.target.value)}
                            className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Fin
                          </label>
                          <input
                            type="time"
                            value={editHeureFin}
                            onChange={(e) => setEditHeureFin(e.target.value)}
                            className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Pause (h)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            value={editPause}
                            onChange={(e) => setEditPause(e.target.value)}
                            className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                          />
                        </div>
                      </div>

                      {isCrateMode(row.mode) && (
                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Nombre de caisses ({row.tache})
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={editCaisses}
                            onChange={(e) => setEditCaisses(e.target.value)}
                            placeholder="Ex: 35"
                            className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                          />
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Tâche
                          </label>
                          <select
                            value={editTacheId}
                            onChange={(e) => setEditTacheId(e.target.value)}
                            className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                          >
                            <option value="">{row.tache || 'TRAVAIL NORMAL'}</option>
                            {mergedTaches.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.nom} {t.code ? `(${t.code})` : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                            Domaine réel (DT)
                          </label>
                          <select
                            value={editDomaineId}
                            onChange={(e) => setEditDomaineId(e.target.value)}
                            className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-900"
                          >
                            {mergedDomaines.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.nom}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-[10px] font-bold text-slate-600">
                            Serres (choix multiple)
                          </label>
                          <span className="text-[10px] font-bold text-emerald-800">
                            {editSerreIds.includes(PAIEMENT_ALL_SERRES_LABEL)
                              ? PAIEMENT_ALL_SERRES_LABEL
                              : editSerreIds.length > 1
                              ? `${editSerreIds.length} serres → ${PAIEMENT_ALL_SERRES_LABEL}`
                              : editSerreIds.length === 1
                              ? '1 serre sélectionnée'
                              : 'Pointage par défaut'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto p-1.5 rounded-lg border border-slate-200 bg-white">
                          <button
                            type="button"
                            onClick={() => toggleEditSerre(PAIEMENT_ALL_SERRES_LABEL)}
                            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                              editSerreIds.includes(PAIEMENT_ALL_SERRES_LABEL)
                                ? 'bg-emerald-700 border-emerald-700 text-white'
                                : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            {PAIEMENT_ALL_SERRES_LABEL}
                          </button>
                          {[...mergedSerres]
                            .sort((a, b) => {
                              const aMatch = a.domaine_id === (editDomaineId || row.domaineId) ? 0 : 1;
                              const bMatch = b.domaine_id === (editDomaineId || row.domaineId) ? 0 : 1;
                              if (aMatch !== bMatch) return aMatch - bMatch;
                              return (a.ordre || 0) - (b.ordre || 0);
                            })
                            .map((s) => {
                              const selected = editSerreIds.includes(s.id);
                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  onClick={() => toggleEditSerre(s.id)}
                                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                                    selected
                                      ? 'bg-emerald-700 border-emerald-700 text-white'
                                      : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
                                  }`}
                                >
                                  {selected ? '✓ ' : ''}
                                  {s.code || s.nom}
                                </button>
                              );
                            })}
                        </div>
                      </div>

                      {quickFixFeedback[row.rowKey] && (
                        <p className="text-[11px] font-bold text-red-700">
                          {quickFixFeedback[row.rowKey]}
                        </p>
                      )}

                      <div className="flex items-center justify-between text-[11px] text-slate-600">
                        <span className="tabular-nums">
                          Durée calculée :{' '}
                          <strong>
                            {computeEffectiveWorkedHours(
                              editHeureDeb,
                              editHeureFin,
                              resolvePauseHours(editHeureDeb, editHeureFin, Number(editPause) || 0)
                            )}
                            h
                          </strong>
                        </span>
                        <div className="flex gap-1.5">
                          {hasCustomHours && (
                            <button
                              type="button"
                              onClick={() => clearRowHours(row.rowKey)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-200 text-slate-700 font-bold cursor-pointer"
                            >
                              Réinit.
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => saveRowHours(row)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-700 text-white font-bold cursor-pointer"
                          >
                            Appliquer
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Historique des exports figés (illimité + re-téléchargement sans recalcul) */}
      {exportHistory.length > 0 && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => setShowHistory((h) => !h)}
            className="w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-slate-600" />
              <span className="text-xs font-bold text-slate-900">
                Historique des exports figés ({exportHistory.length})
              </span>
            </div>
            {showHistory ? (
              <ChevronUp className="w-4 h-4 text-slate-500" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-500" />
            )}
          </button>

          {showHistory && (
            <div className="divide-y divide-slate-100 border-t border-slate-100">
              {exportHistory.map((snap) => {
                const snapStatus = normalizePaiementSnapshotStatus(snap.status);
                const isValidated = snapStatus === 'VALIDÉE';
                return (
                <div
                  key={snap.id}
                  className="px-4 py-2.5 flex flex-col gap-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="font-bold text-slate-900 truncate">{snap.filename}</p>
                        <span
                          className={`text-[10px] font-black px-1.5 py-0.5 rounded border shrink-0 ${
                            isValidated
                              ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
                              : 'bg-amber-100 border-amber-300 text-amber-900'
                          }`}
                        >
                          {snapStatus}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {snap.dateIso} · {snap.totalOuvriersDistincts} ouvrier(s) ·{' '}
                        {isValidated ? 'Validé' : 'Brouillon'} le{' '}
                        {new Date(snap.exportedAt).toLocaleString('fr-FR')}
                      </p>
                    </div>
                    <span className="font-black text-emerald-800 tabular-nums shrink-0">
                      {formatDHDisplay(snap.grandTotalDH)} DH
                    </span>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => handleReexportSnapshot(snap)}
                      disabled={reexportingId === snap.id || !templateBuffer}
                      className={`min-h-[36px] px-3 rounded-lg font-bold text-[11px] flex items-center gap-1.5 transition cursor-pointer ${
                        !templateBuffer
                          ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                          : 'bg-slate-900 hover:bg-slate-800 text-white'
                      }`}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {reexportingId === snap.id
                          ? 'Génération...'
                          : 'TÉLÉCHARGER À NOUVEAU (.XLSX)'}
                      </span>
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
};

function TariffInput({
  label,
  value,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  unit: string;
  onChange: (val: string) => void;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5">
      <label className="block text-[11px] font-bold text-slate-700 mb-1">{label}</label>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
          step="any"
          min="0"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white text-sm font-black text-slate-900 tabular-nums focus:outline-none focus:border-emerald-600"
        />
        <span className="text-[10px] font-bold text-slate-500 shrink-0">{unit}</span>
      </div>
    </div>
  );
}
