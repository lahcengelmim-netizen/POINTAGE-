import React, { useState, useRef } from 'react';
import {
  ShieldCheck,
  Search,
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  HardDrive,
  ArrowLeft,
  Copy,
  Check,
  Lock,
  Info,
  Fuel,
  Package,
  Clock,
  Layers,
  RefreshCw,
} from 'lucide-react';
import {
  analyzeBrowserDataReadOnly,
  buildAndVerifyRecoveryExport,
  RecoveryAnalysisResult,
  RecoveryBackupPayload,
} from '../utils/secureDataRecovery';
import {
  analyzeRecoveryImport,
  executeVerifiedRecoveryImport,
  RecoveryDryRunReport,
  RecoveryExecutionReport,
} from '../utils/recoveryImporter';
import { OUTBOX_KEYS } from '../services/syncOutbox';
import { useUser } from '../context/UserContext';
import * as storage from '../services/storage';
import { supabase } from '../services/supabaseClient';

interface SecureRecoveryViewProps {
  onExit: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

export const SecureRecoveryView: React.FC<SecureRecoveryViewProps> = ({ onExit }) => {
  const { user, isReadOnly } = useUser();
  const isAdmin = user?.role === 'admin' && !isReadOnly;
  const companyId = user?.company_id || storage.getActiveCompanyId() || 'cie_lahcen_pointeur';

  const [analyzing, setAnalyzing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [analysis, setAnalysis] = useState<RecoveryAnalysisResult | null>(null);
  const [exportReport, setExportReport] = useState<{
    filename: string;
    payload: RecoveryBackupPayload;
    jsonString: string;
    verifiedOk: boolean;
    downloadedAt: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  // Import vérifié (Dry-Run obligatoire + Restauration idempotente) — Admin uniquement
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [importJsonRaw, setImportJsonRaw] = useState<string | null>(null);
  const [importFilename, setImportFilename] = useState<string>('');
  const [dryRunReport, setDryRunReport] = useState<RecoveryDryRunReport | null>(null);
  const [executingImport, setExecutingImport] = useState(false);
  const [executionReport, setExecutionReport] = useState<RecoveryExecutionReport | null>(null);

  const currentOrigin =
    typeof window !== 'undefined' && window.location ? window.location.origin : 'Inconnue';

  const handleAnalyze = async () => {
    setErrorMsg(null);
    setAnalyzing(true);
    try {
      const res = await analyzeBrowserDataReadOnly();
      setAnalysis(res);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de l’analyse en lecture seule.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleExport = async () => {
    setErrorMsg(null);
    setExporting(true);
    try {
      const currentAnalysis = analysis || (await analyzeBrowserDataReadOnly());
      if (!analysis) {
        setAnalysis(currentAnalysis);
      }

      const result = await buildAndVerifyRecoveryExport(currentAnalysis);
      if (!result.verifiedOk) {
        setErrorMsg(
          'La vérification post-lecture a détecté une anomalie. Téléchargement annulé pour sécurité.'
        );
        return;
      }

      const blob = new Blob([result.jsonString], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1500);

      setExportReport({
        filename: result.filename,
        payload: result.payload,
        jsonString: result.jsonString,
        verifiedOk: result.verifiedOk,
        downloadedAt: new Date().toLocaleTimeString('fr-FR'),
      });
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la création de la sauvegarde.');
    } finally {
      setExporting(false);
    }
  };

  const handleSelectImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isAdmin) return;
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    setExecutionReport(null);
    try {
      const content = await file.text();
      setImportFilename(file.name);
      setImportJsonRaw(content);
      const report = await analyzeRecoveryImport(content, companyId, {
        supabaseClient: supabase,
      });
      setDryRunReport(report);
      if (!report.valid) {
        setErrorMsg(report.error || 'Fichier JSON non reconnu.');
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lecture fichier JSON.');
    }
  };

  const handleConfirmVerifiedImport = async () => {
    if (!isAdmin || !importJsonRaw || !dryRunReport?.valid) return;
    setErrorMsg(null);
    setExecutingImport(true);
    try {
      const exec = await executeVerifiedRecoveryImport(importJsonRaw, companyId, {
        user,
        supabaseClient: supabase,
        runSync: true,
      });
      setExecutionReport(exec);
      if (!exec.success && exec.errors.length > 0) {
        setErrorMsg(exec.errors[0]);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la restauration.');
    } finally {
      setExecutingImport(false);
    }
  };

  const handleCopyJsonFallback = async () => {
    if (!exportReport?.jsonString) return;
    try {
      await navigator.clipboard.writeText(exportReport.jsonString);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 3000);
    } catch {
      setErrorMsg('Copie dans le presse-papiers refusée par ce navigateur.');
    }
  };

  // Helper pour parser en toute sécurité une clé LocalStorage depuis analysis
  const parseLocalKeyJson = (keyName: string): any => {
    if (!analysis || !analysis.localStorage_raw[keyName]) return null;
    try {
      const raw = analysis.localStorage_raw[keyName].raw_value;
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const stockSynthese = parseLocalKeyJson('agripointage_stock_synthese_v1') || [];
  const stockMouvements = parseLocalKeyJson('agripointage_stock_mouvements_v1') || [];
  const gazoilMvts = parseLocalKeyJson('agripointage_gazoil_mouvements_v1') || [];
  const gazoilConfigMap = parseLocalKeyJson('agripointage_gazoil_config_v1') || {};
  const ouvriersData = parseLocalKeyJson('agripointage_ouvriers_v1') || [];
  const tachesData = parseLocalKeyJson('agripointage_taches_v1') || [];
  const pointagesData = parseLocalKeyJson('agripointage_pointages_v1') || [];
  const recolteData = parseLocalKeyJson('agripointage_recolte_v1') || [];
  const syncQueue = parseLocalKeyJson('agripointage_sync_queue_v1') || [];
  const pointageSyncQueue = parseLocalKeyJson('agripointage_pointage_sync_queue_v1') || [];

  const outboxCounts = Object.entries(OUTBOX_KEYS).map(([name, key]) => {
    const arr = parseLocalKeyJson(key);
    return { name, key, count: Array.isArray(arr) ? arr.length : 0 };
  });

  const totalSyncOperations =
    (Array.isArray(syncQueue) ? syncQueue.length : 0) +
    (Array.isArray(pointageSyncQueue) ? pointageSyncQueue.length : 0) +
    outboxCounts.reduce((s, o) => s + o.count, 0);

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex justify-center">
      <div className="w-full max-w-md min-h-screen bg-white shadow-xl flex flex-col">
        {/* En-tête sécurisé */}
        <header className="bg-emerald-950 text-white px-4 py-4 border-b-4 border-orange-500">
          <div className="flex items-center justify-between gap-2 mb-2">
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 text-xs font-bold bg-emerald-900 hover:bg-emerald-800 px-3 py-1.5 rounded-lg border border-emerald-700 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Retour</span>
            </button>
            <span className="inline-flex items-center gap-1 text-[11px] font-black bg-orange-500/20 text-orange-200 border border-orange-400/40 px-2.5 py-1 rounded-full">
              <Lock className="w-3 h-3" />
              {isAdmin ? 'AUDIT & IMPORT' : 'LECTURE SEULE'}
            </span>
          </div>

          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-7 h-7 text-emerald-300 shrink-0 mt-0.5" />
            <div>
              <h1 className="text-base font-black tracking-tight leading-snug">
                RÉCUPÉRATION DES DONNÉES — MODE SÉCURISÉ
              </h1>
              <p className="text-[11px] text-emerald-200 mt-0.5 leading-snug">
                Analyse locale, sauvetage intégral et restauration vérifiée.
              </p>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 space-y-4 overflow-y-auto">
          {/* Origine active */}
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3.5 text-xs space-y-1.5">
            <p className="font-black text-emerald-950 flex items-center gap-1.5">
              <Info className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Origine active analysée :</span>
            </p>
            <p className="font-mono text-[11px] bg-white border border-emerald-200 rounded-lg px-2.5 py-1.5 break-all text-emerald-900 font-bold">
              {currentOrigin}
            </p>
            <p className="text-[11px] text-emerald-800 leading-relaxed">
              Lecture seule instantanée sans modification automatique des données.
            </p>
          </div>

          {errorMsg && (
            <div className="bg-red-50 border border-red-200 text-red-800 rounded-2xl p-3 text-xs font-bold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Boutons principaux */}
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={handleAnalyze}
              disabled={analyzing || exporting}
              className="w-full py-3.5 px-4 bg-slate-900 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60 text-white font-black text-sm rounded-2xl shadow-md flex items-center justify-center gap-2 cursor-pointer"
            >
              <Search className="w-4 h-4 text-orange-400" />
              <span>{analyzing ? 'ANALYSE EN COURS...' : 'ANALYSER LES DONNÉES DU TÉLÉPHONE'}</span>
            </button>

            <button
              type="button"
              onClick={handleExport}
              disabled={exporting || analyzing}
              className="w-full py-4 px-4 bg-gradient-to-r from-emerald-800 to-green-700 hover:from-emerald-700 hover:to-green-600 active:scale-[0.99] disabled:opacity-60 text-white font-black text-sm rounded-2xl shadow-lg border-b-2 border-orange-500 flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-5 h-5 text-orange-300" />
              <span>{exporting ? 'EXPORT ET VÉRIFICATION...' : 'EXPORTER MES DONNÉES HISTORIQUES — SAUVEGARDE SÉCURISÉE'}</span>
            </button>

            {isAdmin && (
              <>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={handleSelectImportFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  disabled={executingImport}
                  className="w-full py-3.5 px-4 bg-indigo-700 hover:bg-indigo-600 active:scale-[0.99] disabled:opacity-60 text-white font-black text-xs rounded-2xl shadow-md flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Upload className="w-4 h-4 text-indigo-200" />
                  <span>IMPORTER UN FICHIER JSON (DRY-RUN + SYNCHRO SUPABASE)</span>
                </button>
              </>
            )}
          </div>

          {/* DRY-RUN ET EXÉCUTION D'IMPORT VÉRIFIÉ */}
          {isAdmin && dryRunReport && (
            <section className="border-2 border-indigo-300 bg-indigo-50/70 rounded-2xl p-3.5 space-y-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-black text-indigo-950 text-xs uppercase">
                    Simulation Dry-Run — {importFilename}
                  </h3>
                  <p className="text-[11px] text-indigo-800 mt-0.5">
                    Format : <strong>{dryRunReport.format || 'Inconnu'}</strong> • Entreprise :{' '}
                    <strong>{dryRunReport.companyId}</strong>
                  </p>
                </div>
              </div>

              {dryRunReport.warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-2 text-[11px] text-amber-900 space-y-1">
                  {dryRunReport.warnings.map((w, idx) => (
                    <p key={idx}>⚠️ {w}</p>
                  ))}
                </div>
              )}

              {dryRunReport.valid && (
                <>
                  <div className="bg-white rounded-xl border border-indigo-200 max-h-48 overflow-y-auto divide-y divide-slate-100">
                    {dryRunReport.tables
                      .filter((t) => t.inFile > 0 || t.inLocalBefore > 0)
                      .map((t) => (
                        <div key={t.table} className="px-2.5 py-1.5 flex items-center justify-between text-[11px]">
                          <span className="font-mono font-bold text-slate-800">{t.table}</span>
                          <span className="text-slate-600">
                            Fichier: <strong>{t.inFile}</strong> • Importables:{' '}
                            <strong className="text-emerald-700">{t.toCreateOrUpdate}</strong>
                            {t.skippedLww > 0 ? ` • LWW ignorés: ${t.skippedLww}` : ''}
                            {t.collisions > 0 ? ` • Collisions: ${t.collisions}` : ''}
                          </span>
                        </div>
                      ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleConfirmVerifiedImport}
                    disabled={executingImport || dryRunReport.totals.toCreateOrUpdate === 0}
                    className="w-full py-3 px-4 bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-black text-xs rounded-xl shadow flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <RefreshCw className={`w-4 h-4 ${executingImport ? 'animate-spin' : ''}`} />
                    <span>
                      {executingImport
                        ? 'RESTAURATION & SYNCHRONISATION EN COURS...'
                        : `CONFIRMER LA RESTAURATION (${dryRunReport.totals.toCreateOrUpdate} enr.)`}
                    </span>
                  </button>
                </>
              )}
            </section>
          )}

          {isAdmin && executionReport && (
            <section
              className={`border-2 rounded-2xl p-3.5 space-y-2 text-xs ${
                executionReport.success
                  ? 'bg-emerald-50 border-emerald-400 text-emerald-950'
                  : 'bg-amber-50 border-amber-400 text-amber-950'
              }`}
            >
              <p className="font-black">
                {executionReport.success
                  ? '✓ Restauration et mise en file OUTBOX terminées'
                  : '⚠️ Restauration terminée avec avertissements/erreurs'}
              </p>
              <p className="text-[11px]">
                Opérations mises en file : <strong>{executionReport.totalQueued}</strong>
                {executionReport.syncReport && (() => {
                  const p = executionReport.syncReport.pushed;
                  const pushedSum =
                    p.core + p.recolte + p.heuresSupp + p.tachesSupp + p.contractuels + p.stock + p.paiement;
                  const errCount = executionReport.syncReport.errors.length;
                  return ` • Poussées : ${pushedSum} • Échecs : ${errCount}`;
                })()}
              </p>
            </section>
          )}

          {/* RÉSULTATS DE L'ANALYSE DIRECTE À L'ÉCRAN */}
          {analysis && (
            <section className="space-y-4 pt-2">
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 text-xs text-amber-950 font-bold flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-amber-700 shrink-0" />
                <span>Analyse locale réussie : compteurs réels ci-dessous.</span>
              </div>

              {/* STOCK PRO & MOUVEMENTS (COMPTAGE RÉEL) */}
              <div className="border border-slate-200 rounded-2xl p-3 space-y-2 bg-white shadow-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                    <Package className="w-4 h-4 text-emerald-700" />
                    <span>Module Stock Pro (Cache local réel)</span>
                  </h3>
                </div>
                <div className="text-xs space-y-1 text-slate-700">
                  <p>
                    • Produits en cache : <strong>{Array.isArray(stockSynthese) ? stockSynthese.length : 0}</strong>{' '}
                    (<code className="text-emerald-800 font-mono">agripointage_stock_synthese_v1</code>)
                  </p>
                  <p>
                    • Mouvements en cache : <strong>{Array.isArray(stockMouvements) ? stockMouvements.length : 0}</strong>{' '}
                    (<code className="text-emerald-800 font-mono">agripointage_stock_mouvements_v1</code>)
                  </p>
                </div>
              </div>

              {/* GAZOIL & CONFIGURATION */}
              <div className="border border-slate-200 rounded-2xl p-3 space-y-2.5 bg-white shadow-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                    <Fuel className="w-4 h-4 text-orange-600" />
                    <span>Suivi Gazoil (Téléphone & LocalStorage)</span>
                  </h3>
                </div>
                <div className="text-xs space-y-1 text-slate-700">
                  <p>
                    • Mouvements Gazoil : <strong>{Array.isArray(gazoilMvts) ? gazoilMvts.length : 0}</strong>
                  </p>
                  <p>
                    • Configuration Gazoil :{' '}
                    <strong>
                      {Object.keys(gazoilConfigMap).length > 0
                        ? JSON.stringify(gazoilConfigMap)
                        : 'Aucune config spécifique enregistrée'}
                    </strong>
                  </p>
                </div>
              </div>

              {/* RÉFÉRENTIELS, POINTAGE ET RÉCOLTE */}
              <div className="border border-slate-200 rounded-2xl p-3 space-y-2 bg-white shadow-xs">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-emerald-700" />
                  <span>Référentiels, Pointage & Récolte (LocalStorage)</span>
                </h3>
                <div className="text-xs space-y-1 text-slate-700">
                  <p>
                    • Ouvriers : <strong>{Array.isArray(ouvriersData) ? ouvriersData.length : 0}</strong> • Tâches :{' '}
                    <strong>{Array.isArray(tachesData) ? tachesData.length : 0}</strong>
                  </p>
                  <p>
                    • Pointages : <strong>{Array.isArray(pointagesData) ? pointagesData.length : 0}</strong> • Récoltes :{' '}
                    <strong>{Array.isArray(recolteData) ? recolteData.length : 0}</strong>
                  </p>
                </div>
              </div>

              {/* FILES DE SYNCHRONISATION (TOUTES LES FILES OUTBOX + HÉRITAGE) */}
              <div className="border border-slate-200 rounded-2xl p-3 space-y-2 bg-white shadow-xs">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-emerald-700" />
                  <span>Files de Synchronisation OUTBOX (Toutes files)</span>
                </h3>
                <div className="text-xs space-y-1 text-slate-700">
                  {outboxCounts.map((o) => (
                    <p key={o.key} className="flex justify-between">
                      <span className="font-mono text-[11px] text-slate-600">{o.name}</span>
                      <strong>{o.count}</strong>
                    </p>
                  ))}
                  <p className="flex justify-between text-[11px] text-slate-500">
                    <span>Legacy queues (sync / pointage)</span>
                    <strong>
                      {(Array.isArray(syncQueue) ? syncQueue.length : 0) +
                        (Array.isArray(pointageSyncQueue) ? pointageSyncQueue.length : 0)}
                    </strong>
                  </p>
                  <p className="font-bold text-slate-900 pt-1 border-t border-slate-100">
                    Total opérations en attente : <strong>{totalSyncOperations} opération(s)</strong>
                  </p>
                </div>
              </div>

              {/* INVENTAIRE COMPLET DES CLÉS LOCALSTORAGE */}
              <div className="border border-slate-200 rounded-2xl p-3 space-y-2 bg-white shadow-xs">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                  <HardDrive className="w-4 h-4 text-emerald-700" />
                  <span>Inventaire LocalStorage ({analysis.localStorage_keys.length} clés)</span>
                </h3>
                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {analysis.localStorage_keys.map((item) => (
                    <div key={item.key} className="p-2 bg-slate-50 border border-slate-200 rounded-lg text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-slate-900 break-all">{item.key}</span>
                        <span className="shrink-0 font-bold text-emerald-800">{item.record_count} enr.</span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {item.category} • {formatBytes(item.size_bytes)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Rapport de téléchargement */}
          {exportReport && (
            <section className="bg-emerald-50 border-2 border-emerald-500 rounded-2xl p-4 space-y-3">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                <div>
                  <h2 className="text-sm font-black text-emerald-950">
                    Fichier prêt ({exportReport.downloadedAt})
                  </h2>
                  <p className="text-xs font-mono text-emerald-900 break-all mt-1 bg-white px-2 py-1 rounded border border-emerald-200">
                    {exportReport.filename}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleCopyJsonFallback}
                className="w-full py-2.5 px-3 bg-white hover:bg-emerald-100 border border-emerald-300 text-emerald-900 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedJson ? <Check className="w-4 h-4 text-emerald-700" /> : <Copy className="w-4 h-4" />}
                <span>
                  {copiedJson ? 'JSON copié dans le presse-papiers' : 'Copier le JSON (secours)'}
                </span>
              </button>
            </section>
          )}
        </main>
      </div>
    </div>
  );
};

