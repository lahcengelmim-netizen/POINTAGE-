/**
 * ÉCRAN 3 — RÉCAPITULATIF DU JOUR (Format WhatsApp)
 * Génère le texte dans le format exact demandé, prêt à copier et coller.
 */

import React, { useState } from 'react';
import {
  Copy,
  Share2,
  Check,
  Send,
  MessageSquare,
  Sparkles,
  Banknote,
  RefreshCw,
} from 'lucide-react';
import { CalculFinancierPointageResult } from '../utils/pointageFinancier';
import { AffectationTache, Domaine, Ouvrier, Pointage, Serre, Tache } from '../types';
import { formatTacheLabel } from '../utils/tacheUtils';
import { formatDateJJMM } from '../utils/whatsappFormatter';

interface RecapAffectationDetail {
  affectation: AffectationTache;
  tache?: Tache;
  domaine?: Domaine;
  serre?: Serre;
}

interface RecapPointageDetail {
  pointage: Pointage;
  ouvrier?: Ouvrier;
  tache?: Tache;
  domaine?: Domaine;
  affectationDetails?: RecapAffectationDetail[];
}

interface RecapWhatsAppProps {
  recapText: string;
  selectedDate: string;
  totalPointes: number;
  totalAbsents: number;
  totalSupp?: number;
  pointageFinancier?: CalculFinancierPointageResult;
  pointesDetails?: RecapPointageDetail[];
  pendingPointageCount?: number;
  isSyncing?: boolean;
  lastSyncAt?: string | null;
  onRefreshSync?: () => Promise<void> | void;
}

