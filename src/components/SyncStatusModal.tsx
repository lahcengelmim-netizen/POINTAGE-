/**
 * Panneau de contrôle de synchronisation et de file d'attente Outbox
 * Application : LAHCEN POINTEUR / AGRIPOINTEUR
 *
 * Règle stricte de vérité :
 * - Ne jamais afficher "Synchronisé" si pendingCount > 0, failedCount > 0, errors.length > 0 ou hors-ligne.
 * - Affiche les 8 files Outbox (avec les bonnes clés de getAllPendingOutboxCounts),
 *   les échecs classifiés avec bouton Réessayer par opération,
 *   l'environnement d'exécution réel (AI Studio Preview vs Cloud Run Published vs Localhost),
 *   l'export JSON lecture seule (diagnostic & sauvegarde locale + Outbox),
 *   et pour Admin uniquement le diagnostic serveur complet (/api/sync-diagnostics).
 * - Aucun bouton destructeur (zéro purge/reset/suppression locale).
 */

import React, { useMemo, useState } from 'react';
import {
  X,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  WifiOff,
  Clock,
  Database,
  ShieldAlert,
  Download,
  Server,
  RotateCcw,
} from 'lucide-react';
import {
  OUTBOX_KEYS,
  SyncStatusSnapshot,
  getSyncConflicts,
  getAllFailedOutboxOps,
  resetOutboxOpRetry,
  buildLocalStorageBackupPayload,
} from '../services/syncOutbox';
import { supabase } from '../services/supabaseClient';
import { UserAccount } from '../types';

export interface SyncStatusModalProps {
  isOpen: boolean;
  onClose: () => void;
  syncSnapshot: SyncStatusSnapshot;
  companyId: string;
  currentUser?: UserAccount | null;
  isReadOnly?: boolean;
  onForceSync: (force?: boolean) => Promise<void> | void;
}

export const SYNC_QUEUE_DISPLAY_LIST: Array<{
  key: 'referentiels' | 'pointage' | 'recolte' | 'gazoil' | 'supplementaires' | 'contractuels' | 'stock' | 'paiement';
  queueKey: string;
  label: string;
}> = [
  { key: 'referentiels', queueKey: OUTBOX_KEYS.REFERENTIELS, label: 'Référentiels (Entreprise, Domaines, Serres, Ouvriers, Tâches)' },
  { key: 'pointage', queueKey: OUTBOX_KEYS.POINTAGE, label: 'Pointage & Affectations' },
  { key: 'recolte', queueKey: OUTBOX_KEYS.RECOLTE, label: 'Récoltes' },
  { key: 'gazoil', queueKey: OUTBOX_KEYS.GAZOIL, label: 'Gazoil' },
  { key: 'supplementaires', queueKey: OUTBOX_KEYS.SUPPLEMENTAIRES, label: 'Heures & Tâches Supplémentaires' },
  { key: 'contractuels', queueKey: OUTBOX_KEYS.CONTRACTUELS, label: 'Contractuels' },
  { key: 'stock', queueKey: OUTBOX_KEYS.STOCK, label: 'Stock Pro' },
  { key: 'paiement', queueKey: OUTBOX_KEYS.PAIEMENT, label: 'Paiement & Tarifs' },
];

interface BackendSyncDiagnostics {
  success: boolean;
  timestamp: string;
  environment: string;
  companyId: string;
  supabase: {
    projectId: string;
    hasSupabaseUrl: boolean;
    hasAnonKey: boolean;
    hasServiceRoleKey: boolean;
    hasGeminiKey: boolean;
    isSupabaseConfiguredServer: boolean;
  };
  tables: Array<{
    table: string;
    exists: boolean;
    count: number | null;
    status: string;
    error?: string;
  }>;
  rpcs: Array<{
    name: string;
    exists: boolean;
    status: string;
    error?: string;
  }>;
  missingTables: string[];
  missingRpcs: string[];
}

