import React, { useState } from 'react';
import {
  FileSpreadsheet,
  Upload,
  Download,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Users,
  X,
} from 'lucide-react';
import { Domaine, Ouvrier, Serre, Tache, UserAccount } from '../../types';
import {
  CommitContractuelImportResult,
  ParsedContractuelExcelSummary,
  ParsedContractuelImportRow,
  commitContractuelExcelImport,
  computeContractuelSummaryStats,
  generateContractuelTemplateXlsx,
  parseContractuelExcelBuffer,
  recomputeRowValidation,
} from '../../utils/excelContractuelImportParser';

interface CaporalContractuelExcelImportTabProps {
  companyId: string;
  selectedDate: string;
  allOuvriers: Ouvrier[];
  domaines: Domaine[];
  serres: Serre[];
  taches: Tache[];
  currentUser: UserAccount;
}

export const CaporalContractuelExcelImportTab: React.FC<CaporalContractuelExcelImportTabProps> = ({
  companyId,
  selectedDate,
  allOuvriers,
  domaines,
  serres,
  taches,
  currentUser,
}) => {
  const [summary, setSummary] = useState<ParsedContractuelExcelSummary | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [createDailyPointage, setCreateDailyPointage] = useState<boolean>(true);
  const [isConfirming, setIsConfirming] = useState<boolean>(false);
  const [commitResult, setCommitResult] = useState<CommitContractuelImportResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleDownloadTemplate = () => {
    const bytes = generateContractuelTemplateXlsx();
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'modele_import_caporal_contractuel.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setCommitResult(null);
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      // IMPORTANT : aucune écriture en base durant l'analyse/prévisualisation
      const parsed = parseContractuelExcelBuffer(buffer, {
        ouvriers: allOuvriers,
        domaines,
        serres,
        taches,
      });
      setSummary(parsed);
      if (parsed.globalError) {
        setErrorMsg(parsed.globalError);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de lire le fichier Excel.');
      setSummary(null);
    } finally {
      e.target.value = '';
    }
  };

  const handleToggleRowSelected = (rowIndex: number) => {
    if (!summary) return;
    const nextRows = summary.rows.map((r) =>
      r.rowIndex === rowIndex ? { ...r, selected: !r.selected } : r
    );
    setSummary(computeContractuelSummaryStats(summary.formatDetected, summary.sheetName, nextRows));
  };

  const handleResolveAmbiguous = (rowIndex: number, resolution: string) => {
    if (!summary) return;
    const nextRows = summary.rows.map((r) => {
      if (r.rowIndex !== rowIndex) return r;
      const updated: ParsedContractuelImportRow = {
        ...r,
        manualResolution: resolution || undefined,
      };
      return recomputeRowValidation(updated, allOuvriers);
    });
    setSummary(computeContractuelSummaryStats(summary.formatDetected, summary.sheetName, nextRows));
  };

  const handleConfirmImport = () => {
    if (!summary || isConfirming) return;
    setErrorMsg(null);
    setIsConfirming(true);

    try {
      const result = commitContractuelExcelImport({
        companyId,
        rows: summary.rows,
        targetDate: selectedDate,
        createDailyPointage,
        author: currentUser,
      });

      if (!result.success && result.errors.length > 0) {
        setErrorMsg(result.errors.join(' '));
        return;
      }

      setCommitResult(result);
      setSummary(null);
      setFileName('');
    } finally {
      setIsConfirming(false);
    }
  };

  const selectedRowsCount = summary ? summary.rows.filter((r) => r.selected).length : 0;
  const blockingSelectedCount = summary
    ? summary.rows.filter((r) => r.selected && !r.isValid).length
    : 0;

  return (
    <div className="space-y-3">
      {/* En-tête + téléchargement modèle */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-xs font-black text-slate-900 flex items-center gap-1.5">
              <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
              <span>Importation Excel (.xlsx)</span>
            </h3>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Modèle principal : <strong>Nom Prénom | DT | SerreID | Taches | Prix</strong> (compatible Export Paiement).
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-black px-2.5 py-1.5 rounded-xl text-[10px] flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            <span>Modèle .xlsx</span>
          </button>
        </div>

        <label className="w-full border-2 border-dashed border-emerald-300 hover:border-emerald-500 bg-emerald-50/50 rounded-2xl p-4 flex flex-col items-center justify-center gap-1.5 cursor-pointer transition">
          <Upload className="w-6 h-6 text-emerald-700" />
          <span className="text-xs font-black text-emerald-950">
            {fileName ? `Fichier chargé : ${fileName}` : 'Choisir un fichier Excel (.xlsx)'}
          </span>
          <span className="text-[10px] text-emerald-800 font-medium">
            Prévisualisation obligatoire avant tout enregistrement en base
          </span>
          <input
            type="file"
            accept=".xlsx,.xls"
            onChange={handleFileChange}
            className="hidden"
          />
        </label>
      </div>

      {errorMsg && (
        <div className="bg-red-50 border border-red-200 text-red-900 p-3 rounded-2xl text-xs font-bold flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {commitResult && (
        <div className="bg-emerald-50 border-2 border-emerald-300 text-emerald-950 p-3.5 rounded-2xl text-xs space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="font-black flex items-center gap-1.5 text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              <span>Importation confirmée et enregistrée !</span>
            </p>
            <button
              type="button"
              onClick={() => setCommitResult(null)}
              className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <ul className="text-[11px] font-bold space-y-0.5 text-emerald-900">
            <li>• Ouvriers existants réutilisés : {commitResult.reusedWorkersCount}</li>
            <li>• Nouveaux ouvriers créés (sans doublon) : {commitResult.createdWorkersCount}</li>
            <li>• Nouvelles tâches créées : {commitResult.createdTachesCount}</li>
            <li>• Affectations domaines sauvegardées : {commitResult.savedDomaineAffectationsCount}</li>
            <li>• Pointages créés : {commitResult.createdPointagesCount} | Affectations jour : {commitResult.createdAffectationsCount}</li>
          </ul>
        </div>
      )}

      {/* Prévisualisation & Résolution des ambiguïtés */}
      {summary && !summary.globalError && (
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-xs space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-black text-slate-900">
              Prévisualisation ({summary.rows.length} ligne{summary.rows.length > 1 ? 's' : ''})
            </h4>
            <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded-lg">
              {summary.formatDetected === 'EXPORT_PAIEMENT_21_COLS'
                ? 'Format Export 21 col.'
                : 'Format Standard 5 col.'}
            </span>
          </div>

          {/* Statistiques de contrôle */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px] font-bold">
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2">
              <p className="text-emerald-700">Existants matchés</p>
              <p className="text-sm font-black text-emerald-950">
                {summary.stats.existingMatchedCount}
              </p>
            </div>
            <div className="bg-sky-50 border border-sky-200 rounded-xl p-2">
              <p className="text-sky-700">Nouveaux (uniques)</p>
              <p className="text-sm font-black text-sky-950">
                {summary.stats.uniqueNewWorkersCount}
              </p>
            </div>
            <div
              className={`border rounded-xl p-2 ${
                summary.stats.ambiguousCount > 0
                  ? 'bg-amber-50 border-amber-300'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <p className="text-amber-800">Ambigus à valider</p>
              <p className="text-sm font-black text-amber-950">{summary.stats.ambiguousCount}</p>
            </div>
            <div
              className={`border rounded-xl p-2 ${
                summary.stats.invalidRows > 0
                  ? 'bg-red-50 border-red-200'
                  : 'bg-slate-50 border-slate-200'
              }`}
            >
              <p className="text-red-700">Lignes bloquées</p>
              <p className="text-sm font-black text-red-950">{summary.stats.invalidRows}</p>
            </div>
          </div>

          {/* Liste des lignes analysées */}
          <div className="max-h-96 overflow-y-auto space-y-2">
            {summary.rows.map((row) => (
              <div
                key={row.rowIndex}
                className={`border rounded-xl p-2.5 text-xs space-y-1.5 ${
                  row.errors.length > 0
                    ? 'bg-red-50/70 border-red-200'
                    : row.matchStatus === 'AMBIGUOUS_DUPLICATE' && !row.manualResolution
                      ? 'bg-amber-50 border-amber-300'
                      : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <label className="flex items-start gap-2 min-w-0 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={() => handleToggleRowSelected(row.rowIndex)}
                      className="mt-0.5 accent-emerald-700"
                    />
                    <div className="min-w-0">
                      <p className="font-black text-slate-900 truncate">
                        L{row.rowIndex} • {row.rawNomPrenom || '(Sans nom)'}
                      </p>
                      <p className="text-[10px] text-slate-600">
                        DT: <strong>{row.dtCode || row.rawDT}</strong>
                        {row.serreIdText ? ` • Serre: ${row.serreIdText}` : ''}
                        {' • '}Tâche: <strong>{row.parsedTacheCode ? `${row.parsedTacheCode} - ` : ''}{row.parsedTacheNom}</strong>
                        {row.prix !== null ? ` • Prix: ${row.prix} DH` : ''}
                      </p>
                    </div>
                  </label>

                  {/* Badge matching ouvrier */}
                  {row.matchedOuvrier ? (
                    <span className="text-[9px] font-black bg-emerald-100 text-emerald-900 px-2 py-0.5 rounded-lg shrink-0">
                      Existant #{row.matchedOuvrier.numero}
                    </span>
                  ) : row.matchStatus === 'AMBIGUOUS_DUPLICATE' && !row.manualResolution ? (
                    <span className="text-[9px] font-black bg-amber-200 text-amber-950 px-2 py-0.5 rounded-lg shrink-0 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" />
                      <span>Doublon ambigu</span>
                    </span>
                  ) : (
                    <span className="text-[9px] font-black bg-sky-100 text-sky-900 px-2 py-0.5 rounded-lg shrink-0 flex items-center gap-1">
                      <Users className="w-3 h-3" />
                      <span>Nouvel ouvrier</span>
                    </span>
                  )}
                </div>

                {/* Résolution manuelle obligatoire en cas d'ambiguïté */}
                {row.matchStatus === 'AMBIGUOUS_DUPLICATE' && (
                  <div className="bg-white border border-amber-300 rounded-lg p-2 space-y-1">
                    <p className="text-[10px] font-black text-amber-900">
                      Sélection manuelle obligatoire (aucune fusion automatique) :
                    </p>
                    <select
                      value={row.manualResolution || ''}
                      onChange={(e) => handleResolveAmbiguous(row.rowIndex, e.target.value)}
                      className="w-full bg-amber-50 border border-amber-300 rounded-lg p-1.5 text-[11px] font-bold text-slate-900"
                    >
                      <option value="">-- Choisir l'ouvrier existant ou créer --</option>
                      {row.candidateOuvriers.map((cand) => (
                        <option key={cand.id} value={cand.id}>
                          Associer à #{cand.numero} — {cand.nom} (ID existant)
                        </option>
                      ))}
                      <option value="create_new">
                        + Créer comme nouvel ouvrier ({row.rawNomPrenom})
                      </option>
                    </select>
                  </div>
                )}

                {row.errors.length > 0 && (
                  <p className="text-[10px] font-bold text-red-700">
                    ❌ {row.errors.join(' | ')}
                  </p>
                )}
                {row.warnings.length > 0 && row.errors.length === 0 && (
                  <p className="text-[10px] font-medium text-amber-800">
                    ⚠️ {row.warnings.join(' | ')}
                  </p>
                )}
              </div>
            ))}
          </div>

          <label className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-2.5 text-xs font-bold text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={createDailyPointage}
              onChange={(e) => setCreateDailyPointage(e.target.checked)}
              className="accent-emerald-700"
            />
            <span>Enregistrer également le pointage du {selectedDate} pour les lignes importées</span>
          </label>

          <button
            type="button"
            onClick={handleConfirmImport}
            disabled={isConfirming || selectedRowsCount === 0 || blockingSelectedCount > 0}
            className="w-full bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 text-white font-black py-3 rounded-xl text-xs shadow-md transition active:scale-98 cursor-pointer"
          >
            {isConfirming
              ? 'Enregistrement en cours...'
              : blockingSelectedCount > 0
                ? `Résolvez ${blockingSelectedCount} ligne(s) bloquée(s) / ambiguë(s) avant confirmation`
                : `CONFIRMER ET ENREGISTRER (${selectedRowsCount} ligne${selectedRowsCount > 1 ? 's' : ''})`}
          </button>
        </div>
      )}
    </div>
  );
};
