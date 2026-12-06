/**
 * Application principale Lahcen Pointeur
 * Conçue pour smartphone Android, utilisable d'une seule main et hors-ligne (PWA)
 * Système multi-comptes sécurisé (Administrateur & Caporal) et module Récolte
 */

import { useState, useEffect } from 'react';
import { useAgriPointage } from './hooks/useAgriPointage';
import { Header } from './components/Header';
import { StatsBar } from './components/StatsBar';
import { Navigation, ActiveScreen } from './components/Navigation';
import { PointageMatin } from './components/PointageMatin';
import { EcranTaches } from './components/EcranTaches';
import { AbsencesView } from './components/AbsencesView';
import { RecapWhatsApp } from './components/RecapWhatsApp';
import { SuiviGazoil } from './components/SuiviGazoil';
import { GestionPatron } from './components/GestionPatron';
import { HelpModal } from './components/HelpModal';
import { HeuresSupplementairesModal } from './components/HeuresSupplementairesModal';
import { RecolteCaporal } from './components/RecolteCaporal';
import { RecolteAdminDashboard } from './components/RecolteAdminDashboard';
import { LoginModal } from './components/LoginModal';
import { LoginPage } from './components/LoginPage';
import { StockProDashboard } from './components/StockPro/StockProDashboard';
import { HeuresSupplementairesView } from './components/HeuresSupplementairesView';
import { TachesSupplementairesView } from './components/TachesSupplementairesView';
import { SupplementairesAdminModule } from './components/Supplementaires/SupplementairesAdminModule';
import { ContractuellesModule } from './components/Contractuelles/ContractuellesModule';
import { CaporalContractuelWorkspace } from './components/CaporalContractuel/CaporalContractuelWorkspace';
import { ExportPaiementView } from './components/ExportPaiementView';
import { ContratsCDDModule } from './components/ContratsCDDModule';
import { useUser } from './context/UserContext';
import { getPermittedSyncScope, syncBidirectionalAll } from './services/globalSyncService';
import { subscribeCoreRealtime } from './services/supabaseSync';
import {
  getSyncStatusSnapshot,
  subscribeToSyncStatus,
  SyncStatusSnapshot,
} from './services/syncOutbox';
import { SyncStatusModal } from './components/SyncStatusModal';
import {
  activatePwaUpdateNow,
  dismissPwaUpdateBanner,
  subscribeToPwaUpdate,
} from './utils/pwaUpdateManager';
import { HelpCircle, AlertTriangle, ShieldAlert, Database, RefreshCw } from 'lucide-react';