function formatDateTimeFr(iso: string | null): string {
  if (!iso) return 'Jamais';
  try {
    return new Date(iso).toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function detectEnvironmentBadge(): { label: string; hostname: string; frontendProjectId: string } {
  const hostname = typeof window !== 'undefined' && window.location ? window.location.hostname : 'unknown';
  let label = 'Environnement Custom';
  if (hostname.includes('ais-dev-')) {
    label = 'AI Studio Preview (ais-dev)';
  } else if (hostname.includes('ais-pre-')) {
    label = 'Cloud Run Published (ais-pre)';
  } else if (hostname === 'localhost' || hostname === '127.0.0.1') {
    label = 'Localhost Dev';
  }

  let frontendProjectId = 'non-défini';
  try {
    const rawUrl = (import.meta as any).env?.VITE_SUPABASE_URL || '';
    if (rawUrl) {
      frontendProjectId = new URL(rawUrl).hostname.split('.')[0] || 'invalide';
    }
  } catch {
    frontendProjectId = 'invalide';
  }

  return { label, hostname, frontendProjectId };
}

function downloadJsonBlob(filename: string, payload: unknown): void {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const SyncStatusModal: React.FC<SyncStatusModalProps> = ({
  isOpen,
  onClose,
  syncSnapshot,
  companyId,
  currentUser,
  isReadOnly = false,
  onForceSync,
}) => {
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [diagResult, setDiagResult] = useState<BackendSyncDiagnostics | null>(null);
  const [retryingOpId, setRetryingOpId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const envInfo = useMemo(() => detectEnvironmentBadge(), []);

  if (!isOpen) return null;

  const isAdmin = currentUser?.role === 'admin' && !isReadOnly;
  const conflicts = getSyncConflicts(companyId);
  const failedOps = getAllFailedOutboxOps();
  const {
    isOnline,
    isSyncing,
    lastSuccessfulSyncAt,
    lastAttemptAt,
    pendingCount,
    pendingByQueue,
    failedCount,
    errors,
    summaryStatus,
  } = syncSnapshot;

  const isStrictlySynced =
    summaryStatus === 'SYNCED' &&
    isOnline &&
    !isSyncing &&
    pendingCount === 0 &&
    failedCount === 0 &&
    errors.length === 0 &&
    Boolean(lastSuccessfulSyncAt);

  const handleRetrySingleOp = async (queueKey: string, opId: string) => {
    if (!isOnline || isSyncing) return;
    setRetryingOpId(opId);
    setActionMessage(null);
    try {
      resetOutboxOpRetry(queueKey, opId);
      await onForceSync(true);
      setActionMessage('Nouvelle tentative effectuée.');
    } finally {
      setRetryingOpId(null);
    }
  };

  const handleRunBackendDiagnostics = async () => {
    if (!isAdmin) return;
    setDiagLoading(true);
    setDiagError(null);
    try {
      const headers: Record<string, string> = {};
      if (companyId) {
        headers['x-company-id'] = companyId;
      }
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers['Authorization'] = `Bearer ${session.access_token}`;
      } else if (!(import.meta as any).env?.VITE_SUPABASE_URL) {
        headers['Authorization'] = 'Bearer dev_admin_token';
      }

      const res = await fetch('/api/sync-diagnostics', { headers });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        setDiagError(data?.error || `Erreur serveur HTTP ${res.status}`);
        return;
      }
      setDiagResult(data as BackendSyncDiagnostics);
    } catch (err: any) {
      setDiagError(err?.message || 'Impossible de contacter /api/sync-diagnostics');
    } finally {
      setDiagLoading(false);
    }
  };

  const handleExportDiagnosticJson = () => {
    const dateStamp = new Date().toISOString().replace(/[:.]/g, '-');
    downloadJsonBlob(`diagnostic_sync_${companyId}_${dateStamp}.json`, {
      exportedAt: new Date().toISOString(),
      environment: envInfo,
      companyId,
      userRole: currentUser?.role || null,
      syncSnapshot,
      failedOutboxOps: failedOps,
      conflicts,
      backendDiagnostics: diagResult,
    });
    setActionMessage('Fichier diagnostic JSON téléchargé.');
  };

  const handleExportBackupJson = () => {
    const dateStamp = new Date().toISOString().replace(/[:.]/g, '-');
    const payload = buildLocalStorageBackupPayload(companyId);
    downloadJsonBlob(`sauvegarde_locale_outbox_${companyId}_${dateStamp}.json`, payload);
    setActionMessage('Sauvegarde locale + Outbox JSON téléchargée (jetons exclus).');
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 animate-in fade-in">
      <div className="bg-white rounded-3xl max-w-lg w-full max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
        {/* En-tête */}
        <div className="bg-slate-900 text-white p-4 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-600/30 border border-emerald-400/40 flex items-center justify-center">
              <Database className="w-5 h-5 text-emerald-300" />
            </div>
            <div>
              <h3 className="font-black text-sm">État de Synchronisation Supabase</h3>
              <p className="text-[11px] text-slate-300">
                {isReadOnly ? 'Consultation (Lecture seule)' : 'Persistance multi-appareils & Outbox'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-full transition cursor-pointer"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Corps scrollable */}
        <div className="p-4 overflow-y-auto space-y-3 text-xs flex-1">
          {/* Environnement réel détecté */}
          <div className="bg-slate-100 border border-slate-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div>
              <span className="font-black text-slate-800">{envInfo.label}</span>
              <span className="text-slate-500 ml-1.5 font-mono text-[10px]">{envInfo.hostname}</span>
            </div>
            <span className="font-mono font-bold text-[10px] bg-white border border-slate-300 text-slate-700 px-2 py-0.5 rounded-md">
              Supabase: {envInfo.frontendProjectId}
            </span>
          </div>

          {actionMessage && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-3 py-2 text-[11px] font-bold">
              {actionMessage}
            </div>
          )}

          {/* Statut global strict */}
          {isSyncing ? (
            <div className="rounded-2xl p-3.5 bg-blue-50 border border-blue-300 text-blue-950 flex items-center gap-2.5">
              <RefreshCw className="w-5 h-5 text-blue-600 animate-spin shrink-0" />
              <div>
                <div className="font-black text-sm">Synchronisation en cours...</div>
                <div className="text-[11px] text-blue-800">
                  Envoi des files d'attente et fusion LWW depuis Supabase.
                </div>
              </div>
            </div>
          ) : !isOnline || summaryStatus === 'OFFLINE' ? (
            <div className="rounded-2xl p-3.5 bg-amber-50 border border-amber-300 text-amber-950 flex items-center gap-2.5">
              <WifiOff className="w-5 h-5 text-amber-700 shrink-0" />
              <div>
                <div className="font-black text-sm">Hors connexion</div>
                <div className="text-[11px] text-amber-800">
                  Les saisies locales restent enregistrées en file d'attente et partiront dès le retour réseau.
                </div>
              </div>
            </div>
          ) : failedCount > 0 || errors.length > 0 || summaryStatus === 'ERROR' ? (
            <div className="rounded-2xl p-3.5 bg-red-50 border-2 border-red-300 text-red-950 flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-black text-sm">
                  Échec de synchronisation ({failedCount || errors.length} erreur(s))
                </div>
                <div className="text-[11px] text-red-800 mt-0.5">
                  Les données locales non confirmées sont conservées dans la file d'attente sans suppression.
                </div>
              </div>
            </div>
          ) : pendingCount > 0 || summaryStatus === 'PENDING' ? (
            <div className="rounded-2xl p-3.5 bg-amber-50 border border-amber-300 text-amber-950 flex items-center gap-2.5">
              <Clock className="w-5 h-5 text-amber-700 shrink-0" />
              <div>
                <div className="font-black text-sm">
                  {pendingCount > 0
                    ? `${pendingCount} opération(s) en attente`
                    : 'En attente de synchronisation initiale'}
                </div>
                <div className="text-[11px] text-amber-800">
                  Lancez une synchronisation pour pousser les données locales et vérifier le serveur.
                </div>
              </div>
            </div>
          ) : isStrictlySynced ? (
            <div className="rounded-2xl p-3.5 bg-emerald-50 border border-emerald-300 text-emerald-950 flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <div>
                <div className="font-black text-sm">Synchronisé avec Supabase</div>
                <div className="text-[11px] text-emerald-800">
                  File d'attente vide (0 en attente, 0 échec).
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl p-3.5 bg-slate-100 border border-slate-200 text-slate-800 flex items-center gap-2.5">
              <Clock className="w-5 h-5 text-slate-500 shrink-0" />
              <div>
                <div className="font-black text-sm">Synchronisation non encore confirmée</div>
                <div className="text-[11px] text-slate-600">
                  Cliquez ci-dessous pour vérifier l'état avec Supabase.
                </div>
              </div>
            </div>
          )}

          {/* Compteurs & Horodatages */}
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-center">
              <div className="text-[10px] font-bold text-slate-500 uppercase">En attente</div>
              <div className={`text-lg font-black tabular-nums ${pendingCount > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
                {pendingCount}
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-center">
              <div className="text-[10px] font-bold text-slate-500 uppercase">Échecs</div>
              <div className={`text-lg font-black tabular-nums ${failedCount > 0 ? 'text-red-700' : 'text-slate-900'}`}>
                {failedCount}
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-center">
              <div className="text-[10px] font-bold text-slate-500 uppercase">Conflits LWW</div>
              <div className="text-lg font-black tabular-nums text-slate-900">
                {conflicts.length}
              </div>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1 text-[11px]">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500 font-semibold">Dernière synchro réussie :</span>
              <span className="font-bold text-slate-900">{formatDateTimeFr(lastSuccessfulSyncAt)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500 font-semibold">Dernière tentative :</span>
              <span className="font-bold text-slate-700">{formatDateTimeFr(lastAttemptAt)}</span>
            </div>
          </div>

          {/* Détail des files OUTBOX_KEYS (clés alignées avec getAllPendingOutboxCounts) */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 font-black text-[11px] uppercase text-slate-700">
              Files locales Outbox (8 modules)
            </div>
            <div className="divide-y divide-slate-100">
              {SYNC_QUEUE_DISPLAY_LIST.map((item) => {
                const count = pendingByQueue[item.key] || 0;
                return (
                  <div key={item.key} className="px-3 py-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-700 truncate">{item.label}</span>
                    <span
                      className={`text-[11px] font-black px-2 py-0.5 rounded-md tabular-nums shrink-0 ${
                        count > 0
                          ? 'bg-amber-100 text-amber-900 border border-amber-300'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {count}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Opérations en échec avec retry individuel */}
          {failedOps.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2">
              <div className="font-black text-amber-950 text-xs">
                Opérations Outbox en échec ({failedOps.length})
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                {failedOps.map(({ queueKey, op }) => (
                  <div key={op.opId} className="bg-white border border-amber-200 rounded-lg p-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-800 truncate">
                        {op.table} • {op.entityId || op.opId}
                      </div>
                      <div className="text-[10px] text-red-700 truncate">
                        {op.lastError || `Tentatives : ${op.retryCount}`}
                      </div>
                    </div>
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() => handleRetrySingleOp(queueKey, op.opId)}
                        disabled={!isOnline || isSyncing || retryingOpId === op.opId}
                        className="px-2 py-1 rounded-md bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white font-black text-[10px] flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Réessayer</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Erreurs explicites */}
          {errors.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 space-y-2">
              <div className="flex items-center gap-1.5 font-black text-red-900 text-xs">
                <ShieldAlert className="w-4 h-4 text-red-700 shrink-0" />
                <span>Erreurs détectées ({errors.length})</span>
              </div>
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                {errors.map((err) => (
                  <div key={err.id} className="bg-white border border-red-200 rounded-lg p-2 text-[11px] space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-black text-[10px] bg-red-100 text-red-800 px-1.5 py-0.5 rounded">
                        {err.code}
                      </span>
                      <span className="text-[10px] text-slate-500 font-semibold">
                        {err.table || err.module}
                        {err.entityId ? ` #${err.entityId.slice(0, 12)}` : ''}
                      </span>
                    </div>
                    <p className="font-semibold text-slate-800 break-words">{err.message}</p>
                    {err.retryCount && err.retryCount > 0 ? (
                      <p className="text-[10px] text-amber-800 font-bold">
                        Tentatives échouées : {err.retryCount} (conservé en Outbox)
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Diagnostic Serveur Admin (lecture seule) */}
          {isAdmin && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-black text-slate-800 text-xs">
                  <Server className="w-4 h-4 text-slate-700" />
                  <span>Diagnostic Serveur & Schéma Supabase</span>
                </div>
                <button
                  type="button"
                  onClick={handleRunBackendDiagnostics}
                  disabled={diagLoading || !isOnline}
                  className="px-2.5 py-1 bg-slate-800 hover:bg-slate-900 disabled:bg-slate-300 text-white rounded-lg text-[10px] font-black cursor-pointer"
                >
                  {diagLoading ? 'Analyse...' : 'Analyser Backend'}
                </button>
              </div>

              {diagError && (
                <div className="text-[11px] font-bold text-red-700 bg-red-50 border border-red-200 rounded-lg p-2">
                  {diagError}
                </div>
              )}

              {diagResult && (
                <div className="space-y-2 text-[11px]">
                  <div className="grid grid-cols-2 gap-1.5 bg-white border border-slate-200 rounded-lg p-2">
                    <div>Backend Project : <strong className="font-mono">{diagResult.supabase.projectId}</strong></div>
                    <div>Env : <strong>{diagResult.environment}</strong></div>
                    <div>URL : <strong>{diagResult.supabase.hasSupabaseUrl ? 'OK' : 'ABSENTE'}</strong></div>
                    <div>Anon Key : <strong>{diagResult.supabase.hasAnonKey ? 'OK' : 'ABSENTE'}</strong></div>
                    <div>Service Role : <strong>{diagResult.supabase.hasServiceRoleKey ? 'OK' : 'ABSENTE'}</strong></div>
                    <div>Gemini Key : <strong>{diagResult.supabase.hasGeminiKey ? 'OK' : 'ABSENTE'}</strong></div>
                  </div>
                  {diagResult.missingTables.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-2 font-bold">
                      Tables absentes : {diagResult.missingTables.join(', ')}
                    </div>
                  )}
                  {diagResult.missingRpcs.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-2 font-bold">
                      RPC absentes : {diagResult.missingRpcs.join(', ')}
                    </div>
                  )}
                  <div className="max-h-36 overflow-y-auto bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {diagResult.tables.map((t) => (
                      <div key={t.table} className="px-2 py-1 flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-mono text-slate-700 truncate">{t.table}</span>
                        <span className={`font-black tabular-nums ${t.exists ? 'text-emerald-700' : 'text-red-700'}`}>
                          {t.exists ? (t.count ?? 0) : t.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Exports JSON lecture seule (aucune purge ni modification) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleExportDiagnosticJson}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Exporter Diagnostic JSON</span>
            </button>
            <button
              type="button"
              onClick={handleExportBackupJson}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Sauvegarde Locale + Outbox</span>
            </button>
          </div>
        </div>

        {/* Pied & Action manuelle */}
        <div className="p-3.5 bg-slate-50 border-t border-slate-200 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onForceSync(true)}
            disabled={!isOnline || isSyncing}
            className="flex-1 bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-500 text-white font-black py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>
              {isSyncing
                ? 'Synchronisation...'
                : isReadOnly
                  ? 'Actualiser depuis Supabase'
                  : 'Synchroniser maintenant'}
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold rounded-xl text-xs transition cursor-pointer"
          >
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
};
