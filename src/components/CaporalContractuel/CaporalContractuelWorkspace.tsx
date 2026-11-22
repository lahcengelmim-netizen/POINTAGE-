import React, { useState } from 'react';
import { CheckSquare, Users, FileSpreadsheet, ClipboardCheck } from 'lucide-react';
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
import {
  BatchSimultaneousPointageResult,
  BatchSimultaneousPointageWorkerInput,
  SaveOuvrierResult,
} from '../../services/storage';
import { CaporalContractuelPointageTab } from './CaporalContractuelPointageTab';
import { CaporalContractuelOuvriersTab } from './CaporalContractuelOuvriersTab';
import { CaporalContractuelExcelImportTab } from './CaporalContractuelExcelImportTab';

interface CaporalContractuelWorkspaceProps {
  companyId: string;
  selectedDate: string;
  onSelectDate: (date: string) => void;
  allOuvriers: Ouvrier[];
  activeOuvriers: Ouvrier[];
  domaines: Domaine[];
  defaultDomaineId: string;
  serres: Serre[];
  taches: Tache[];
  pointages: Pointage[];
  affectations: AffectationTache[];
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

type WorkspaceTab = 'pointage' | 'ouvriers' | 'import_excel';

export const CaporalContractuelWorkspace: React.FC<CaporalContractuelWorkspaceProps> = ({
  companyId,
  selectedDate,
  onSelectDate,
  allOuvriers,
  activeOuvriers,
  domaines,
  defaultDomaineId,
  serres,
  taches,
  pointages,
  affectations,
  ouvrierDomaineAffectations,
  currentUser,
  onAddOuvrier,
  onSaveAffectation,
  onDeleteAffectation,
  onBatchSimultaneousPointage,
}) => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('pointage');

  return (
    <div className="space-y-3 pb-20">
      {/* Bannière d'accueil du rôle Caporal Contractuel */}
      <div className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-800 text-white rounded-2xl p-3.5 shadow-sm border border-emerald-700/60">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-5 h-5 text-emerald-200" />
            </div>
            <div>
              <h2 className="text-sm font-black tracking-tight">Caporal Contractuel</h2>
              <p className="text-[10px] text-emerald-200 font-medium">
                Pointage simultané multi-domaines • Ouvriers partagés • Import Excel
              </p>
            </div>
          </div>
          <span className="text-[10px] font-black bg-white/15 px-2 py-1 rounded-lg shrink-0">
            {activeOuvriers.length} actifs
          </span>
        </div>
      </div>

      {/* Onglets de navigation du module */}
      <div className="bg-white p-1 rounded-2xl border border-slate-200 grid grid-cols-3 gap-1 shadow-2xs text-xs font-bold">
        <button
          type="button"
          onClick={() => setActiveTab('pointage')}
          className={`py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition cursor-pointer ${
            activeTab === 'pointage'
              ? 'bg-emerald-700 text-white font-black shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <CheckSquare className="w-3.5 h-3.5 shrink-0" />
          <span>Pointage</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('ouvriers')}
          className={`py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition cursor-pointer ${
            activeTab === 'ouvriers'
              ? 'bg-emerald-700 text-white font-black shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Users className="w-3.5 h-3.5 shrink-0" />
          <span>Ouvriers & DT</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('import_excel')}
          className={`py-2 px-1 rounded-xl flex items-center justify-center gap-1 transition cursor-pointer ${
            activeTab === 'import_excel'
              ? 'bg-emerald-700 text-white font-black shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
          <span>Import Excel</span>
        </button>
      </div>

      {/* Contenu de l'onglet actif */}
      {activeTab === 'pointage' && (
        <CaporalContractuelPointageTab
          selectedDate={selectedDate}
          onSelectDate={onSelectDate}
          activeOuvriers={activeOuvriers}
          domaines={domaines}
          defaultDomaineId={defaultDomaineId}
          serres={serres}
          taches={taches}
          pointages={pointages}
          affectations={affectations}
          ouvrierDomaineAffectations={ouvrierDomaineAffectations}
          currentUser={currentUser}
          onBatchSimultaneousPointage={onBatchSimultaneousPointage}
        />
      )}

      {activeTab === 'ouvriers' && (
        <CaporalContractuelOuvriersTab
          allOuvriers={allOuvriers}
          domaines={domaines}
          serres={serres}
          taches={taches}
          ouvrierDomaineAffectations={ouvrierDomaineAffectations}
          currentUser={currentUser}
          onAddOuvrier={onAddOuvrier}
          onSaveAffectation={onSaveAffectation}
          onDeleteAffectation={onDeleteAffectation}
        />
      )}

      {activeTab === 'import_excel' && (
        <CaporalContractuelExcelImportTab
          companyId={companyId}
          selectedDate={selectedDate}
          allOuvriers={allOuvriers}
          domaines={domaines}
          serres={serres}
          taches={taches}
          currentUser={currentUser}
        />
      )}
    </div>
  );
};