export default function App() {
  const {
    selectedDate,
    setSelectedDate,
    companies,
    currentCompany,
    switchCompany,
    allOuvriers,
    activeOuvriers,
    ouvriersRestants,
    absents,
    taches,
    domaines,
    defaultDomaineId,
    pointages,
    affectations,
    tacheSerresConfigs,
    pointesDetails,
    heuresSupplementaires,
    allHeuresSupplementaires,
    heuresSuppDetails,
    stats,
    recapWhatsAppText,
    pointageFinancier,
    checkWorkerByNumber,
    pointWorker,
    setTaskWorkers,
    saveTaskSerres,
    removeWorkerFromTask,
    assignWorkerToTask,
    updateAffectation,
    removeAffectation,
    updatePointage,
    updateTask,
    saveDomaine,
    deleteDomaine,
    updateDomainesOrder,
    setDefaultDomaineId,
    removePointage,
    checkWorkerForHeuresSupp,
    saveHeureSupp,
    pointHeuresSupp,
    removeHeureSupp,
    // Gazoil
    gazoilStatus,
    gazoilMouvements,
    setStockInitialGazoil,
    setSeuilAlerteGazoil,
    addGazoilMouvement,
    updateGazoilMouvement,
    deleteGazoilMouvement,
    lancerCommandeGazoil,
    cloturerCommandeGazoil,
    refreshGazoilLocal,
    // Quota Stockage
    storageQuotaError,
    clearStorageQuotaError,
    // Multi-comptes
    currentUser,
    users,
    switchUser,
    logout,
    // Serres
    serres,
    saveSerre,
    deleteSerre,
    toggleSerreActif,
    // Récolte
    allRecoltes,
    addRecolte,
    updateRecolte,
    deleteRecolte,
    syncRecolte,
    // Caporal Contractuel
    ouvrierDomaineAffectations,
    saveOuvrierDomaineAffectation,
    deleteOuvrierDomaineAffectation,
    addCaporalContractuelOuvrier,
    batchSimultaneousPointage,
  } = useAgriPointage();

  const { user, loading, isReadOnly } = useUser();

  const activeUser = user || currentUser;

  const isExplicitAdminOrLecteur =
    activeUser.role === 'admin' || activeUser.role === 'lecteur';
  const isCaporalContractuelNew =
    activeUser.role === 'caporal_contractuel' ||
    (!isExplicitAdminOrLecteur && activeUser.module_attribue === 'caporal_contractuel');
  const isCaporalContractuel =
    !isCaporalContractuelNew &&
    (activeUser.role === 'caporal_contractuelles' ||
      (!isExplicitAdminOrLecteur && activeUser.module_attribue === 'contractuelles'));
  const isCaporal = activeUser.role === 'caporal' && !isCaporalContractuel && !isCaporalContractuelNew;
  const isAnyCaporal = isCaporal || isCaporalContractuel || isCaporalContractuelNew;

  const [activeScreen, setActiveScreen] = useState<ActiveScreen>(() => {
    if (isCaporalContractuelNew) return 'caporal_contractuel';
    if (isCaporalContractuel) return 'contractuelles';
    return activeUser.role === 'caporal' ? 'recolte' : 'pointage';
  });
  const [showHelpModal, setShowHelpModal] = useState<boolean>(false);
  const [showHeuresSuppModal, setShowHeuresSuppModal] = useState<boolean>(false);
  const [showLoginModal, setShowLoginModal] = useState<boolean>(false);
  const [showSyncModal, setShowSyncModal] = useState<boolean>(false);
  const [syncSnapshot, setSyncSnapshot] = useState<SyncStatusSnapshot>(() => getSyncStatusSnapshot());
  const [pwaUpdateReady, setPwaUpdateReady] = useState<boolean>(false);
  const [isApplyingPwaUpdate, setIsApplyingPwaUpdate] = useState<boolean>(false);
  const [adminRecolteSubMode, setAdminRecolteSubMode] = useState<'dashboard' | 'saisie'>('dashboard');

  // RÈGLE D'AUTORISATION STRICTE :
  // - Le Caporal Contractuel (caporal_contractuel) a accès UNIQUEMENT à 'caporal_contractuel'.
  // - Le caporal Contractuelles (Tariq) a accès UNIQUEMENT à 'contractuelles'.
  // - Le caporal Récolte a accès aux modules 'recolte', 'heures_supp', et 'taches_supp'.
  // - S'ils tentent d'accéder à un écran non autorisé, les rediriger vers leur écran respectif.
  useEffect(() => {
    if (isCaporalContractuelNew) {
      if (activeScreen !== 'caporal_contractuel') {
        setActiveScreen('caporal_contractuel');
      }
    } else if (isCaporalContractuel) {
      if (activeScreen !== 'contractuelles') {
        setActiveScreen('contractuelles');
      }
    } else if (isCaporal && !['recolte', 'heures_supp', 'taches_supp'].includes(activeScreen)) {
      setActiveScreen('recolte');
    }
  }, [isCaporalContractuelNew, isCaporalContractuel, isCaporal, activeScreen]);

  // Souscription réactive à l'état réel de la synchronisation et des files Outbox
  useEffect(() => {
    setSyncSnapshot(getSyncStatusSnapshot());
    return subscribeToSyncStatus(() => {
      setSyncSnapshot(getSyncStatusSnapshot());
    });
  }, []);

  // Activation contrôlée des mises à jour PWA (sans effacer localStorage / IndexedDB)
  useEffect(() => {
    return subscribeToPwaUpdate((ready) => {
      setPwaUpdateReady(ready);
    });
  }, []);

  const handleManualSyncReport = async (force = true) => {
    if (!user || !currentCompany?.id) return null;
    try {
      return await syncBidirectionalAll({
        companyId: currentCompany.id,
        user: activeUser,
        dateIso: selectedDate,
        force,
      });
    } catch (err) {
      console.warn('[App] Échec synchronisation manuelle:', err);
      return null;
    }
  };

  const handleManualSync = async (force = true): Promise<void> => {
    await handleManualSyncReport(force);
  };

  // Synchronisation bidirectionnelle globale (session, reconnexion réseau, retour premier plan, temps réel)
  // Respecte strictement le cloisonnement company_id et les permissions par rôle (Admin / Caporal / Contractuelles / Lecteur).
  useEffect(() => {
    if (!user || !currentCompany?.id) return;

    const triggerGlobalSync = (skipAdminBackfill = false) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      syncBidirectionalAll({
        companyId: currentCompany.id,
        user: activeUser,
        dateIso: selectedDate,
        skipAdminBackfill,
      }).catch((err) => {
        console.warn('[App] Erreur synchronisation globale:', err);
      });
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerGlobalSync(true);
      }
    };

    const handleOnline = () => triggerGlobalSync(true);
    const handleFocus = () => triggerGlobalSync(true);

    // Synchro complète au montage / changement de date ou compte
    triggerGlobalSync(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    const intervalId = window.setInterval(() => triggerGlobalSync(true), 2 * 60 * 1000);

    // Temps réel Supabase (PC -> Téléphone en ~1 seconde) pour les tables Pointage & Référentiels
    const scope = getPermittedSyncScope(activeUser);
    let realtimeTimer: number | null = null;
    const unsubscribeCoreRealtime = scope.allowedCoreTables.has('pointages')
      ? subscribeCoreRealtime(currentCompany.id, () => {
          if (realtimeTimer !== null) window.clearTimeout(realtimeTimer);
          realtimeTimer = window.setTimeout(() => {
            realtimeTimer = null;
            triggerGlobalSync(true);
          }, 700);
        })
      : () => {};

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
      if (realtimeTimer !== null) window.clearTimeout(realtimeTimer);
      unsubscribeCoreRealtime();
    };
  }, [user?.id, currentCompany?.id, activeUser.role, activeUser.module_attribue, activeUser.username, selectedDate]);

  // Protection d'écran d'accès obligatoire avant ouverture de l'application
  if (loading) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-emerald-50 via-white to-emerald-100 text-emerald-950 flex flex-col items-center justify-center p-4 selection:bg-emerald-600 font-sans">
        <div className="w-full max-w-[240px] sm:max-w-[280px] bg-white rounded-3xl p-4 shadow-xl border border-emerald-200/80 mb-4 flex items-center justify-center">
          <img
            src="/assets/aistudio/Logo_d_application_agricole_avec_pointage_4d078075.png"
            alt="LAHCEN POINTEUR – POINTAGE AGRICOLE"
            width={1536}
            height={1024}
            loading="eager"
            decoding="async"
            className="w-full h-auto max-h-40 object-contain"
          />
        </div>
        <h1 className="text-xl font-black tracking-wider mb-1 uppercase text-emerald-950">
          LAHCEN <span className="text-orange-600">POINTEUR</span>
        </h1>
        <p className="text-[11px] font-bold tracking-widest uppercase text-emerald-700 mb-3">
          POINTAGE AGRICOLE
        </p>
        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800">
          <div className="w-4 h-4 border-2 border-emerald-600/30 border-t-emerald-700 rounded-full animate-spin" />
          <span>Vérification de la session en cours...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <div className="min-h-screen bg-slate-200/80 text-slate-900 flex justify-center selection:bg-emerald-500 selection:text-white">
      {/* Conteneur mobile centré (émule un smartphone sur grand écran et 100% plein écran sur mobile) */}
      <div className="w-full max-w-md min-h-screen bg-slate-100 flex flex-col shadow-2xl relative">
        {/* En-tête avec exploitation, date et compte connecté */}
        <Header
          currentCompany={currentCompany}
          companies={companies}
          onSwitchCompany={switchCompany}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
          onOpenHeuresSupp={!isAnyCaporal && !isReadOnly ? () => setShowHeuresSuppModal(true) : undefined}
          heuresSuppCount={!isAnyCaporal && !isReadOnly ? heuresSupplementaires.length : 0}
          currentUser={activeUser}
          onOpenLoginModal={() => setShowLoginModal(true)}
          pendingSyncCount={syncSnapshot.pendingCount}
          failedSyncCount={syncSnapshot.failedCount}
          syncStatus={syncSnapshot.summaryStatus}
          lastSyncAt={syncSnapshot.lastSuccessfulSyncAt}
          isSyncing={syncSnapshot.isSyncing}
          onForceSync={handleManualSync}
          onOpenSyncPanel={() => setShowSyncModal(true)}
        />

        {/* Bandeau permanent MODE LECTURE SEULE pour le rôle lecteur */}
        {isReadOnly && (
          <div className="bg-sky-700 text-white px-3 py-2 text-center text-xs font-black tracking-wide flex items-center justify-center gap-1.5 shadow-sm border-b border-sky-800">
            <span className="w-2 h-2 rounded-full bg-sky-300 animate-ping"></span>
            <span>MODE LECTURE SEULE — Consultation générale de l'entreprise</span>
          </div>
        )}

        {/* Barre de statistiques : visible uniquement pour l'administrateur */}
        {!isAnyCaporal && <StatsBar stats={stats} />}

        {/* Bannière d'activation contrôlée de mise à jour PWA (zéro perte de données locales) */}
        {pwaUpdateReady && (
          <div className="mx-3 mt-2 p-2.5 bg-emerald-900 text-white rounded-2xl shadow-md border border-emerald-700 flex items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <div className="font-black flex items-center gap-1.5">
                <RefreshCw className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                <span>Nouvelle version disponible</span>
              </div>
              <div className="text-[10px] text-emerald-100 mt-0.5">
                Vos données locales et pointages en attente restent intacts.
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={isApplyingPwaUpdate}
                onClick={() => {
                  setIsApplyingPwaUpdate(true);
                  void activatePwaUpdateNow();
                }}
                className="bg-amber-400 hover:bg-amber-300 text-slate-950 font-black px-2.5 py-1.5 rounded-xl text-[11px] cursor-pointer disabled:opacity-60"
              >
                {isApplyingPwaUpdate ? 'Mise à jour...' : 'Mettre à jour'}
              </button>
              <button
                type="button"
                onClick={() => dismissPwaUpdateBanner()}
                className="text-emerald-200 hover:text-white px-1.5 py-1 text-xs font-bold cursor-pointer"
                title="Plus tard"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* Alerte Quota Stockage si la mémoire locale du navigateur est saturée */}
        {storageQuotaError && (
          <div className="mx-3 mt-2 p-3 bg-red-600 text-white rounded-2xl shadow-lg flex items-start justify-between gap-2 text-xs font-bold animate-pulse">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-yellow-300" />
              <div>
                <p className="font-black text-sm">Mémoire saturée (Quota dépassé)</p>
                <p className="text-[11px] font-normal leading-relaxed opacity-95">
                  Le stockage local du navigateur est plein. Veuillez exporter une sauvegarde JSON dans l'écran Gestion, puis nettoyer les anciens historiques pour continuer à enregistrer sereinement.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={clearStorageQuotaError}
              className="text-white hover:text-red-200 p-1 text-sm font-bold shrink-0"
              title="Fermer cette notification"
            >
              ✕
            </button>
          </div>
        )}

        {/* Contenu principal de l'écran actif */}
        <main className="flex-1 p-3 overflow-y-auto">
          {/* ===================== ÉCRAN RÉCOLTE ===================== */}
          {activeScreen === 'recolte' && (
            isCaporalContractuelNew ? (
              <AccessDeniedScreen isCaporalContractuelNew onGoToRecolte={() => setActiveScreen('caporal_contractuel')} />
            ) : isCaporalContractuel ? (
              <AccessDeniedScreen isContractuel onGoToRecolte={() => setActiveScreen('contractuelles')} />
            ) : (
            <>
              {isCaporal ? (
                // Vue Caporal : Saisie rapide et synthèse de ses caisses
                <RecolteCaporal
                  currentUser={activeUser}
                  activeOuvriers={activeOuvriers}
                  serres={serres}
                  domaines={domaines}
                  recoltes={allRecoltes}
                  selectedDate={selectedDate}
                  onSelectDate={setSelectedDate}
                  onAddRecolte={addRecolte}
                  onUpdateRecolte={updateRecolte}
                  onDeleteRecolte={deleteRecolte}
                  onSync={syncRecolte}
                />
              ) : isReadOnly ? (
                // Vue Lecture seule (rôle lecteur) : Tableau de bord en consultation uniquement
                <RecolteAdminDashboard
                  recoltes={allRecoltes}
                  serres={serres}
                  domaines={domaines}
                  ouvriers={allOuvriers}
                  users={users}
                  currentUser={activeUser}
                  selectedDate={selectedDate}
                  onSelectDate={setSelectedDate}
                  onSaveSerre={saveSerre}
                  onDeleteSerre={deleteSerre}
                  onToggleSerreActif={toggleSerreActif}
                  onDeleteRecolte={deleteRecolte}
                  isReadOnly={true}
                />
              ) : (
                // Vue Administrateur : Choix entre Supervision / Dashboard et Saisie de terrain
                <div className="space-y-3">
                  <div className="bg-white p-1 rounded-2xl border border-slate-200 flex text-xs font-bold shadow-2xs">
                    <button
                      type="button"
                      onClick={() => setAdminRecolteSubMode('dashboard')}
                      className={`flex-1 py-1.5 rounded-xl transition ${
                        adminRecolteSubMode === 'dashboard'
                          ? 'bg-purple-700 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      📊 Tableau de Bord Récolte
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdminRecolteSubMode('saisie')}
                      className={`flex-1 py-1.5 rounded-xl transition ${
                        adminRecolteSubMode === 'saisie'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      ✍️ Saisie directe (Terrain)
                    </button>
                  </div>

                  {adminRecolteSubMode === 'dashboard' ? (
                    <RecolteAdminDashboard
                      recoltes={allRecoltes}
                      serres={serres}
                      domaines={domaines}
                      ouvriers={allOuvriers}
                      users={users}
                      currentUser={activeUser}
                      selectedDate={selectedDate}
                      onSelectDate={setSelectedDate}
                      onAddRecolte={addRecolte}
                      onSync={syncRecolte}
                      onSaveSerre={saveSerre}
                      onDeleteSerre={deleteSerre}
                      onToggleSerreActif={toggleSerreActif}
                      onDeleteRecolte={deleteRecolte}
                      isReadOnly={false}
                    />
                  ) : (
                    <RecolteCaporal
                      currentUser={activeUser}
                      activeOuvriers={activeOuvriers}
                      serres={serres}
                      domaines={domaines}
                      recoltes={allRecoltes}
                      selectedDate={selectedDate}
                      onSelectDate={setSelectedDate}
                      onAddRecolte={addRecolte}
                      onUpdateRecolte={updateRecolte}
                      onDeleteRecolte={deleteRecolte}
                      onSync={syncRecolte}
                    />
                  )}
                </div>
              )}
            </>
            )
          )}

          {/* ===================== ÉCRAN HEURES SUPPLÉMENTAIRES ===================== */}
          {activeScreen === 'heures_supp' && (
            isCaporalContractuelNew || isCaporalContractuel ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : 'contractuelles')}
              />
            ) : (
              <HeuresSupplementairesView
                currentUser={activeUser}
                allOuvriers={allOuvriers}
                taches={taches}
                domaines={domaines}
                serres={serres}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
              />
            )
          )}

          {/* ===================== ÉCRAN TÂCHES SUPPLÉMENTAIRES ===================== */}
          {activeScreen === 'taches_supp' && (
            isCaporalContractuelNew || isCaporalContractuel ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : 'contractuelles')}
              />
            ) : (
              <TachesSupplementairesView
                currentUser={activeUser}
                allOuvriers={allOuvriers}
                taches={taches}
                domaines={domaines}
                serres={serres}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
              />
            )
          )}

          {/* ===================== ÉCRANS ADMINISTRATIFS (RÉSERVÉS ADMIN) ===================== */}
          {activeScreen === 'pointage' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() =>
                  setActiveScreen(
                    isCaporalContractuelNew
                      ? 'caporal_contractuel'
                      : isCaporalContractuel
                        ? 'contractuelles'
                        : 'recolte'
                  )
                }
              />
            ) : (
              <PointageMatin
                activeOuvriers={activeOuvriers}
                ouvriersRestants={ouvriersRestants}
                pointesDetails={pointesDetails}
                taches={taches}
                domaines={domaines}
                serres={serres}
                defaultDomaineId={defaultDomaineId}
                checkWorkerByNumber={checkWorkerByNumber}
                onPointWorker={pointWorker}
                onRetrySync={() => handleManualSync(true)}
                onAssignWorkerToTask={assignWorkerToTask}
                onUpdateAffectation={updateAffectation}
                onRemoveAffectation={removeAffectation}
                onUpdatePointage={updatePointage}
                onUpdateTask={updateTask}
                onRemovePointage={removePointage}
                selectedDate={selectedDate}
                onOpenHeuresSupp={!isCaporal && !isReadOnly ? () => setShowHeuresSuppModal(true) : undefined}
                heuresSuppCount={!isCaporal && !isReadOnly ? heuresSupplementaires.length : 0}
                gazoilStatus={gazoilStatus}
                onNavigateGazoil={() => setActiveScreen('gazoil')}
                onNavigateGestion={() => setActiveScreen('gestion')}
                pointageFinancier={pointageFinancier}
                isReadOnly={isReadOnly}
                pendingPointageCount={syncSnapshot.pendingByQueue?.pointage || 0}
                isSyncing={syncSnapshot.isSyncing}
                lastSyncAt={syncSnapshot.lastSuccessfulSyncAt}
              />
            )
          )}

          {activeScreen === 'taches' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <EcranTaches
                taches={taches}
                pointagesDuJour={pointages}
                activeOuvriers={activeOuvriers}
                affectationsDuJour={affectations}
                domaines={domaines}
                serres={serres}
                tacheSerresConfigs={tacheSerresConfigs}
                defaultDomaineId={defaultDomaineId}
                onSetTaskWorkers={setTaskWorkers}
                onSaveTaskSerres={saveTaskSerres}
                onRemoveWorkerFromTask={removeWorkerFromTask}
                onNavigateToPointage={() => setActiveScreen('pointage')}
                selectedDate={selectedDate}
                isReadOnly={isReadOnly}
              />
            )
          )}

          {activeScreen === 'absences' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <AbsencesView
                absents={absents}
                totalActifs={stats.totalActifs}
                totalPointes={stats.pointes}
                taches={taches}
                domaines={domaines}
                serres={serres}
                defaultDomaineId={defaultDomaineId}
                onPointWorker={pointWorker}
                onUpdateTask={updateTask}
                selectedDate={selectedDate}
                isReadOnly={isReadOnly}
              />
            )
          )}

          {/* ===================== ÉCRAN CAPORAL CONTRACTUEL (NOUVEAU RÔLE DÉDIÉ) ===================== */}
          {activeScreen === 'caporal_contractuel' && (
            isCaporalContractuel || isCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <CaporalContractuelWorkspace
                companyId={currentCompany.id}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                allOuvriers={allOuvriers}
                activeOuvriers={activeOuvriers}
                domaines={domaines}
                defaultDomaineId={defaultDomaineId}
                serres={serres}
                taches={taches}
                pointages={pointages}
                affectations={affectations}
                ouvrierDomaineAffectations={ouvrierDomaineAffectations}
                currentUser={activeUser}
                onAddOuvrier={addCaporalContractuelOuvrier}
                onSaveAffectation={saveOuvrierDomaineAffectation}
                onDeleteAffectation={deleteOuvrierDomaineAffectation}
                onBatchSimultaneousPointage={batchSimultaneousPointage}
              />
            )
          )}

          {/* ===================== ÉCRAN CONTRACTUELLES (NOUVEAU MODULE INDÉPENDANT) ===================== */}
          {activeScreen === 'contractuelles' && (
            isCaporalContractuelNew ? (
              <AccessDeniedScreen isCaporalContractuelNew onGoToRecolte={() => setActiveScreen('caporal_contractuel')} />
            ) : isCaporal && !isCaporalContractuel ? (
              <AccessDeniedScreen onGoToRecolte={() => setActiveScreen('recolte')} />
            ) : (
              <ContractuellesModule
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                domaines={domaines}
                serres={serres}
                taches={taches}
                currentUser={activeUser}
              />
            )
          )}

          {/* ===================== ÉCRAN STOCK PRO (RÉSERVÉ ADMIN) ===================== */}
          {activeScreen === 'stock' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <StockProDashboard
                currentUser={activeUser}
                domaines={domaines}
              />
            )
          )}

          {/* ===================== ÉCRAN SUPPLÉMENTAIRES (RÉSERVÉ ADMIN) ===================== */}
          {activeScreen === 'supplementaires' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <SupplementairesAdminModule
                currentUser={activeUser}
                allOuvriers={allOuvriers}
                taches={taches}
                domaines={domaines}
                serres={serres}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                isReadOnly={isReadOnly}
              />
            )
          )}

          {/* ===================== ÉCRAN EXPORT PAIEMENT EXCEL (RÉSERVÉ ADMIN) ===================== */}
          {activeScreen === 'export_paiement' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <ExportPaiementView
                currentUser={activeUser}
                currentCompany={currentCompany}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                allOuvriers={allOuvriers}
                taches={taches}
                domaines={domaines}
                serres={serres}
                defaultDomaineId={defaultDomaineId}
                allRecoltes={allRecoltes}
                tacheSerresConfigs={tacheSerresConfigs}
              />
            )
          )}

          {activeScreen === 'gazoil' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <SuiviGazoil
                companyName={currentCompany.nom}
                gazoilStatus={gazoilStatus}
                mouvements={gazoilMouvements}
                onSetStockInitial={setStockInitialGazoil}
                onSetSeuilAlerte={setSeuilAlerteGazoil}
                onAddMouvement={addGazoilMouvement}
                onUpdateMouvement={updateGazoilMouvement}
                onDeleteMouvement={deleteGazoilMouvement}
                onLancerCommande={lancerCommandeGazoil}
                onCloturerCommande={cloturerCommandeGazoil}
                onRefreshLocal={refreshGazoilLocal}
                onSyncCloud={() => handleManualSyncReport(true)}
                pendingGazoilCount={syncSnapshot.pendingByQueue?.gazoil || 0}
                gazoilSyncError={
                  syncSnapshot.errors?.find(
                    (e) =>
                      String(e.table || '').includes('gazoil') ||
                      String(e.module || '').includes('gazoil') ||
                      e.code === 'SUPABASE_UNCONFIGURED' ||
                      e.code === 'SESSION_MISSING'
                  )?.message || null
                }
                onOpenGestion={() => setActiveScreen('gestion')}
                isReadOnly={isReadOnly}
              />
            )
          )}

          {activeScreen === 'recap' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <RecapWhatsApp
                recapText={recapWhatsAppText}
                selectedDate={selectedDate}
                totalPointes={stats.pointes}
                totalAbsents={stats.restants}
                totalSupp={heuresSupplementaires.length}
                pointageFinancier={pointageFinancier}
                pointesDetails={pointesDetails}
                pendingPointageCount={syncSnapshot.pendingByQueue?.pointage || 0}
                isSyncing={syncSnapshot.isSyncing}
                lastSyncAt={syncSnapshot.lastSuccessfulSyncAt}
                onRefreshSync={() => handleManualSync(true)}
              />
            )
          )}

          {activeScreen === 'gestion' && (
            isAnyCaporal ? (
              <AccessDeniedScreen
                isContractuel={isCaporalContractuel}
                isCaporalContractuelNew={isCaporalContractuelNew}
                onGoToRecolte={() => setActiveScreen(isCaporalContractuelNew ? 'caporal_contractuel' : isCaporalContractuel ? 'contractuelles' : 'recolte')}
              />
            ) : (
              <GestionPatron
                currentCompany={currentCompany}
                companies={companies}
                onSwitchCompany={switchCompany}
                allOuvriers={allOuvriers}
                taches={taches}
                domaines={domaines}
                defaultDomaineId={defaultDomaineId}
                onSaveDomaine={saveDomaine}
                onDeleteDomaine={deleteDomaine}
                onUpdateDomainesOrder={updateDomainesOrder}
                onSetDefaultDomaineId={setDefaultDomaineId}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                onNavigateCDD={() => setActiveScreen('contrats_cdd')}
              />
            )
          )}

          {activeScreen === 'contrats_cdd' && (
            <ContratsCDDModule />
          )}

          {/* Accès direct sécurisé à l'outil de sauvetage intégral (masqué pour caporal_contractuel) */}
          {!isCaporalContractuelNew && (
            <div className="mt-4 pt-3 border-t border-slate-200/80 pb-2">
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('lahcen:open-recovery'))}
                className="w-full py-2 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 font-black text-[11px] rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Database className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>RÉCUPÉRATION DES DONNÉES — MODE SÉCURISÉ</span>
              </button>
            </div>
          )}
        </main>

        {/* Bouton Flottant d'Aide & Guide de test (pour Administrateur) */}
        {!isAnyCaporal && (
          <button
            type="button"
            onClick={() => setShowHelpModal(true)}
            className="fixed bottom-18 right-4 sm:right-[calc(50%-200px)] z-30 bg-emerald-800 hover:bg-emerald-900 text-white p-2.5 rounded-full shadow-lg border-2 border-emerald-500/50 flex items-center justify-center transition active:scale-95 cursor-pointer"
            title="Guide & Comment tester"
          >
            <HelpCircle className="w-5 h-5 text-emerald-200" />
          </button>
        )}

        {/* Modale Pointage des Heures Supplémentaires */}
        {!isAnyCaporal && !isReadOnly && (
          <HeuresSupplementairesModal
            isOpen={showHeuresSuppModal}
            onClose={() => setShowHeuresSuppModal(false)}
            activeOuvriers={activeOuvriers}
            allOuvriers={allOuvriers}
            taches={taches}
            domaines={domaines}
            serres={serres}
            currentUser={activeUser}
            heuresSuppDetails={heuresSuppDetails}
            allHeuresSupplementaires={allHeuresSupplementaires}
            checkWorkerForHeuresSupp={checkWorkerForHeuresSupp}
            onSaveHeureSupp={saveHeureSupp}
            onRemoveHeureSupp={removeHeureSupp}
            selectedDate={selectedDate}
          />
        )}

        {/* Panneau de contrôle & état réel de la synchronisation */}
        <SyncStatusModal
          isOpen={showSyncModal}
          onClose={() => setShowSyncModal(false)}
          syncSnapshot={syncSnapshot}
          companyId={currentCompany.id}
          currentUser={activeUser}
          isReadOnly={isReadOnly}
          onForceSync={handleManualSync}
        />

        {/* Modale d'aide "Comment tester" */}
        <HelpModal
          isOpen={showHelpModal}
          onClose={() => setShowHelpModal(false)}
        />

        {/* Modale de Connexion / Changement de compte */}
        <LoginModal
          isOpen={showLoginModal}
          onClose={() => setShowLoginModal(false)}
          currentUser={activeUser}
          companyName={currentCompany.nom}
          onLoginSuccess={(user) => {
            switchUser(user);
            if (user.role === 'caporal_contractuel' || user.module_attribue === 'caporal_contractuel') {
              setActiveScreen('caporal_contractuel');
            } else if (user.role === 'caporal_contractuelles' || user.module_attribue === 'contractuelles') {
              setActiveScreen('contractuelles');
            } else if (user.role === 'caporal') {
              setActiveScreen('recolte');
            }
          }}
          onLogout={logout}
        />

        {/* Barre de navigation inférieure fixe */}
        <Navigation
          activeScreen={activeScreen}
          onSelectScreen={setActiveScreen}
          absentsCount={stats.restants}
          gazoilAlert={gazoilStatus.isStockBas}
          currentUserRole={
            isCaporalContractuelNew
              ? 'caporal_contractuel'
              : isCaporalContractuel
                ? 'caporal_contractuelles'
                : activeUser.role
          }
          currentUserModule={activeUser.module_attribue}
          onOpenAccountModal={() => setShowLoginModal(true)}
        />
      </div>
    </div>
  );
}

