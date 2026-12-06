/**
 * Barre de navigation inférieure fixe
 * Conçue pour une manipulation fluide à une seule main avec le pouce sur mobile
 * Gère les restrictions de rôle (Caporal voit UNIQUEMENT Récolte et Compte)
 */

import React from 'react';
import {
  CheckCircle2,
  Tag,
  UserX,
  Fuel,
  MessageSquare,
  Settings,
  Grape,
  User,
  LogOut,
  Package,
  Clock,
  FileSpreadsheet,
  Banknote,
} from 'lucide-react';
import { UserRole } from '../types';

export type ActiveScreen =
  | 'pointage'
  | 'taches'
  | 'absences'
  | 'recolte'
  | 'contractuelles'
  | 'caporal_contractuel'
  | 'stock'
  | 'supplementaires'
  | 'export_paiement'
  | 'gazoil'
  | 'recap'
  | 'gestion'
  | 'heures_supp'
  | 'taches_supp'
  | 'contrats_cdd';

interface NavigationProps {
  activeScreen: ActiveScreen;
  onSelectScreen: (screen: ActiveScreen) => void;
  absentsCount: number;
  gazoilAlert?: boolean;
  currentUserRole?: UserRole;
  currentUserModule?: string;
  onOpenAccountModal?: () => void;
}