export const RecapWhatsApp: React.FC<RecapWhatsAppProps> = ({
  recapText,
  selectedDate,
  totalPointes,
  totalAbsents,
  totalSupp = 0,
  pointageFinancier,
  pointesDetails = [],
  pendingPointageCount = 0,
  isSyncing = false,
  lastSyncAt = null,
  onRefreshSync,
}) => {
  const [copied, setCopied] = useState(false);
  const [shareStatus, setShareStatus] = useState<string | null>(null);

  // Copier dans le presse-papier
  const handleCopy = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(recapText);
      } else {
        // Méthode de secours
        const textArea = document.createElement('textarea');
        textArea.value = recapText;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setShareStatus('Impossible de copier automatiquement. Veuillez sélectionner le texte ci-dessous.');
      setTimeout(() => setShareStatus(null), 3000);
    }
  };

  // Partager via Web Share API ou lien direct WhatsApp
  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Lahcen Pointeur',
          text: recapText,
        });
        setShareStatus('Message partagé avec succès !');
        setTimeout(() => setShareStatus(null), 3000);
        return;
      } catch (err: unknown) {
        // L'utilisateur a peut-être annulé le partage
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    // Fallback direct vers WhatsApp Web / Mobile
    const encoded = encodeURIComponent(recapText);
    const whatsappUrl = `https://api.whatsapp.com/send?text=${encoded}`;
    window.open(whatsappUrl, '_blank');
  };

  return (
    <div className="space-y-3 pb-24">
      {/* Barre de statut multi-appareils & actualisation Supabase */}
      {(onRefreshSync || pendingPointageCount > 0 || lastSyncAt) && (
        <div
          className={`rounded-2xl px-3 py-2 border text-xs flex items-center justify-between gap-2 ${
            pendingPointageCount > 0
              ? 'bg-amber-50 border-amber-300 text-amber-950'
              : 'bg-white border-slate-200 text-slate-700'
          }`}
        >
          <div className="min-w-0">
            <div className="font-black truncate">
              {pendingPointageCount > 0
                ? `${pendingPointageCount} pointage(s) en attente de synchronisation`
                : 'Données partagées D1–D5 (Supabase + local)'}
            </div>
            {lastSyncAt && (
              <div className="text-[10px] text-slate-500">
                Dernière synchro :{' '}
                {new Date(lastSyncAt).toLocaleTimeString('fr-FR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </div>
            )}
          </div>
          {onRefreshSync && (
            <button
              type="button"
              disabled={isSyncing}
              onClick={() => void onRefreshSync()}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-black text-[11px] transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Synchro...' : 'Actualiser'}</span>
            </button>
          )}
        </div>
      )}

      {/* Barre d'actions principales à gros boutons */}
      <div className="grid grid-cols-2 gap-2">
        {/* Bouton COPIER */}
        <button
          type="button"
          onClick={handleCopy}
          className={`h-14 rounded-2xl font-black text-sm flex items-center justify-center gap-2 shadow-md transition-all active:scale-[0.98] ${
            copied
              ? 'bg-emerald-600 text-white'
              : 'bg-white hover:bg-slate-50 text-slate-800 border-2 border-slate-300'
          }`}
        >
          {copied ? (
            <>
              <Check className="w-5 h-5 text-white" />
              <span>COPIÉ DANS LE PRESSE-PAPIER !</span>
            </>
          ) : (
            <>
              <Copy className="w-5 h-5 text-emerald-600" />
              <span>COPIER LE MESSAGE</span>
            </>
          )}
        </button>

        {/* Bouton PARTAGER WHATSAPP */}
        <button
          type="button"
          onClick={handleShare}
          className="h-14 bg-[#25D366] hover:bg-[#20ba59] active:scale-[0.98] text-white font-black text-sm rounded-2xl shadow-md flex items-center justify-center gap-2 transition"
        >
          <Share2 className="w-5 h-5" />
          <span>PARTAGER WHATSAPP</span>
        </button>
      </div>

      {/* Notification de statut */}
      {shareStatus && (
        <div className="bg-slate-800 text-white text-xs py-2 px-3 rounded-xl text-center font-bold">
          {shareStatus}
        </div>
      )}

      {/* Bandeau récapitulatif financier */}
      {pointageFinancier && pointageFinancier.categoriesPresentes.length > 0 && (
        <div className="bg-gradient-to-r from-emerald-900 to-slate-900 text-white p-3 rounded-2xl flex items-center justify-between text-xs shadow-xs border border-emerald-800/60">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
              <Banknote className="w-4 h-4" />
            </div>
            <div className="truncate">
              <span className="font-black text-slate-100">Total financier : </span>
              <span className="text-[11px] text-emerald-300">
                {pointageFinancier.categoriesPresentes.map((c) => `${c.nomAffiche}: ${c.montantTotal} DH`).join(' • ')}
              </span>
            </div>
          </div>
          <span className="font-mono font-black text-sm text-emerald-300 shrink-0 ml-2">
            {pointageFinancier.totalGeneralDH.toLocaleString('fr-FR')} DH
          </span>
        </div>
      )}

      {/* Prévisualisation façon WhatsApp */}
      <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
        {/* En-tête style conversation WhatsApp */}
        <div className="bg-[#075E54] text-white px-3 py-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center">
              <MessageSquare className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="text-xs font-black tracking-wide">
                Groupe Pointage Domaine
              </div>
              <div className="text-[10px] text-emerald-200">
                Aperçu du texte généré (règles strictes)
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 text-[11px] font-bold bg-white/15 px-2 py-0.5 rounded-full">
            <span>{totalPointes} prés.</span>
            <span>•</span>
            <span className="text-amber-300">{totalAbsents} abs.</span>
            {totalSupp > 0 && (
              <>
                <span>•</span>
                <span className="text-amber-400 font-extrabold">{totalSupp} sup.</span>
              </>
            )}
            {pointageFinancier && pointageFinancier.totalGeneralDH > 0 && (
              <>
                <span>•</span>
                <span className="text-emerald-300 font-extrabold">{pointageFinancier.totalGeneralDH} DH</span>
              </>
            )}
          </div>
        </div>

        {/* Fond de discussion style WhatsApp avec bulle */}
        <div className="p-4 bg-[#ECE5DD] relative min-h-[220px]">
          {/* Bulle verte de message sortant */}
          <div className="bg-[#E7FFDB] text-slate-900 rounded-2xl rounded-tr-xs p-3.5 shadow-sm max-w-[96%] ml-auto border border-[#c4e5b5]">
            {/* Texte formatté respectant scrupuleusement la casse et les séparateurs */}
            <pre className="font-mono text-xs sm:text-sm font-bold whitespace-pre-wrap break-all leading-relaxed tracking-wide select-all">
              {recapText}
            </pre>

            {/* Heure et coches bleues WhatsApp */}
            <div className="flex items-center justify-end gap-1 mt-2 text-[10px] text-slate-500 font-sans">
              <span>
                {new Date().toLocaleTimeString('fr-FR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span className="text-[#34B7F1] font-bold">✓✓</span>
            </div>
          </div>
        </div>

        {/* Explication des règles de format */}
        <div className="p-3 bg-slate-50 border-t border-slate-200 text-xs text-slate-600 space-y-1">
          <div className="font-bold text-slate-800 flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
            <span>Format conforme garanti :</span>
          </div>
          <ul className="list-disc list-inside text-[11px] text-slate-500 space-y-0.5">
            <li>Numéros séparés par un point, sans espace (ex : <code className="bg-slate-200 px-1 rounded text-slate-800 font-bold">1.2.3.15</code>)</li>
            <li>Tri automatique par ordre croissant</li>
            <li>Nombre d'ouvriers entre parenthèses sur chaque ligne</li>
            <li>Absences calculées automatiquement sans saisie manuelle</li>
          </ul>
        </div>
      </div>

      {/* Récapitulatif journalier détaillé : Nom ouvrier | Tâche | Serre | Domaine | Date */}
      {pointesDetails.length > 0 && (
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
          <div className="px-3 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-black text-slate-800 uppercase tracking-wider">
              Récapitulatif détaillé (Tâches &amp; Serres)
            </span>
            <span className="text-[11px] font-bold text-slate-500">
              {formatDateJJMM(selectedDate)}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="bg-slate-100 text-slate-600 border-b border-slate-200 font-black">
                  <th className="py-2 px-2.5">Nom ouvrier</th>
                  <th className="py-2 px-2">Tâche</th>
                  <th className="py-2 px-2">Serre</th>
                  <th className="py-2 px-2">Domaine</th>
                  <th className="py-2 px-2.5">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...pointesDetails]
                  .sort((a, b) => a.pointage.numero_ouvrier - b.pointage.numero_ouvrier)
                  .flatMap((item) => {
                    const ouvrierLabel = `#${item.pointage.numero_ouvrier} ${
                      item.ouvrier?.nom || `Ouvrier #${item.pointage.numero_ouvrier}`
                    }`;
                    const dateCell = formatDateJJMM(item.pointage.date || selectedDate);
                    const defaultDomLabel = item.domaine?.nom || 'D2';
                    const affs = item.affectationDetails || [];

                    if (affs.length > 0) {
                      return affs.map(({ affectation, tache, domaine, serre }) => (
                        <tr key={affectation.id} className="hover:bg-slate-50/70">
                          <td className="py-2 px-2.5 font-bold text-slate-900">{ouvrierLabel}</td>
                          <td className="py-2 px-2 font-bold text-slate-800">
                            {tache ? formatTacheLabel(tache) : affectation.tache_id}
                          </td>
                          <td className="py-2 px-2 font-black text-emerald-800">
                            {serre?.nom || affectation.serre_nom || '—'}
                          </td>
                          <td className="py-2 px-2 font-bold text-blue-800">
                            {domaine?.nom || defaultDomLabel}
                          </td>
                          <td className="py-2 px-2.5 text-slate-500 font-mono">{dateCell}</td>
                        </tr>
                      ));
                    }

                    return [
                      <tr key={item.pointage.id} className="hover:bg-slate-50/70">
                        <td className="py-2 px-2.5 font-bold text-slate-900">{ouvrierLabel}</td>
                        <td className="py-2 px-2 font-semibold text-slate-700">
                          {item.tache ? formatTacheLabel(item.tache) : <span className="italic text-slate-400">Sans tâche</span>}
                        </td>
                        <td className="py-2 px-2 text-slate-500">
                          {item.pointage.serre_nom || '—'}
                        </td>
                        <td className="py-2 px-2 font-bold text-blue-800">{defaultDomLabel}</td>
                        <td className="py-2 px-2.5 text-slate-500 font-mono">{dateCell}</td>
                      </tr>,
                    ];
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Bouton secondaire d'envoi SMS */}
      <div className="text-center pt-1">
        <a
          href={`sms:?body=${encodeURIComponent(recapText)}`}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900 bg-white border border-slate-300 py-2 px-4 rounded-xl shadow-2xs hover:bg-slate-50 transition"
        >
          <Send className="w-3.5 h-3.5 text-slate-500" />
          <span>Envoyer par SMS classique</span>
        </a>
      </div>
    </div>
  );
};
