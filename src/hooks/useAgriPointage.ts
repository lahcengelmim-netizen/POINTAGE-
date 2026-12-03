/**
 * Hook central pour gérer l'état réactif de l'application AgriPointage
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Company,
  Ouvrier,
  Tache,
  Pointage,
  Domaine,
  PointageStats,
  HeureSupplementaire,
  TypeSupplementaire,
  GazoilMouvementType,
  UserAccount,
  Serre,
  RecolteEntry,
  RecolteFilter,
  AffectationTache,
  TacheSerreConfig,
  OuvrierDomaineAffectation,
} from '../types';
import * as storage from '../services/storage';
import { isSupabaseConfigured, supabase } from '../services/supabaseClient';
import { getPermittedSyncScope, syncBidirectionalAll } from '../services/globalSyncService';
import { syncPointageQueueToSupabase } from '../services/supabaseSync';
import {
  OUTBOX_KEYS,
  classifySyncError,
  getOutboxOpForEntity,
  hasPendingOutboxEntity,
  recordSyncOutcome,
} from '../services/syncOutbox';
import { getTodayIsoDate } from '../utils/dateUtils';
import { generateWhatsAppRecap } from '../utils/whatsappFormatter';
import {
  calculerPointageFinancierMatin,
  CalculFinancierPointageResult,
} from '../utils/pointageFinancier';
import {
  createHeureSupplementaireServer,
  updateHeureSupplementaireServer,
  deleteHeureSupplementaireServer,
} from '../services/heuresSupplementairesService';

export { getTodayIsoDate };

export type PointWorkerSyncState =
  | 'synced'
  | 'pending_offline'
  | 'pending_session'
  | 'sync_error'
  | 'failed_local';

export interface PointWorkerResult {
  success: boolean;
  syncState: PointWorkerSyncState;
  message?: string;
  syncError?: string;
  pointage?: Pointage;
}

export function useAgriPointage() {
  const [selectedDate, setSelectedDate] = useState<string>(getTodayIsoDate);
  const [activeCompanyId, setActiveCompanyIdState] = useState<string>(storage.getActiveCompanyId);
  const [updateTick, setUpdateTick] = useState(0);

  // Multi-comptes & Utilisateur connecté (évalué en priorité pour verrouiller le cloisonnement company_id)
  const currentUser = useMemo(() => {
    void updateTick;
    return storage.getCurrentUser();
  }, [updateTick]);

  const effectiveCompanyId = useMemo(() => {
    if (
      currentUser &&
      currentUser.id !== 'usr_guest' &&
      currentUser.role !== 'admin' &&
      currentUser.company_id
    ) {
      return currentUser.company_id.trim();
    }
    return activeCompanyId;
  }, [activeCompanyId, currentUser]);

  // S'abonner aux changements de stockage (persistance localStorage + inter-composants)
  useEffect(() => {
    storage.initStorage();
    const unsubscribe = storage.subscribeToStorage(() => {
      setActiveCompanyIdState(storage.getActiveCompanyId());
      setUpdateTick((t) => t + 1);
    });
    return unsubscribe;
  }, []);

  // Déclencheur unifié après mutation (passe par le mutex globalSyncService sans boucle concurrente)
  const triggerUnifiedBackgroundSync = useCallback(
    (contextModule: string) => {
      const user = storage.getCurrentUser();
      if (!user || user.id === 'usr_guest' || !user.company_id) return;
      if (String(user.role || '').trim().toLowerCase() === 'lecteur') return;
      const targetCompanyId =
        user.role === 'admin' ? effectiveCompanyId : user.company_id.trim();
      void syncBidirectionalAll({
        companyId: targetCompanyId,
        user,
        dateIso: selectedDate,
        skipAdminBackfill: true,
      }).catch((err) => {
        const classified = classifySyncError(err, { module: contextModule });
        console.warn(`[sync:${contextModule}] Échec synchronisation arrière-plan:`, classified.message);
        recordSyncOutcome({
          errors: [classified],
          succeeded: false,
        });
      });
    },
    [effectiveCompanyId, selectedDate]
  );

  // Liste des sociétés
  const companies = useMemo(() => {
    // depend on updateTick
    void updateTick;
    return storage.getCompanies();
  }, [updateTick]);

  // Société courante (sans basculer sur companies[0] d'une autre entreprise)
  const currentCompany = useMemo(() => {
    const found = companies.find((c) => c.id === effectiveCompanyId);
    if (found) return found;
    return {
      id: effectiveCompanyId || 'cie_lahcen_pointeur',
      nom:
        effectiveCompanyId === 'cie_lahcen_pointeur'
          ? 'Lahcen Pointeur'
          : effectiveCompanyId || 'Domaine Agricole',
      code: (effectiveCompanyId || 'AGRI').slice(0, 6).toUpperCase(),
      createdAt: new Date().toISOString(),
    };
  }, [companies, effectiveCompanyId]);

  // Ouvriers de la société active
  const allOuvriers = useMemo(() => {
    void updateTick;
    return storage.getOuvriers(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  const activeOuvriers = useMemo(() => {
    return allOuvriers.filter((o) => o.actif);
  }, [allOuvriers]);

  // Tâches
  const taches = useMemo(() => {
    void updateTick;
    return storage.getTaches(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  // Domaines configurés (cloisonnés par entreprise)
  const domaines = useMemo(() => {
    void updateTick;
    return storage.getDomaines(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  const defaultDomaineId = useMemo(() => {
    void updateTick;
    return storage.getDefaultDomaineId(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  // Pointages pour la société et la date sélectionnée
  const pointages = useMemo(() => {
    void updateTick;
    return storage.getPointages(effectiveCompanyId, selectedDate);
  }, [effectiveCompanyId, selectedDate, updateTick]);

  // Heures supplémentaires pour la société et la date sélectionnée
  const heuresSupplementaires = useMemo(() => {
    void updateTick;
    return storage.getHeuresSupplementaires(effectiveCompanyId, selectedDate);
  }, [effectiveCompanyId, selectedDate, updateTick]);

  // Toutes les heures et tâches supplémentaires de la société (historique multi-dates)
  const allHeuresSupplementaires = useMemo(() => {
    void updateTick;
    return storage.getAllHeuresSupplementaires(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  // Les heures supplémentaires sont synchronisées via App.tsx -> syncBidirectionalAll (Admin & Lecteur)

  // Affectations de tâches pour la société et la date sélectionnée
  const affectations = useMemo(() => {
    void updateTick;
    return storage.getAffectations(effectiveCompanyId, selectedDate);
  }, [effectiveCompanyId, selectedDate, updateTick]);

  // Configuration multi-serres des tâches pour la société et la date sélectionnée
  const tacheSerresConfigs = useMemo<TacheSerreConfig[]>(() => {
    void updateTick;
    return storage.getTacheSerresConfigs(effectiveCompanyId, selectedDate);
  }, [effectiveCompanyId, selectedDate, updateTick]);

  // Affectations multi-domaines permanentes/par défaut (Caporal Contractuel)
  const ouvrierDomaineAffectations = useMemo<OuvrierDomaineAffectation[]>(() => {
    void updateTick;
    return storage.getOuvrierDomaineAffectations(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  // Ensemble des IDs d'ouvriers pointés pour la date sélectionnée (présents uniquement)
  const pointesOuvrierIds = useMemo(() => {
    return new Set(pointages.filter((p) => p.present !== false).map((p) => p.ouvrier_id));
  }, [pointages]);

  // Ouvriers pointés avec détails ouvrier + toutes ses tâches + serre par tâche + domaine (présents uniquement)
  const pointesDetails = useMemo(() => {
    const ouvriersMap = new Map(allOuvriers.map((o) => [o.id, o]));
    const tachesMap = new Map(taches.map((t) => [t.id, t]));
    const domainesMap = new Map(domaines.map((d) => [d.id, d]));
    const allSerresList = storage.getSerres(effectiveCompanyId);
    const serresMap = new Map(allSerresList.map((s) => [s.id, s]));

    const presentPtgs = pointages.filter((ptg) => ptg.present !== false);
    const ptgCountByWorker = new Map<string, number>();
    presentPtgs.forEach((p) => {
      ptgCountByWorker.set(p.ouvrier_id, (ptgCountByWorker.get(p.ouvrier_id) || 0) + 1);
    });

    return presentPtgs.map((ptg) => {
      const ptgDomId = ptg.domaine_id || defaultDomaineId;
      const hasMultiDomainePtgs = (ptgCountByWorker.get(ptg.ouvrier_id) || 0) > 1;
      const workerAffs = affectations.filter((a) => {
        if (a.ouvrier_id !== ptg.ouvrier_id) return false;
        if (!hasMultiDomainePtgs) return true;
        return (a.domaine_id || defaultDomaineId) === ptgDomId;
      });
      const workerTaches = workerAffs
        .map((a) => tachesMap.get(a.tache_id))
        .filter(Boolean) as Tache[];

      if (workerTaches.length === 0 && ptg.tache_id) {
        const legacyTache = tachesMap.get(ptg.tache_id);
        if (legacyTache) workerTaches.push(legacyTache);
      }

      const affectationDetails = workerAffs.map((aff) => ({
        affectation: aff,
        tache: tachesMap.get(aff.tache_id),
        domaine: domainesMap.get(aff.domaine_id || ptg.domaine_id || defaultDomaineId),
        serre: aff.serre_id && !aff.serre_id.includes(',') ? serresMap.get(aff.serre_id) : undefined,
      }));

      return {
        pointage: ptg,
        ouvrier: ouvriersMap.get(ptg.ouvrier_id),
        tache: workerTaches[0],
        taches: workerTaches,
        affectations: workerAffs as AffectationTache[],
        affectationDetails,
        domaine: domainesMap.get(ptg.domaine_id || defaultDomaineId),
      };
    });
  }, [pointages, affectations, allOuvriers, taches, domaines, defaultDomaineId, effectiveCompanyId]);

  // Détails des heures supplémentaires avec infos ouvrier et tâche
  const heuresSuppDetails = useMemo(() => {
    const ouvriersMap = new Map(allOuvriers.map((o) => [o.id, o]));
    const tachesMap = new Map(taches.map((t) => [t.id, t]));
    return heuresSupplementaires.map((item) => ({
      item,
      ouvrier: ouvriersMap.get(item.ouvrier_id),
      tache: item.tache_id ? tachesMap.get(item.tache_id) : undefined,
    }));
  }, [heuresSupplementaires, allOuvriers, taches]);

  // Ouvriers restants à pointer (actifs et non encore pointés)
  const ouvriersRestants = useMemo(() => {
    return activeOuvriers
      .filter((o) => !pointesOuvrierIds.has(o.id))
      .sort((a, b) => a.numero - b.numero);
  }, [activeOuvriers, pointesOuvrierIds]);

  // Absents (exactement la liste des ouvriers actifs non pointés pour la date sélectionnée)
  const absents = ouvriersRestants;

  // Statistiques permanentes
  const stats: PointageStats = useMemo(() => {
    const total = activeOuvriers.length;
    const pointes = pointesOuvrierIds.size;
    const restants = Math.max(0, total - pointes);
    const tauxPresence = total > 0 ? Math.round((pointes / total) * 100) : 0;
    return {
      totalActifs: total,
      pointes,
      restants,
      tauxPresence,
    };
  }, [activeOuvriers, pointesOuvrierIds]);

  // Texte Récap WhatsApp calculé en temps réel avec domaines et affectations multi-tâches
  const recapWhatsAppText = useMemo(() => {
    return generateWhatsAppRecap({
      dateIso: selectedDate,
      ouvriersActifs: activeOuvriers,
      taches,
      pointages,
      affectations,
      domaines,
      defaultDomaineId,
      heuresSupp: heuresSupplementaires,
    });
  }, [selectedDate, activeOuvriers, taches, pointages, affectations, domaines, defaultDomaineId, heuresSupplementaires]);

  // Récapitulatif financier automatique pour POINTAGE MATIN D1–D5
  const pointageFinancier = useMemo<CalculFinancierPointageResult>(() => {
    return calculerPointageFinancierMatin({
      pointages,
      affectations,
      taches,
      domaines,
      defaultDomaineId,
    });
  }, [pointages, affectations, taches, domaines, defaultDomaineId]);

  // --- ACTIONS ---

  // Valider un numéro d'ouvrier pour pointage
  const checkWorkerByNumber = useCallback(
    (numero: number | string): { valid: boolean; ouvrier?: Ouvrier; error?: string; isAlreadyPointed?: boolean; existingPointage?: Pointage } => {
      const num = Number(numero);
      // 1. L'ouvrier existe-t-il dans la liste des actifs de la société ?
      const ouvrier = activeOuvriers.find((o) => Number(o.numero) === num || String(o.numero) === String(numero));
      if (!ouvrier) {
        // Est-ce un ouvrier inactif ?
        const inactif = allOuvriers.find((o) => Number(o.numero) === num || String(o.numero) === String(numero));
        if (inactif) {
          return {
            valid: false,
            error: `L'ouvrier #${num} (${inactif.nom}) est désactivé. Réactivez-le dans l'onglet Gestion.`,
          };
        }
        return {
          valid: false,
          error: `Le numéro ${num} n'existe pas dans la liste des ouvriers de cette exploitation.`,
        };
      }

      // 2. Est-il déjà pointé présent pour la date sélectionnée ?
      const existing = pointages.find((p) => p.ouvrier_id === ouvrier.id && p.present !== false);
      if (existing) {
        return {
          valid: false,
          isAlreadyPointed: true,
          ouvrier,
          existingPointage: existing,
          error: `Ouvrier #${num} (${ouvrier.nom}) DÉJÀ POINTÉ aujourd'hui à ${existing.heure} !`,
        };
      }

      return { valid: true, ouvrier };
    },
    [activeOuvriers, allOuvriers, pointages]
  );

  // Enregistrer le pointage d'un ouvrier (avec confirmation réelle Supabase + suivi Outbox)
  const pointWorker = useCallback(
    async (
      ouvrierId: string,
      tacheId: string | null = null,
      domaineId?: string,
      serreId?: string | null,
      serreNom?: string | null
    ): Promise<PointWorkerResult> => {
      const user = storage.getCurrentUser();
      const res = storage.addPointage(
        effectiveCompanyId,
        ouvrierId,
        selectedDate,
        tacheId,
        domaineId || defaultDomaineId,
        serreId,
        serreNom,
        user && user.id !== 'usr_guest'
          ? {
              created_by_id: user.id,
              created_by_nom: user.nom || user.username,
              created_by_role: user.role,
              source_role: user.role,
            }
          : undefined
      );

      if (!res.success || !res.pointage) {
        return {
          success: false,
          syncState: 'failed_local',
          message: res.error || "Erreur lors de l'enregistrement.",
        };
      }

      const savedPointage = res.pointage;
      setUpdateTick((t) => t + 1);

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return {
          success: true,
          syncState: 'pending_offline',
          syncError: 'Réseau indisponible : conservé localement et dans la file Outbox.',
          message: 'Enregistré localement — Synchronisation en attente (hors ligne).',
          pointage: savedPointage,
        };
      }

      if (!isSupabaseConfigured) {
        return {
          success: true,
          syncState: 'sync_error',
          syncError: 'Configuration Supabase absente (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).',
          message: 'Enregistré localement — Configuration Supabase manquante.',
          pointage: savedPointage,
        };
      }

      try {
        const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
        if (sessionErr || !sessionData?.session) {
          return {
            success: true,
            syncState: 'pending_session',
            syncError:
              sessionErr?.message ||
              'Session Supabase absente ou expirée. Reconnectez-vous pour synchroniser.',
            message: 'Enregistré localement — Session Supabase requise.',
            pointage: savedPointage,
          };
        }

        const scope = getPermittedSyncScope(user && user.id !== 'usr_guest' ? user : null);
        const pushRes = await syncPointageQueueToSupabase({
          client: supabase,
          skipSessionCheck: true,
          allowedTables:
            scope.allowedCorePushTables.size > 0
              ? scope.allowedCorePushTables
              : new Set(['ouvriers', 'taches', 'domaines', 'serres', 'pointages', 'affectations', 'tache_serres']),
          force: true,
        });

        const stillPending = hasPendingOutboxEntity(
          OUTBOX_KEYS.POINTAGE,
          'pointages',
          savedPointage.id
        );
        const pendingOp = getOutboxOpForEntity(
          OUTBOX_KEYS.POINTAGE,
          'pointages',
          savedPointage.id
        );

        if (!stillPending && pushRes.errors.length === 0) {
          recordSyncOutcome({
            errors: [],
            succeeded: true,
            syncedAt: new Date().toISOString(),
          });
          setUpdateTick((t) => t + 1);
          triggerUnifiedBackgroundSync('pointages');
          return {
            success: true,
            syncState: 'synced',
            message: 'Pointage synchronisé et confirmé par Supabase.',
            pointage: savedPointage,
          };
        }

        const errDetail =
          pendingOp?.lastError ||
          pushRes.errors.map((e) => e.error).join(' | ') ||
          'Pointage conservé dans la file Outbox en attente de confirmation serveur.';

        const classifiedList = pushRes.errors.map(
          (e) =>
            e.classified ||
            classifySyncError(e.error, {
              module: 'pointage',
              table: e.table,
              entityId: e.entityId,
            })
        );
        if (classifiedList.length > 0) {
          recordSyncOutcome({ errors: classifiedList, succeeded: false });
        }
        setUpdateTick((t) => t + 1);

        return {
          success: true,
          syncState: 'sync_error',
          syncError: errDetail,
          message: errDetail,
          pointage: savedPointage,
        };
      } catch (err: any) {
        const classified = classifySyncError(err, {
          module: 'pointage',
          table: 'pointages',
          entityId: savedPointage.id,
        });
        recordSyncOutcome({ errors: [classified], succeeded: false });
        const isOfflineErr =
          (typeof navigator !== 'undefined' && navigator.onLine === false) ||
          classified.code === 'NETWORK_ERROR';
        return {
          success: true,
          syncState: isOfflineErr ? 'pending_offline' : 'sync_error',
          syncError: classified.message,
          message: classified.message,
          pointage: savedPointage,
        };
      }
    },
    [effectiveCompanyId, selectedDate, defaultDomaineId, triggerUnifiedBackgroundSync]
  );

  // Affectation des ouvriers et serres multiples aux tâches
  const setTaskWorkers = useCallback(
    (
      tacheId: string,
      ouvrierIds: string[],
      options?: { domaineId?: string; serreIds?: string[]; serreNoms?: string[] }
    ) => {
      const res = storage.setTaskWorkers(effectiveCompanyId, selectedDate, tacheId, ouvrierIds, options);
      if (res.success) {
        triggerUnifiedBackgroundSync('pointages');
      }
      return res;
    },
    [effectiveCompanyId, selectedDate, triggerUnifiedBackgroundSync]
  );

  const saveTaskSerres = useCallback(
    (tacheId: string, domaineId: string, serreIds: string[], serreNoms: string[]) => {
      const res = storage.updateTacheAffectationsSerres(
        effectiveCompanyId,
        selectedDate,
        tacheId,
        domaineId,
        serreIds,
        serreNoms
      );
      if (res.success) {
        triggerUnifiedBackgroundSync('pointages');
      }
      return res;
    },
    [effectiveCompanyId, selectedDate, triggerUnifiedBackgroundSync]
  );

  const removeWorkerFromTask = useCallback(
    (ouvrierId: string, tacheId: string) => {
      storage.removeWorkerFromTask(effectiveCompanyId, selectedDate, ouvrierId, tacheId);
      triggerUnifiedBackgroundSync('pointages');
    },
    [effectiveCompanyId, selectedDate, triggerUnifiedBackgroundSync]
  );

  const assignWorkerToTask = useCallback(
    (
      ouvrierId: string,
      tacheId: string,
      domaineId?: string,
      serreId?: string | null,
      serreNom?: string | null
    ) => {
      const res = storage.assignWorkerToTask(
        effectiveCompanyId,
        selectedDate,
        ouvrierId,
        tacheId,
        domaineId,
        serreId,
        serreNom
      );
      if (res.success) {
        triggerUnifiedBackgroundSync('pointages');
      }
      return res;
    },
    [effectiveCompanyId, selectedDate, triggerUnifiedBackgroundSync]
  );

  const updateAffectation = useCallback(
    (
      affectationId: string,
      updates: { tacheId?: string; domaineId?: string; serreId?: string | null; serreNom?: string | null }
    ) => {
      const res = storage.updateAffectationTache(affectationId, updates);
      if (res.success) {
        triggerUnifiedBackgroundSync('pointages');
      }
      return res;
    },
    [triggerUnifiedBackgroundSync]
  );

  const removeAffectation = useCallback((affectationId: string) => {
    storage.removeAffectationById(affectationId);
    triggerUnifiedBackgroundSync('pointages');
  }, [triggerUnifiedBackgroundSync]);

  // Sauvegarde et nettoyage complet
  const getLastBackupDate = useCallback(() => {
    return storage.getLastBackupDate();
  }, []);

  const recordBackupDate = useCallback(() => {
    storage.recordBackupDate();
  }, []);

  const clearAllDataPermanently = useCallback(() => {
    storage.clearAllDataPermanently();
  }, []);

  // Modifier un pointage existant (tâche et/ou domaine)
  const updatePointage = useCallback(
    (pointageId: string, updates: { tacheId?: string | null; domaineId?: string }) => {
      storage.updatePointage(pointageId, {
        tache_id: updates.tacheId,
        domaine_id: updates.domaineId,
      });
      setUpdateTick((t) => t + 1);
      triggerUnifiedBackgroundSync('pointages');
    },
    [triggerUnifiedBackgroundSync]
  );

  // Modifier la tâche d'un pointage existant (rétro-compatibilité)
  const updateTask = useCallback((pointageId: string, tacheId: string | null) => {
    storage.updatePointageTache(pointageId, tacheId);
    setUpdateTick((t) => t + 1);
    triggerUnifiedBackgroundSync('pointages');
  }, [triggerUnifiedBackgroundSync]);

  // Gestion des domaines
  const saveDomaine = useCallback(
    (dom: { id?: string; nom: string; ordre?: number }) => {
      const res = storage.saveDomaine(dom, effectiveCompanyId);
      if (res?.id) triggerUnifiedBackgroundSync('referentiels');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const deleteDomaine = useCallback(
    (id: string) => {
      const res = storage.deleteDomaine(id, effectiveCompanyId);
      if (res.success) triggerUnifiedBackgroundSync('referentiels');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const updateDomainesOrder = useCallback(
    (domList: Domaine[]) => {
      storage.updateDomainesOrder(domList, effectiveCompanyId);
      triggerUnifiedBackgroundSync('referentiels');
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const setDefaultDomaineId = useCallback((id: string) => {
    storage.setDefaultDomaineId(id);
  }, []);

  // Annuler / supprimer un pointage (en cas d'erreur de frappe)
  const removePointage = useCallback((pointageId: string) => {
    storage.deletePointage(pointageId);
    setUpdateTick((t) => t + 1);
    triggerUnifiedBackgroundSync('pointages');
  }, [triggerUnifiedBackgroundSync]);

  // Passer un ouvrier en Absent (retire ses affectations de tâches du jour)
  const passerEnAbsent = useCallback(
    (ouvrierId: string, date?: string) => {
      const targetDate = date || selectedDate;
      const res = storage.passerPointageEnAbsent(effectiveCompanyId, ouvrierId, targetDate);
      if (res.success) {
        setUpdateTick((t) => t + 1);
        triggerUnifiedBackgroundSync('pointages');
      }
      return res;
    },
    [effectiveCompanyId, selectedDate, triggerUnifiedBackgroundSync]
  );

  // Passer un ouvrier en Présent (sans tâche, avec domaine du jour)
  const passerEnPresent = useCallback(
    (ouvrierId: string, date?: string, domaineId?: string) => {
      const targetDate = date || selectedDate;
      const res = storage.passerPointageEnPresent(
        effectiveCompanyId,
        ouvrierId,
        targetDate,
        domaineId || defaultDomaineId
      );
      if (res.success) {
        setUpdateTick((t) => t + 1);
        triggerUnifiedBackgroundSync('pointages');
      }
      return res;
    },
    [effectiveCompanyId, selectedDate, defaultDomaineId, triggerUnifiedBackgroundSync]
  );

  // Changer de domaine pour un pointage
  const changerDomaine = useCallback(
    (pointageId: string, newDomaineId: string) => {
      storage.updatePointageDomaine(pointageId, newDomaineId);
      setUpdateTick((t) => t + 1);
      triggerUnifiedBackgroundSync('pointages');
    },
    [triggerUnifiedBackgroundSync]
  );

  // Nombre de tâches affectées à un ouvrier pour une date
  const getWorkerTasksCount = useCallback(
    (ouvrierId: string, date?: string) => {
      const targetDate = date || selectedDate;
      return storage.getWorkerAffectationsCount(effectiveCompanyId, ouvrierId, targetDate);
    },
    [effectiveCompanyId, selectedDate]
  );

  // Valider un ouvrier pour les heures supplémentaires
  const checkWorkerForHeuresSupp = useCallback(
    (numero: number | string): { valid: boolean; ouvrier?: Ouvrier; error?: string; existingEntries?: HeureSupplementaire[] } => {
      const num = Number(numero);
      const ouvrier = activeOuvriers.find((o) => Number(o.numero) === num || String(o.numero) === String(numero));
      if (!ouvrier) {
        const inactif = allOuvriers.find((o) => Number(o.numero) === num || String(o.numero) === String(numero));
        if (inactif) {
          return {
            valid: false,
            error: `L'ouvrier #${num} (${inactif.nom}) est désactivé.`,
          };
        }
        return {
          valid: false,
          error: `Le numéro ${num} n'existe pas dans la liste des ouvriers.`,
        };
      }

      const existingEntries = heuresSupplementaires.filter((h) => h.ouvrier_id === ouvrier.id);
      return { valid: true, ouvrier, existingEntries };
    },
    [activeOuvriers, allOuvriers, heuresSupplementaires]
  );

  // Enregistrer ou modifier une entrée en heures supplémentaires (par heures ou par tâche)
  const saveHeureSupp = useCallback(
    async (
      ouvrierId: string,
      data: {
        id?: string;
        date?: string;
        type: TypeSupplementaire;
        tache_id?: string | null;
        nom_tache?: string | null;
        quantite?: number | null;
        unite?: string;
        heures?: number | null;
        domaine_id?: string | null;
        serre_id?: string | null;
        observation?: string | null;
        created_by_id?: string | null;
        created_by_nom?: string | null;
        updated_by_id?: string | null;
        updated_by_nom?: string | null;
      }
    ): Promise<{ success: boolean; message?: string; item?: HeureSupplementaire; isUpdated?: boolean }> => {
      const targetDate = data.date || selectedDate;
      const ouvrier = activeOuvriers.find((o) => o.id === ouvrierId) || allOuvriers.find((o) => o.id === ouvrierId);

      // Si un ID est fourni -> Modification sur le serveur
      if (data.id) {
        const sRes = await updateHeureSupplementaireServer(data.id, {
          type: data.type,
          tache_id: data.tache_id,
          nom_tache: data.nom_tache,
          quantite: data.quantite,
          unite: data.unite,
          heures: data.heures,
          domaine_id: data.domaine_id,
          serre_id: data.serre_id,
          observation: data.observation,
          date: targetDate,
        });

        if (!sRes.success) {
          return { success: false, message: sRes.error || 'Erreur lors de la mise à jour sur le serveur.' };
        }

        const localRes = storage.saveHeureSupplementaire(effectiveCompanyId, ouvrierId, targetDate, data);
        return {
          success: true,
          item: sRes.item || localRes.item,
          isUpdated: true,
          message: 'Opération mise à jour avec succès !',
        };
      } else {
        // Sinon -> Création sur le serveur
        if (!ouvrier) {
          return { success: false, message: 'Ouvrier introuvable dans cette exploitation.' };
        }

        const sRes = await createHeureSupplementaireServer({
          ouvrier_id: ouvrierId,
          numero_ouvrier: ouvrier.numero,
          nom_ouvrier: ouvrier.nom,
          date: targetDate,
          type: data.type,
          tache_id: data.tache_id,
          nom_tache: data.nom_tache,
          quantite: data.quantite,
          unite: data.unite,
          heures: data.heures,
          domaine_id: data.domaine_id,
          serre_id: data.serre_id,
          observation: data.observation,
        });

        if (!sRes.success) {
          return { success: false, message: sRes.error || 'Erreur lors de l\'enregistrement sur le serveur.' };
        }

        const itemToSave = sRes.item || data;
        const localRes = storage.saveHeureSupplementaire(effectiveCompanyId, ouvrierId, targetDate, {
          ...data,
          id: sRes.item?.id,
        });

        return {
          success: true,
          item: sRes.item || localRes.item,
          isUpdated: false,
          message: 'Opération enregistrée avec succès !',
        };
      }
    },
    [effectiveCompanyId, selectedDate, activeOuvriers, allOuvriers]
  );

  // Enregistrer une entrée en heures supplémentaires (rétro-compatibilité)
  const pointHeuresSupp = useCallback(
    async (ouvrierId: string, heures?: number | null): Promise<{ success: boolean; message?: string }> => {
      const res = await saveHeureSupp(ouvrierId, {
        type: 'heures',
        quantite: heures,
        heures,
        unite: 'HEURE',
      });
      return { success: res.success, message: res.message };
    },
    [saveHeureSupp]
  );

  // Supprimer une entrée en heures supplémentaires
  const removeHeureSupp = useCallback(async (id: string): Promise<{ success: boolean; message?: string }> => {
    const sRes = await deleteHeureSupplementaireServer(id);
    if (!sRes.success) {
      return { success: false, message: sRes.error || 'Erreur lors de la suppression sur le serveur.' };
    }
    storage.deleteHeureSupplementaire(id);
    return { success: true, message: 'Opération supprimée avec succès.' };
  }, []);

  // Changer de société (Admin uniquement)
  const switchCompany = useCallback((companyId: string) => {
    storage.setActiveCompanyId(companyId);
    setActiveCompanyIdState(companyId);
  }, []);

  // --- GAZOIL (SUIVI DU CARBURANT) ---
  const gazoilStatus = useMemo(() => {
    void updateTick;
    return storage.calculerStockGazoil(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  const gazoilMouvements = useMemo(() => {
    void updateTick;
    return storage.getGazoilMouvements(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  // Vérifier et notifier si passage sous le seuil
  useEffect(() => {
    storage.checkAndNotifyStockBas(effectiveCompanyId);
  }, [effectiveCompanyId, gazoilStatus.stockActuel, gazoilStatus.isStockBas]);

  const setStockInitialGazoil = useCallback(
    (stockInitial: number) => {
      const res = storage.setStockInitialGazoil(effectiveCompanyId, stockInitial);
      triggerUnifiedBackgroundSync('gazoil');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const setSeuilAlerteGazoil = useCallback(
    (seuil: number) => {
      const res = storage.setSeuilAlerteGazoil(effectiveCompanyId, seuil);
      triggerUnifiedBackgroundSync('gazoil');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const addGazoilMouvement = useCallback(
    (mvt: {
      type: GazoilMouvementType;
      date: string;
      quantite: number;
      engin_ou_tache?: string;
      remarque?: string;
    }) => {
      const res = storage.addGazoilMouvement(effectiveCompanyId, mvt);
      if (res.success) triggerUnifiedBackgroundSync('gazoil');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const updateGazoilMouvement = useCallback(
    (
      id: string,
      patch: {
        type: GazoilMouvementType;
        date: string;
        quantite: number;
        engin_ou_tache?: string;
        remarque?: string;
      }
    ) => {
      const res = storage.updateGazoilMouvement(effectiveCompanyId, id, patch);
      if (res.success) triggerUnifiedBackgroundSync('gazoil');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const deleteGazoilMouvement = useCallback(
    (id: string) => {
      storage.deleteGazoilMouvement(effectiveCompanyId, id);
      triggerUnifiedBackgroundSync('gazoil');
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const lancerCommandeGazoil = useCallback(
    (quantite: number, dateStr: string, tel?: string) => {
      const res = storage.lancerCommandeGazoil(effectiveCompanyId, quantite, dateStr, tel);
      if (res.success) triggerUnifiedBackgroundSync('gazoil');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const cloturerCommandeGazoil = useCallback(() => {
    storage.cloturerCommandeGazoil(effectiveCompanyId);
    triggerUnifiedBackgroundSync('gazoil');
  }, [effectiveCompanyId, triggerUnifiedBackgroundSync]);

  const refreshGazoilLocal = useCallback(() => {
    storage.initStorage();
    setUpdateTick((t) => t + 1);
  }, []);

  const users = useMemo(() => {
    void updateTick;
    return storage.getUsers();
  }, [updateTick]);

  const switchUser = useCallback((user: UserAccount) => {
    storage.setCurrentUser(user);
  }, []);

  const logout = useCallback(() => {
    storage.logoutUser();
  }, []);

  // Serres (Greenhouses)
  const serres = useMemo(() => {
    void updateTick;
    return storage.getSerres(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  const saveSerre = useCallback(
    (data: { id?: string; code: string; nom: string; actif?: boolean; domaine_id?: string | null }) => {
      const res = storage.saveSerre(effectiveCompanyId, data);
      if (res.success) triggerUnifiedBackgroundSync('referentiels');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const deleteSerre = useCallback((id: string) => {
    const res = storage.deleteSerre(id);
    if (res.success) triggerUnifiedBackgroundSync('referentiels');
    return res;
  }, [triggerUnifiedBackgroundSync]);

  const toggleSerreActif = useCallback((id: string) => {
    storage.toggleSerreActif(id);
    triggerUnifiedBackgroundSync('referentiels');
  }, [triggerUnifiedBackgroundSync]);

  // Récolte (Harvest)
  const allRecoltes = useMemo(() => {
    void updateTick;
    return storage.getRecoltes(effectiveCompanyId);
  }, [effectiveCompanyId, updateTick]);

  const addRecolte = useCallback(
    (
      entries: Parameters<typeof storage.addRecolteEntries>[1],
      author: { id: string; nom: string }
    ) => {
      const res = storage.addRecolteEntries(effectiveCompanyId, entries, author);
      if (res.success) triggerUnifiedBackgroundSync('recolte');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const updateRecolte = useCallback(
    (
      id: string,
      partial: { caisses?: number; notes?: string; date?: string; serre_id?: string; serre_nom?: string },
      updatedBy: { id: string; nom: string }
    ) => {
      const res = storage.updateRecolteEntry(id, partial, updatedBy);
      if (res.success) triggerUnifiedBackgroundSync('recolte');
      return res;
    },
    [triggerUnifiedBackgroundSync]
  );

  const deleteRecolte = useCallback((id: string) => {
    const res = storage.deleteRecolteEntry(id);
    if (res?.success) triggerUnifiedBackgroundSync('recolte');
    return res;
  }, [triggerUnifiedBackgroundSync]);

  const syncRecolte = useCallback(async () => {
    return await storage.syncRecolteWithServer(effectiveCompanyId);
  }, [effectiveCompanyId]);

  // Caporal Contractuel : gestion des ouvriers partagés, multi-domaines et pointage simultané
  const saveOuvrierDomaineAffectation = useCallback(
    (data: Parameters<typeof storage.saveOuvrierDomaineAffectation>[1]) => {
      const res = storage.saveOuvrierDomaineAffectation(effectiveCompanyId, data);
      if (res.success) triggerUnifiedBackgroundSync('pointages');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const deleteOuvrierDomaineAffectation = useCallback(
    (id: string) => {
      const res = storage.deleteOuvrierDomaineAffectation(effectiveCompanyId, id);
      if (res.success) triggerUnifiedBackgroundSync('pointages');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const addCaporalContractuelOuvrier = useCallback(
    (data: Parameters<typeof storage.addCaporalContractuelOuvrier>[1]) => {
      const res = storage.addCaporalContractuelOuvrier(effectiveCompanyId, data);
      if (res.success) triggerUnifiedBackgroundSync('referentiels');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  const batchSimultaneousPointage = useCallback(
    (params: Parameters<typeof storage.batchSimultaneousPointage>[1]) => {
      const res = storage.batchSimultaneousPointage(effectiveCompanyId, params);
      if (res.success) triggerUnifiedBackgroundSync('pointages');
      return res;
    },
    [effectiveCompanyId, triggerUnifiedBackgroundSync]
  );

  return {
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
    pointesOuvrierIds,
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
    getLastBackupDate,
    recordBackupDate,
    clearAllDataPermanently,
    updatePointage,
    updateTask,
    saveDomaine,
    deleteDomaine,
    updateDomainesOrder,
    setDefaultDomaineId,
    removePointage,
    passerEnAbsent,
    passerEnPresent,
    changerDomaine,
    getWorkerTasksCount,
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
    // Stockage & Quota
    storageQuotaError: storage.getStorageQuotaError(),
    clearStorageQuotaError: storage.clearStorageQuotaError,
    // Multi-comptes
    currentUser,
    users,
    switchUser,
    logout,
    saveUser: storage.saveUser,
    toggleUserActif: storage.toggleUserActif,
    deleteUser: storage.deleteUser,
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
  };
}