/**
 * Écran de blocage d'autorisation si un Caporal tente d'accéder à un écran administratif
 */
function AccessDeniedScreen({
  onGoToRecolte,
  isContractuel = false,
  isCaporalContractuelNew = false,
}: {
  onGoToRecolte: () => void;
  isContractuel?: boolean;
  isCaporalContractuelNew?: boolean;
}) {
  return (
    <div className="bg-white rounded-3xl p-6 text-center border-2 border-amber-300 shadow-md space-y-3 animate-in fade-in">
      <div className="w-12 h-12 bg-amber-100 text-amber-700 rounded-2xl flex items-center justify-center mx-auto">
        <ShieldAlert className="w-7 h-7" />
      </div>
      <h3 className="font-black text-slate-900 text-sm">Accès Réservé à l'Administrateur</h3>
      <p className="text-xs text-slate-600 leading-relaxed">
        {isCaporalContractuelNew ? (
          <>
            Votre compte <strong>Caporal Contractuel</strong> a un accès strictement dédié au pointage simultané,
            aux ouvriers partagés et à l'importation Excel. Les autres modules sont administrés par le patron.
          </>
        ) : isContractuel ? (
          <>
            Votre compte <strong>Caporal Contractuelles</strong> a un accès strictement dédié au module Contractuelles.
            Les autres modules sont administrés par le patron.
          </>
        ) : (
          <>
            Votre compte <strong>Caporal</strong> a un accès strictement dédié à la gestion de la récolte.
            Les paramètres et le pointage général sont administrés par le patron.
          </>
        )}
      </p>
      <button
        type="button"
        onClick={onGoToRecolte}
        className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-black py-2.5 rounded-xl text-xs transition shadow-xs"
      >
        {isCaporalContractuelNew
          ? 'Aller à mon espace Caporal Contractuel'
          : isContractuel
            ? 'Aller au module Contractuelles'
            : 'Aller au module Récolte'}
      </button>
    </div>
  );
}