export const Navigation: React.FC<NavigationProps> = ({
  activeScreen,
  onSelectScreen,
  absentsCount,
  gazoilAlert = false,
  currentUserRole = 'admin',
  currentUserModule,
  onOpenAccountModal,
}) => {
  // Navigation pour le nouveau rôle Caporal Contractuel : Pointage Contractuel et Mon Compte uniquement
  if (currentUserRole === 'caporal_contractuel' || currentUserModule === 'caporal_contractuel') {
    return (
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-slate-200 shadow-xl px-2 py-1.5 pb-safe">
        <div className="max-w-md mx-auto grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onSelectScreen('caporal_contractuel')}
            className={`flex flex-col items-center justify-center py-2.5 px-2 rounded-xl transition active:scale-95 ${
              activeScreen === 'caporal_contractuel'
                ? 'text-emerald-950 bg-emerald-100 font-black shadow-xs border border-emerald-300'
                : 'text-slate-600 hover:text-slate-900 bg-slate-50 font-bold'
            }`}
          >
            <CheckCircle2 className="w-5 h-5 text-emerald-700 mb-0.5" />
            <span className="text-[11px] leading-tight text-center font-bold">Pointage</span>
          </button>

          <button
            type="button"
            onClick={onOpenAccountModal}
            className="flex flex-col items-center justify-center py-2.5 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition active:scale-95"
          >
            <User className="w-5 h-5 text-slate-600 mb-0.5" />
            <span className="text-[11px] leading-tight text-center">Mon Compte</span>
          </button>
        </div>
      </nav>
    );
  }

  // Navigation pour le rôle Caporal Contractuelles : Contractuelles et Mon Compte
  if (currentUserRole === 'caporal_contractuelles' || currentUserModule === 'contractuelles') {
    return (
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-slate-200 shadow-xl px-2 py-1.5 pb-safe">
        <div className="max-w-md mx-auto grid grid-cols-2 gap-2">
          {/* Module 1 : Pointage Contractuelles */}
          <button
            type="button"
            onClick={() => onSelectScreen('contractuelles')}
            className={`flex flex-col items-center justify-center py-2.5 px-2 rounded-xl transition active:scale-95 ${
              activeScreen === 'contractuelles'
                ? 'text-emerald-950 bg-emerald-100 font-black shadow-xs border border-emerald-300'
                : 'text-slate-600 hover:text-slate-900 bg-slate-50 font-bold'
            }`}
          >
            <FileSpreadsheet className="w-5 h-5 text-emerald-700 mb-0.5" />
            <span className="text-[11px] leading-tight text-center font-bold">Contractuelles</span>
          </button>

          {/* Mon Compte */}
          <button
            type="button"
            onClick={onOpenAccountModal}
            className="flex flex-col items-center justify-center py-2.5 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition active:scale-95"
          >
            <User className="w-5 h-5 text-slate-600 mb-0.5" />
            <span className="text-[11px] leading-tight text-center">Mon Compte</span>
          </button>
        </div>
      </nav>
    );
  }

  // Navigation pour le rôle Caporal : Récolte (Chargement/Déchargement) et Mon Compte
  // INTERDICTION STRICTE : Aucun accès ni bouton Heures Sup / Tâches Sup
  if (currentUserRole === 'caporal') {
    return (
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-slate-200 shadow-xl px-2 py-1.5 pb-safe">
        <div className="max-w-md mx-auto grid grid-cols-2 gap-2">
          {/* Module 1 : Récolte, Chargement & Déchargement */}
          <button
            type="button"
            onClick={() => onSelectScreen('recolte')}
            className={`flex flex-col items-center justify-center py-2.5 px-2 rounded-xl transition active:scale-95 ${
              activeScreen === 'recolte'
                ? 'text-emerald-950 bg-emerald-100 font-black shadow-xs border border-emerald-300'
                : 'text-slate-600 hover:text-slate-900 bg-slate-50 font-bold'
            }`}
          >
            <Grape className="w-5 h-5 text-emerald-700 mb-0.5" />
            <span className="text-[11px] leading-tight text-center font-bold">Récolte</span>
          </button>

          {/* Mon Compte */}
          <button
            type="button"
            onClick={onOpenAccountModal}
            className="flex flex-col items-center justify-center py-2.5 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition active:scale-95"
          >
            <User className="w-5 h-5 text-slate-600 mb-0.5" />
            <span className="text-[11px] leading-tight text-center">Mon Compte</span>
          </button>
        </div>
      </nav>
    );
  }

  // Navigation complète pour l'Administrateur
  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-slate-200 shadow-lg px-1 py-1.5 pb-safe">
      <div className="max-w-md mx-auto flex items-center gap-0.5 overflow-x-auto">
        {/* ÉCRAN 1 : POINTAGE */}
        <button
          type="button"
          onClick={() => onSelectScreen('pointage')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'pointage'
              ? 'text-emerald-700 bg-emerald-50 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <CheckCircle2
            className={`w-4 h-4 ${
              activeScreen === 'pointage' ? 'text-emerald-600 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Pointage</span>
        </button>

        {/* ÉCRAN 2 : TÂCHES */}
        <button
          type="button"
          onClick={() => onSelectScreen('taches')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'taches'
              ? 'text-purple-700 bg-purple-50 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <Tag
            className={`w-4 h-4 ${
              activeScreen === 'taches' ? 'text-purple-600 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Tâches</span>
        </button>

        {/* ÉCRAN 3 : ABSENCES */}
        <button
          type="button"
          onClick={() => onSelectScreen('absences')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'absences'
              ? 'text-amber-800 bg-amber-50 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <div className="relative">
            <UserX
              className={`w-4 h-4 ${
                activeScreen === 'absences' ? 'text-amber-600 stroke-[2.5]' : 'text-slate-500'
              }`}
            />
            {absentsCount > 0 && (
              <span className="absolute -top-1.5 -right-2 min-w-[13px] h-3 bg-amber-500 text-white font-black text-[8px] rounded-full flex items-center justify-center px-0.5">
                {absentsCount}
              </span>
            )}
          </div>
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Absents</span>
        </button>

        {/* ÉCRAN 4 : RÉCOLTE */}
        <button
          type="button"
          onClick={() => onSelectScreen('recolte')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'recolte'
              ? 'text-purple-800 bg-purple-100/70 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <Grape
            className={`w-4 h-4 ${
              activeScreen === 'recolte' ? 'text-purple-700 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Récolte</span>
        </button>

        {/* ÉCRAN 5 : CONTRACTUELLES (NOUVEAU MODULE) */}
        <button
          type="button"
          onClick={() => onSelectScreen('contractuelles')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'contractuelles'
              ? 'text-emerald-900 bg-emerald-100 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <FileSpreadsheet
            className={`w-4 h-4 ${
              activeScreen === 'contractuelles' ? 'text-emerald-700 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Contract.</span>
        </button>

        {/* ÉCRAN 6 : STOCK PRO */}
        <button
          type="button"
          onClick={() => onSelectScreen('stock')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'stock'
              ? 'text-indigo-800 bg-indigo-100 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <Package
            className={`w-4 h-4 ${
              activeScreen === 'stock' ? 'text-indigo-700 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Stock</span>
        </button>

        {/* ÉCRAN 7 : SUPPLÉMENTAIRES (ADMIN ONLY) */}
        <button
          type="button"
          onClick={() => onSelectScreen('supplementaires')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'supplementaires' || activeScreen === 'heures_supp' || activeScreen === 'taches_supp'
              ? 'text-amber-900 bg-amber-100 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <Clock
            className={`w-4 h-4 ${
              activeScreen === 'supplementaires' || activeScreen === 'heures_supp' || activeScreen === 'taches_supp'
                ? 'text-amber-700 stroke-[2.5]'
                : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight truncate">Supplém.</span>
        </button>

        {/* ÉCRAN 8 : EXPORT PAIEMENT EXCEL (MODULE INDÉPENDANT ADMIN ONLY) */}
        <button
          type="button"
          onClick={() => onSelectScreen('export_paiement')}
          className={`flex-1 min-w-[44px] shrink-0 flex flex-col items-center justify-center py-1 px-1 rounded-xl transition active:scale-95 ${
            activeScreen === 'export_paiement'
              ? 'text-emerald-950 bg-emerald-100 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
          title="EXPORT PAIEMENT EXCEL"
          aria-label="EXPORT PAIEMENT EXCEL"
        >
          <Banknote
            className={`w-4 h-4 ${
              activeScreen === 'export_paiement' ? 'text-emerald-800 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[7.5px] mt-0.5 tracking-tight whitespace-nowrap">Paiement</span>
        </button>

        {/* ÉCRAN 6 : GAZOIL */}
        <button
          type="button"
          onClick={() => onSelectScreen('gazoil')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'gazoil'
              ? 'text-slate-900 bg-slate-100 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <div className="relative">
            <Fuel
              className={`w-4 h-4 ${
                activeScreen === 'gazoil'
                  ? gazoilAlert
                    ? 'text-red-600 stroke-[2.5]'
                    : 'text-slate-900 stroke-[2.5]'
                  : gazoilAlert
                  ? 'text-red-500'
                  : 'text-slate-500'
              }`}
            />
            {gazoilAlert && (
              <span className="absolute -top-1 -right-1 w-2 h-2 bg-red-600 rounded-full animate-ping" />
            )}
          </div>
          <span className="text-[8px] mt-0.5 tracking-tight truncate">Gazoil</span>
        </button>

        {/* ÉCRAN 6 : WHATSAPP */}
        <button
          type="button"
          onClick={() => onSelectScreen('recap')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'recap'
              ? 'text-[#075E54] bg-emerald-50 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <MessageSquare
            className={`w-4 h-4 ${
              activeScreen === 'recap' ? 'text-[#25D366] stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[8px] mt-0.5 tracking-tight truncate">WhatsApp</span>
        </button>

        {/* ÉCRAN 7 : GESTION */}
        <button
          type="button"
          onClick={() => onSelectScreen('gestion')}
          className={`flex-1 min-w-[38px] shrink-0 flex flex-col items-center justify-center py-1 px-0.5 rounded-xl transition active:scale-95 ${
            activeScreen === 'gestion'
              ? 'text-slate-900 bg-slate-100 font-black'
              : 'text-slate-500 hover:text-slate-800 font-semibold'
          }`}
        >
          <Settings
            className={`w-4 h-4 ${
              activeScreen === 'gestion' ? 'text-slate-800 stroke-[2.5]' : 'text-slate-500'
            }`}
          />
          <span className="text-[8px] mt-0.5 tracking-tight truncate">Gestion</span>
        </button>
      </div>
    </nav>
  );
};
