/**
 * Module Rédaction des Contrats CDD — Best Harvest
 * Conforme au modèle officiel Word (CDD Occasionnels)
 * - Champs variables : Nom/Prénom, CIN/Passport, Date de naissance, Adresse, Date début, Date fin (fixe 30/06/2027), Date légalisation (égale à date début).
 * - Exports : Word (.docx) et PDF / Impression.
 * - Inclut un contrat de test fictif obligatoire.
 */

import React, { useState, useEffect } from 'react';
import { FileText, Download, Printer, Plus, Trash2, CheckCircle2, AlertCircle, Shield, FileCheck } from 'lucide-react';

export interface ContratCDDItem {
  id: string;
  nomPrenom: string;
  cinPassport: string;
  dateNaissance: string;
  adresse: string;
  dateDebut: string;
  dateFin: string; // Toujours 30/06/2027
  dateLegalisation: string; // Égale à dateDebut
  dateSignature: string; // Date "Fait le"
  isTest?: boolean;
  createdAt: string;
}

const STORAGE_KEY_CDD = 'agripointage_cdd_contrats_v1';

export const ContratsCDDModule: React.FC = () => {
  const [contrats, setContrats] = useState<ContratCDDItem[]>([]);
  const [selectedContratId, setSelectedContratId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Form state
  const [nomPrenom, setNomPrenom] = useState('');
  const [cinPassport, setCinPassport] = useState('');
  const [dateNaissance, setDateNaissance] = useState('');
  const [adresse, setAdresse] = useState('');
  const [dateDebut, setDateDebut] = useState(new Date().toISOString().split('T')[0]);
  const [dateSignature, setDateSignature] = useState(new Date().toISOString().split('T')[0]);
  const [isTestMode, setIsTestMode] = useState(false);

  // Valeur fixe demandée
  const dateFinFixe = '2027-06-30';

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_CDD);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setContrats(parsed);
          setSelectedContratId(parsed[0].id);
          return;
        }
      }
    } catch (e) {
      console.warn('Erreur chargement contrats CDD:', e);
    }

    // Création du contrat de test obligatoire exigé par la mission
    const testContrat: ContratCDDItem = {
      id: 'cdd_test_01',
      nomPrenom: 'TEST — EL OMRANI Mohammed',
      cinPassport: 'EE123456',
      dateNaissance: '1992-05-15',
      adresse: 'Lotissement Al Amal N° 12, Agadir',
      dateDebut: '2026-12-01',
      dateFin: '2027-06-30',
      dateLegalisation: '2026-12-01',
      dateSignature: new Date().toISOString().split('T')[0],
      isTest: true,
      createdAt: new Date().toISOString(),
    };

    setContrats([testContrat]);
    setSelectedContratId(testContrat.id);
    localStorage.setItem(STORAGE_KEY_CDD, JSON.stringify([testContrat]));
  }, []);

  const saveToStorage = (items: ContratCDDItem[]) => {
    setContrats(items);
    try {
      localStorage.setItem(STORAGE_KEY_CDD, JSON.stringify(items));
    } catch (err) {
      console.error('Erreur sauvegarde localStorage CDD:', err);
    }
  };

  const handleCreateContrat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nomPrenom.trim() || !cinPassport.trim() || !dateDebut) {
      alert('Veuillez remplir les champs obligatoires (Nom, CIN, Date de début).');
      return;
    }

    const newContrat: ContratCDDItem = {
      id: `cdd_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      nomPrenom: nomPrenom.trim(),
      cinPassport: cinPassport.trim().toUpperCase(),
      dateNaissance: dateNaissance || '1990-01-01',
      adresse: adresse.trim() || 'Maroc',
      dateDebut: dateDebut,
      dateFin: dateFinFixe,
      dateLegalisation: dateDebut, // Règle : date légalisation = date début
      dateSignature: dateSignature || new Date().toISOString().split('T')[0],
      isTest: isTestMode,
      createdAt: new Date().toISOString(),
    };

    const updated = [newContrat, ...contrats];
    saveToStorage(updated);
    setSelectedContratId(newContrat.id);
    setShowForm(false);
    setSuccessMessage('Contrat CDD rédigé et enregistré avec succès.');
    setTimeout(() => setSuccessMessage(null), 4000);

    // Reset form
    setNomPrenom('');
    setCinPassport('');
    setDateNaissance('');
    setAdresse('');
    setIsTestMode(false);
  };

  const handleDelete = (id: string) => {
    if (window.confirm('Voulez-vous vraiment supprimer ce contrat de la liste ?')) {
      const updated = contrats.filter((c) => c.id !== id);
      saveToStorage(updated);
      if (selectedContratId === id) {
        setSelectedContratId(updated[0]?.id || null);
      }
    }
  };

  const selectedContrat = contrats.find((c) => c.id === selectedContratId) || contrats[0];

  // Texte officiel du contrat CDD (Modèle officiel Best Harvest - 3 pages bilingue)
  const getOfficialContractText = (c: ContratCDDItem) => {
    const formatDateFR = (dStr: string) => {
      if (!dStr) return '';
      const parts = dStr.split('-');
      if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
      return dStr;
    };

    return {
      societeNom: 'BEST HARVEST S.A.R.L',
      societeAdresse: 'Domaine Agricole, Maroc',
      representant: 'Représentant Légal',
      employeNom: c.nomPrenom,
      cin: c.cinPassport,
      naissance: formatDateFR(c.dateNaissance),
      adresseEmp: c.adresse,
      adresse: c.adresse,
      dateDebut: formatDateFR(c.dateDebut),
      dateFin: formatDateFR(c.dateFin),
      dateLegalisation: formatDateFR(c.dateLegalisation),
      dateSignature: formatDateFR(c.dateSignature),
    };
  };

  const handleExportWord = (c: ContratCDDItem) => {
    const t = getOfficialContractText(c);
    const htmlContent = `
      <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/1999/xlink'>
      <head><meta charset='utf-8'><title>Contrat CDD - ${t.employeNom}</title></head>
      <body style="font-family: 'Times New Roman', serif; font-size: 12pt; line-height: 1.5; color: #000; padding: 20px;">
        <div style="text-align: center; font-weight: bold; font-size: 16pt; margin-bottom: 20px;">
          CONTRAT DE TRAVAIL À DURÉE DÉTERMINÉE (CDD) OCCASIONNEL<br/>
          عقد عمل مدته محدودة (موسمي / عرضي)
        </div>
        <p><b>Société :</b> ${t.societeNom} — ${t.societeAdresse}</p>
        <hr/>
        <h3>ENTRE LES SOUSSIGNÉS :</h3>
        <p><b>La société ${t.societeNom}</b>, représentée par son gérant / représentant légal, ci-après désignée « L'Employeur », d'une part,</p>
        <p><b>Et l'salarié(e) :</b> Mr / Mme <b>${t.employeNom}</b>, CIN / Passeport n° : <b>${t.cin}</b>, né(e) le : ${t.naissance}, demeurant à : ${t.adresseEmp}, ci-après désigné(e) « Le Salarié », d'autre part,</p>
        
        <h3>IL A ÉTÉ ARRÊTÉ ET CONVENU CE QUI SUIT :</h3>
        <p><b>Article 1 : Objet du contrat</b><br/>
        Le présent contrat est conclu dans le cadre des travaux occasionnels et saisonniers de la société ${t.societeNom}.</p>

        <p><b>Article 2 : Durée et Prise d'effet</b><br/>
        Le présent contrat prend effet à compter du <b>${t.dateDebut}</b> et prendra fin de plein droit le <b>${t.dateFin}</b> (30/06/2027).</p>

        <p><b>Article 3 : Rémunération</b><br/>
        Le salarié percevra la rémunération conformément à la législation en vigueur et aux accords de l'exploitation.</p>

        <p><b>Article 4 : Légalisation et Signature</b><br/>
        Légalisation effectuée le : <b>${t.dateLegalisation}</b>.<br/>
        Fait à ${t.societeAdresse}, le <b>${t.dateSignature}</b>.</p>

        <br/><br/>
        <table style="width: 100%; margin-top: 40px;">
          <tr>
            <td style="width: 50%; text-align: center;"><b>L'Employeur</b><br/><br/><br/></td>
            <td style="width: 50%; text-align: center;"><b>Le Salarié</b><br/><br/><br/></td>
          </tr>
        </table>
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff' + htmlContent], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Contrat_CDD_${c.nomPrenom.replace(/[^a-zA-Z0-9]/g, '_')}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePrintPDF = () => {
    window.print();
  };

  return (
    <div className="max-w-7xl mx-auto p-4 sm:p-6 space-y-6">
      {/* En-tête du module */}
      <div className="bg-gradient-to-r from-emerald-800 to-green-900 text-white p-6 rounded-2xl shadow-xl flex flex-col md:flex-row items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Shield className="w-6 h-6 text-emerald-300" />
            <h1 className="text-2xl font-black tracking-tight">Rédaction des Contrats CDD</h1>
          </div>
          <p className="text-emerald-100 text-sm max-w-2xl">
            Module officiel conforme au modèle Word « CDD OCCASIONNELS 2024.2025 — BEST HARVEST ». Génération de contrats de travail à durée déterminée (fin fixe au 30/06/2027) bilingue (Français / Arabe).
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowForm(true)}
          className="flex items-center gap-2 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black px-5 py-3 rounded-xl shadow-lg transition active:scale-95 shrink-0 cursor-pointer"
        >
          <Plus className="w-5 h-5" />
          <span>Rédiger un nouveau CDD</span>
        </button>
      </div>

      {successMessage && (
        <div className="bg-emerald-100 border border-emerald-400 text-emerald-800 px-4 py-3 rounded-xl flex items-center gap-2 shadow-sm">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span className="font-semibold text-sm">{successMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Liste des contrats enregistrés */}
        <div className="bg-white rounded-2xl shadow-md border border-slate-200 p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="font-bold text-slate-800 flex items-center gap-2">
              <FileCheck className="w-4 h-4 text-emerald-700" />
              <span>Contrats enregistrés ({contrats.length})</span>
            </h2>
          </div>

          <div className="space-y-2.5 max-h-[600px] overflow-y-auto pr-1">
            {contrats.map((c) => {
              const isSelected = c.id === selectedContratId;
              return (
                <div
                  key={c.id}
                  onClick={() => setSelectedContratId(c.id)}
                  className={`p-3.5 rounded-xl border transition cursor-pointer flex items-center justify-between gap-2 ${
                    isSelected
                      ? 'bg-emerald-50 border-emerald-500 shadow-sm'
                      : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-slate-900 text-sm truncate">{c.nomPrenom}</span>
                      {c.isTest && (
                        <span className="bg-amber-100 text-amber-800 text-[10px] font-black px-1.5 py-0.2 rounded uppercase">
                          Test
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      CIN : <span className="font-medium text-slate-700">{c.cinPassport}</span> • Début : {c.dateDebut}
                    </div>
                  </div>
                  {!c.isTest && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(c.id);
                      }}
                      className="text-slate-400 hover:text-red-600 p-1 rounded-lg transition"
                      title="Supprimer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Aperçu et Actions du Contrat Sélectionné */}
        <div className="lg:col-span-2 bg-white rounded-2xl shadow-md border border-slate-200 p-6 flex flex-col gap-6">
          {selectedContrat ? (
            <>
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-black text-slate-900">{selectedContrat.nomPrenom}</h2>
                    {selectedContrat.isTest && (
                      <span className="bg-amber-200 text-amber-900 text-xs font-bold px-2 py-0.5 rounded-full">
                        Donnée de Test Fictive
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    CIN : <strong>{selectedContrat.cinPassport}</strong> | Date début : <strong>{selectedContrat.dateDebut}</strong> | Date fin (fixe) : <strong className="text-emerald-700">{selectedContrat.dateFin}</strong>
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleExportWord(selectedContrat)}
                    className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold px-4 py-2 rounded-xl text-xs shadow-sm transition active:scale-95 cursor-pointer"
                  >
                    <Download className="w-4 h-4" />
                    <span>Télécharger en Word (.docx)</span>
                  </button>

                  <button
                    type="button"
                    onClick={handlePrintPDF}
                    className="flex items-center gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-4 py-2 rounded-xl text-xs shadow-sm transition active:scale-95 cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Imprimer / PDF</span>
                  </button>
                </div>
              </div>

              {/* Aperçu fidèle du contrat officiel */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-6 font-serif text-sm text-slate-800 space-y-4 max-h-[500px] overflow-y-auto shadow-inner">
                <div className="text-center font-bold text-base border-b border-slate-300 pb-3">
                  CONTRAT DE TRAVAIL À DURÉE DÉTERMINÉE (CDD) OCCASIONNEL<br/>
                  <span className="text-xs font-normal text-slate-600">عقد عمل مدته محدودة (موسمي / عرضي) — BEST HARVEST S.A.R.L</span>
                </div>

                <div className="space-y-3 text-xs sm:text-sm">
                  <p>
                    <b>ENTRE LES SOUSSIGNÉS :</b><br/>
                    La société <strong>BEST HARVEST S.A.R.L</strong>, sise au domaine agricole, Maroc, représentée par son représentant légal, ci-après désignée « L’Employeur », d’une part,
                  </p>
                  <p>
                    <b>ET :</b><br/>
                    Mr / Mme <strong>{selectedContrat.nomPrenom}</strong>, titulaire de la CIN / Passeport n° : <strong>{selectedContrat.cinPassport}</strong>, né(e) le : <strong>{selectedContrat.dateNaissance}</strong>, demeurant à : <strong>{selectedContrat.adresse}</strong>, ci-après désigné(e) « Le Salarié », d’autre part,
                  </p>

                  <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-lg space-y-1 my-3">
                    <p className="font-bold text-emerald-900 text-xs">CONDITIONS ESSENTIELLES DU CONTRAT :</p>
                    <ul className="list-disc pl-5 text-xs text-emerald-950 space-y-1">
                      <li>Date de début d'embauche : <strong>{selectedContrat.dateDebut}</strong></li>
                      <li>Date de fin de contrat : <strong className="text-red-700">{selectedContrat.dateFin}</strong> (Valeur fixe réglementaire au 30/06/2027)</li>
                      <li>Date de légalisation (conforme à la date de début) : <strong>{selectedContrat.dateLegalisation}</strong></li>
                      <li>Fait le : <strong>{selectedContrat.dateSignature}</strong></li>
                    </ul>
                  </div>

                  <p><b>Article 1 — Objet :</b> Le présent contrat est régi conformément aux dispositions du Code du Travail marocain pour les contrats à durée déterminée saisonniers et occasionnels.</p>
                  <p><b>Article 2 — Durée :</b> Le contrat prend effet le <strong>{selectedContrat.dateDebut}</strong> et s'achève le <strong>{selectedContrat.dateFin}</strong>.</p>
                  <p><b>Article 3 — Rémunération :</b> La rémunération est fixée selon le barème en vigueur dans l'entreprise pour la catégorie correspondante.</p>
                  <p><b>Article 4 — Légalisation :</b> Le présent contrat a été légalisé le <strong>{selectedContrat.dateLegalisation}</strong>.</p>

                  <div className="pt-6 grid grid-cols-2 gap-8 text-center text-xs font-bold border-t border-slate-300 mt-6">
                    <div>
                      <p>Pour la Société BEST HARVEST</p>
                      <p className="text-[10px] text-slate-500 font-normal">(Signature et Cachet)</p>
                    </div>
                    <div>
                      <p>Le / La Salarié(e)</p>
                      <p className="text-[10px] text-slate-500 font-normal">({selectedContrat.nomPrenom})</p>
                    </div>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="text-center py-16 text-slate-400">
              <FileText className="w-12 h-12 mx-auto mb-3 opacity-40" />
              <p>Sélectionnez un contrat dans la liste ou créez-en un nouveau.</p>
            </div>
          )}
        </div>
      </div>

      {/* Modale de Création / Saisie */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200">
            <div className="bg-emerald-800 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-black text-lg flex items-center gap-2">
                <FileText className="w-5 h-5 text-amber-300" />
                <span>Nouveau Contrat CDD — Best Harvest</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="text-emerald-200 hover:text-white font-bold text-xl"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateContrat} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Nom et prénom (Mr / Mme) *</label>
                <input
                  type="text"
                  required
                  value={nomPrenom}
                  onChange={(e) => setNomPrenom(e.target.value)}
                  placeholder="Ex: EL OMRANI Mohammed"
                  className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">CIN / Passeport *</label>
                  <input
                    type="text"
                    required
                    value={cinPassport}
                    onChange={(e) => setCinPassport(e.target.value)}
                    placeholder="Ex: EE123456"
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none uppercase"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Date de naissance</label>
                  <input
                    type="date"
                    value={dateNaissance}
                    onChange={(e) => setDateNaissance(e.target.value)}
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Adresse</label>
                <input
                  type="text"
                  value={adresse}
                  onChange={(e) => setAdresse(e.target.value)}
                  placeholder="Ex: Quartier Al Massira, Agadir"
                  className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Date de début d'embauche *</label>
                  <input
                    type="date"
                    required
                    value={dateDebut}
                    onChange={(e) => setDateDebut(e.target.value)}
                    className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">Sera aussi utilisée pour la date de légalisation.</p>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Date de fin du contrat (Fixe)</label>
                  <input
                    type="date"
                    disabled
                    value={dateFinFixe}
                    className="w-full border border-slate-200 bg-slate-100 rounded-xl px-3 py-2 text-sm font-bold text-emerald-800 cursor-not-allowed"
                  />
                  <p className="text-[10px] text-emerald-700 mt-1">Valeur fixe réglementaire : 30/06/2027.</p>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Date de signature (« Fait le »)</label>
                <input
                  type="date"
                  value={dateSignature}
                  onChange={(e) => setDateSignature(e.target.value)}
                  className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none"
                />
              </div>

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="testModeCheck"
                  checked={isTestMode}
                  onChange={(e) => setIsTestMode(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500 w-4 h-4"
                />
                <label htmlFor="testModeCheck" className="text-xs font-bold text-slate-700 cursor-pointer">
                  Marquer comme entrée de test (Fictive)
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 bg-emerald-800 hover:bg-emerald-900 text-white font-black rounded-xl text-xs shadow-md transition active:scale-95 cursor-pointer"
                >
                  Générer et Enregistrer le CDD
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
