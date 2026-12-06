/**
 * Types pour l'application AgriPointage Mobile
 * Architecture multi-tenant prête pour base de données
 */

export interface Company {
  id: string;
  nom: string;
  code: string;
  ville?: string;
  createdAt: string;
}

export interface Ouvrier {
  id: string;
  company_id: string;
  numero: number; // Numérique, unique au sein de la société
  nom: string;
  actif: boolean;
  telephone?: string;
  notes?: string;
  createdAt: string;
  updated_at?: string;
}

export interface Tache {
  id: string;
  company_id: string;
  code?: string; // Code court unique par société (ex: R01, E01, ROU01)
  nom: string; // Ex: RECOLTE, EFFEUILLAGE, ENTRETIEN, PLANTATION
  actif?: boolean; // false si la tâche est désactivée lors d'un remplacement
  domaine_id?: string; // Domaine optionnel rattaché
  description?: string;
  couleur?: string;
  remuneration_mode?: string;
  unite_metrique?: string;
  tarif_unitaire?: number;
  tarif_heure?: number;
  // 'tous' signifie accessible à tous les ouvriers, ou tableau d'ids d'ouvriers autorisés
  ouvriers_autorises: 'tous' | string[];
  createdAt: string;
}

export interface Domaine {
  id: string; // ex: 'dom_d1', 'dom_d2'
  company_id?: string;
  nom: string; // ex: 'D1', 'D2', 'D3', 'D4', 'D5'
  ordre: number; // 1, 2, 3...
}

export interface Pointage {
  id: string;
  company_id: string;
  ouvrier_id: string;
  numero_ouvrier: number; // Dénormalisé pour garantir l'historique exact
  date: string; // Format ISO YYYY-MM-DD
  present: boolean; // true
  tache_id?: string | null; // Rétrocompatibilité
  domaine_id?: string; // ID du domaine ou code (ex: 'dom_d2')
  serre_id?: string | null; // ID de la serre affectée
  serre_nom?: string | null; // Nom de la serre affectée
  heure: string; // Format HH:MM:SS
  timestamp: number;
  prix?: number | null;
  tarif_excep?: number | null;
  remuneration?: number | null;
  created_by_id?: string | null;
  created_by_nom?: string | null;
  created_by_role?: string | null;
  source_role?: string | null;
}

/**
 * Affectation à une tâche : un ouvrier peut être affecté à plusieurs tâches le même jour
 */
export interface AffectationTache {
  id: string;
  company_id: string;
  ouvrier_id: string;
  numero_ouvrier: number;
  tache_id: string;
  domaine_id?: string;
  serre_id?: string | null;
  serre_nom?: string | null;
  serres_ids?: string[];
  serres_noms?: string[];
  date: string; // Format ISO YYYY-MM-DD
  timestamp: number;
  prix?: number | null;
  tarif_excep?: number | null;
  remuneration?: number | null;
  created_by_id?: string | null;
  created_by_nom?: string | null;
  created_by_role?: string | null;
  source_role?: string | null;
}

/**
 * Affectation permanente multi-domaines d'un ouvrier (Caporal Contractuel / Admin)
 * Permet à un même ouvrier d'avoir des affectations et prix distincts dans D002, D003, D005...
 * sans jamais créer de doublon d'OuvrierID ni altérer l'historique des pointages.
 */
export interface OuvrierDomaineAffectation {
  id: string;
  company_id: string;
  ouvrier_id: string;
  numero_ouvrier: number;
  nom_ouvrier?: string;
  domaine_id: string;
  serre_id?: string | null;
  serre_nom?: string | null;
  serre_ids?: string[];
  serre_noms?: string[];
  serres_ids?: string[];
  serres_noms?: string[];
  tache_id?: string | null;
  tache_code?: string | null;
  tache_nom?: string | null;
  prix_convenu?: number | null;
  prix?: number | null;
  source?: 'manual' | 'excel_import';
  actif: boolean;
  created_by_id?: string | null;
  created_by_nom?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TacheSerreConfig {
  id: string;
  company_id: string;
  date: string; // Format ISO YYYY-MM-DD
  tache_id: string;
  domaine_id: string;
  serre_ids: string[];
  serre_noms: string[];
  updated_at: number;
}

export interface PointageStats {
  totalActifs: number;
  pointes: number;
  restants: number;
  tauxPresence: number;
}

export type TypeSupplementaire = 'heures' | 'tache';
export type ModeCalculHeuresSupp = 'heure' | 'quart_heure';

export interface HeureSupplementaire {
  id: string;
  company_id: string;
  ouvrier_id: string;
  numero_ouvrier: number;
  date: string; // Format ISO YYYY-MM-DD
  tache_id?: string | null; // Tâche associée
  nom_tache?: string | null; // Nom de la tâche
  heure_debut?: string | null; // Format HH:MM (ex: 17:00)
  heure_fin?: string | null; // Format HH:MM (ex: 19:30)
  duree_heures: number; // Durée totale en heures (> 0)
  domaine_id?: string | null; // Domaine
  serre_id?: string | null; // Serre
  observation?: string | null; // Remarque
  created_by_id?: string | null; // ID utilisateur (admin ou caporal)
  created_by_nom?: string | null; // Nom utilisateur
  created_by_role?: 'admin' | 'caporal' | null;
  created_at?: string;
  updated_at?: string | null;
  updated_by_id?: string | null;
  updated_by_nom?: string | null;
  // Nouveau mode de calcul et tarification des heures supplémentaires
  mode_calcul?: ModeCalculHeuresSupp; // 'heure' ou 'quart_heure'
  tarif_unitaire?: number | null; // Prix unitaire en DH (ex: 30 DH/h ou 10 DH/quart)
  nb_unites?: number | null; // Nombre saisi (ex: 2 heures ou 4 quarts)
  remuneration?: number | null; // Rémunération = Prix unitaire × Nombre saisi (ex: 60 DH ou 40 DH)
  montant_total?: number | null; // Montant total en DH
  // Champs rétro-compatibilité
  type?: TypeSupplementaire;
  heures?: number | null;
  quantite?: number | null;
  unite?: string;
  heure_enregistrement?: string;
  timestamp?: number;
}

export interface TacheSupplementaire {
  id: string;
  company_id: string;
  ouvrier_id: string;
  numero_ouvrier: number;
  date: string; // Format ISO YYYY-MM-DD
  tache_id?: string | null;
  nom_tache: string;
  description?: string | null;
  quantite: number; // Quantité physique réalisée (> 0)
  unite: string; // Ex: 'caisse', 'kg', 'mètre', 'pièce', 'ruban', 'forfait', 'heure'
  domaine_id?: string | null;
  serre_id?: string | null;
  observation?: string | null;
  created_by_id?: string | null;
  created_by_nom?: string | null;
  created_by_role?: 'admin' | 'caporal' | null;
  created_at?: string;
  updated_at?: string | null;
  updated_by_id?: string | null;
  updated_by_nom?: string | null;
  heure_enregistrement?: string;
  timestamp?: number;
}

export interface RecapLigne {
  titre: string;
  numeros: number[];
  count: number;
}

// ------------------------- SUIVI GAZOIL -------------------------

export type GazoilMouvementType = 'entree' | 'sortie';

export interface GazoilMouvement {
  id: string;
  company_id: string;
  type: GazoilMouvementType; // 'entree' = achat/livraison, 'sortie' = consommation
  date: string; // Format ISO YYYY-MM-DD
  quantite: number; // en Litres
  engin_ou_tache?: string; // Tracteur, pompe, groupe, etc.
  remarque?: string;
  timestamp: number;
  updated_at?: string;
}

export interface GazoilCommande {
  active: boolean;
  date: string; // JJ/MM/AAAA
  quantite: number; // en Litres
  fournisseur_tel?: string;
  timestamp: number;
}

export interface GazoilConfig {
  stockInitial: number; // Litres
  initialSet: boolean; // Vrai si le stock initial a été configuré
  seuilAlerte: number; // Par défaut 20 L
  commandeActive: GazoilCommande | null;
  notifiedBelowThreshold?: boolean; // Pour n'envoyer qu'une notification par passage sous le seuil
  updated_at?: string;
}

// ------------------------- MULTI-COMPTES & RÔLES -------------------------

export type UserRole =
  | 'admin'
  | 'caporal'
  | 'caporal_contractuelles'
  | 'caporal_contractuel'
  | 'lecteur';

export interface UserAccount {
  id: string;
  username: string; // Identifiant de connexion (ex: 'admin', 'caporal_brahim')
  nom: string; // Nom affiché (ex: 'Lahcen (Administrateur)', 'Brahim')
  role: UserRole;
  company_id: string; // ID de l'entreprise rattachée
  permissions?: any; // Permissions JSONB
  module_attribue?: 'recolte' | 'contractuelles' | 'caporal_contractuel' | 'all'; // Module dédié pour le Caporal
  domaines_autorises?: string[]; // Domaines autorisés pour le Caporal
  serres_autorisees?: string[]; // Serres autorisées
  passwordHash?: string; // Hachage salé (local dev)
  salt?: string;
  actif: boolean;
  telephone?: string;
  createdAt: string;
  lastLogin?: string;
}

export type User = UserAccount;

// ------------------------- MODULE RÉCOLTE & SERRES -------------------------

export interface Serre {
  id: string; // ex: 'serre_1'
  company_id: string;
  code: string; // ex: 'S1', 'S2', 'S03'
  nom: string; // ex: 'Serre 1', 'Serre Tomates'
  actif: boolean;
  ordre: number;
  domaine_id?: string | null;
}

export type RecolteOperationType = 'RECOLTE' | 'CHARGEMENT' | 'DECHARGEMENT';

export interface RecolteEntry {
  id: string;
  company_id: string;
  date: string; // Format ISO YYYY-MM-DD
  type_operation?: RecolteOperationType; // 'RECOLTE' | 'CHARGEMENT' | 'DECHARGEMENT' (par défaut 'RECOLTE')
  domaine_id?: string | null;
  serre_id: string;
  serre_nom: string;
  ouvrier_id: string;
  numero_ouvrier: number;
  nom_ouvrier: string;
  caisses: number; // Nombre de caisses ou quantité (> 0)
  notes?: string;
  created_by_id: string; // ID de l'utilisateur (caporal ou admin)
  created_by_nom: string; // Nom du caporal / créateur
  created_at: string; // Horodatage ISO
  updated_at?: string; // Horodatage ISO dernière modification
  updated_by_id?: string;
  sync_status?: 'synced' | 'pending'; // État de synchronisation réseau
  import_source?: 'manual' | 'photo_ocr'; // Origine de la saisie
  import_batch_id?: string; // Identifiant unique du lot d'import confirmé
  photo_content_signature?: string; // Signature métier SHA-256 principale du carnet
  photo_raw_hash?: string; // Empreinte SHA-256 brute complémentaire des fichiers photos
}

export interface RecolteFilter {
  date?: string;
  startDate?: string;
  endDate?: string;
  serre_id?: string;
  ouvrier_id?: string;
  created_by_id?: string;
}

export interface RecolteStats {
  totalCaisses: number;
  totalOuvriersDistincts: number;
  totalSerres: number;
  totalOperations: number;
}

// ------------------------- MODULE STOCK PRO -------------------------

export type StockMouvementType = 'INITIAL' | 'ENTREE' | 'SORTIE' | 'CORRECTION';
export type StockEtat = 'DISPONIBLE' | 'STOCK_FAIBLE' | 'RUPTURE';

export interface StockProduit {
  id: string;
  company_id: string;
  nom: string;
  unite: string;
  seuil_minimum: number;
  actif: boolean;
  created_at: string;
  updated_at?: string;
}

export interface StockMouvement {
  id: string;
  idempotency_key: string;
  company_id: string;
  produit_id: string;
  produit_nom: string;
  unite: string;
  type: StockMouvementType;
  quantite: number;
  date: string;
  domaine_id?: string;
  serre_id?: string;
  tiers?: string; // Fournisseur (entrée) ou Bénéficiaire (sortie)
  reference_document?: string;
  motif?: string;
  observation?: string;
  created_by_id: string;
  created_by_nom: string;
  created_at: string;
}

export interface StockProduitSynthese {
  produit: StockProduit;
  stock_initial: number;
  total_entrees: number;
  total_sorties: number;
  stock_actuel: number;
  etat: StockEtat;
  derniere_activite?: string;
}

export interface StockKPIs {
  totalProduits: number;
  totalEntrees: number;
  totalSorties: number;
  produitsStockFaible: number;
  produitsRupture: number;
}

export interface StockFilter {
  searchQuery?: string;
  unite?: string;
  produit_id?: string;
  etat?: StockEtat | 'ALL';
  domaine_id?: string;
  startDate?: string;
  endDate?: string;
  type?: StockMouvementType | 'ALL';
}

// ------------------------- MODULE GESTION CONTRACTUELLES -------------------------

export type ModeRemuneration = 'JOUR' | 'TACHE' | 'UNITE' | 'HEURE';

export interface ContractuelContrat {
  id: string;
  company_id: string;
  code?: string;
  designation: string; // Ex: 'TAILLE & ÉGOURGEONNAGE', 'RÉCOLTE TOMATES', 'EFFEUILLAGE D1'
  prix_unitaire: number; // Prix de référence en DH
  unite: string; // Ex: 'JOUR', 'TACHE', 'CAISSE', 'KG', 'HEURE', 'M2'
  mode_remuneration: ModeRemuneration;
  domaine_id?: string;
  description?: string;
  actif: boolean;
  created_at: string;
  updated_at?: string;
}

export interface ContractuelOuvrier {
  id: string;
  company_id: string;
  nom: string;
  prenom: string;
  nom_complet: string;
  matricule: string;
  domaine_id: string; // Ex: 'dom_d2'
  serre_id?: string | null; // Serre principale (compatibilité rétroactive)
  serres_ids?: string[]; // Plusieurs serres fixes ou habituelles dans le domaine
  serres_noms?: string[];
  serres_texte?: string | null;
  roulement_fixe?: boolean; // Titulaire fixe de serre(s) en tâche Roulement sur la quinzaine
  quinzaine_ref?: string | null; // Ex: '2026-12-Q1'
  quinzaine_montant_forfait?: number | null; // Optionnel : forfait fixe quinzaine en DH
  tache_habituelle?: string | null; // Ex: 'ROULEMENT', 'ÉBOURGEONNAGE'
  mode_remuneration: ModeRemuneration;
  prix_convenu: number; // Prix en DH (taman dyal nhar ou forfait)
  unite?: string; // Ex: 'JOUR', 'TACHE', 'CAISSE', 'KG', 'HEURE', 'PIÈCE'
  actif: boolean;
  telephone?: string;
  notes?: string;
  created_at: string;
  updated_at?: string;
}

export type StatutValidationContractuel = 'BROUILLON' | 'SOUMIS' | 'VALIDE' | 'REFUSE';

export type ContractuelHistoriqueAction =
  | 'CREATION'
  | 'MODIFICATION'
  | 'SOUMISSION'
  | 'VALIDATION'
  | 'REFUS';

export interface ContractuelHistoriqueEntry {
  id: string;
  timestamp: string;
  action: ContractuelHistoriqueAction;
  auteur_id: string;
  auteur_nom: string;
  auteur_role: string;
  statut_avant?: StatutValidationContractuel | null;
  statut_apres: StatutValidationContractuel;
  present: boolean;
  domaine_id?: string;
  taches_ids?: string[];
  taches_noms?: string[];
  serres_ids?: string[];
  serres_noms?: string[];
  heure_debut?: string | null;
  heure_fin?: string | null;
  duree_heures?: number | null;
  tarif_initial?: number;
  montant_propose?: number;
  montant_valide?: number | null;
  tarif_modifie?: boolean;
  motif?: string | null;
}

export interface ContractuelActivite {
  id: string;
  pointage_id?: string;
  company_id: string;
  ouvrier_id: string;
  nom_complet: string;
  matricule: string;
  date: string; // Format ISO YYYY-MM-DD
  contrat_id?: string | null;
  contrat_nom?: string | null;
  tache_id: string;
  tache_nom?: string; // Nom de tâche réelle ou saisie
  domaine_id: string;
  serre_id?: string | null; // Première serre ou serre principale (compatibilité rétroactive)
  serre_nom?: string; // Nom ou texte descriptif des serres
  serres_ids?: string[]; // Choix multiple des serres (ex: ['serre_1', 'serre_2', 'serre_5'])
  serres_noms?: string[]; // Noms des serres sélectionnées
  serres_texte?: string | null; // Texte lisible (ex: 'Serre 1, Serre 2, Serre 5')
  heure_debut?: string | null; // Format HH:MM
  heure_fin?: string | null; // Format HH:MM
  duree_heures?: number | null; // Durée calculée en heures
  mode_remuneration: ModeRemuneration;
  quantite: number;
  unite: string;
  prix_unitaire: number; // Prix unitaire ou tarif initial de référence
  tarif_initial?: number;
  montant_propose?: number;
  montant_valide?: number | null;
  montant_total: number; // Montant officiel validé (ou proposé si workflow en cours sur vue caporal)
  statut_validation?: StatutValidationContractuel;
  est_remplacement_roulement?: boolean;
  remplacement_de_ouvrier_id?: string | null;
  remplacement_de_nom?: string | null;
  remplacement_serres_ids?: string[];
  remplacement_serres_noms?: string[];
  remplacement_charge_dh?: number;
  observation?: string | null;
  created_by_id?: string;
  created_by_nom?: string;
  created_at: string;
  updated_at?: string;
}

export interface ContractuelPointage {
  id: string;
  company_id: string;
  ouvrier_id: string;
  matricule: string;
  nom_complet: string;
  date: string; // Format ISO YYYY-MM-DD
  present: boolean;
  domaine_id: string;
  serre_id?: string | null;
  serres_ids?: string[];
  serres_noms?: string[];
  serres_texte?: string | null;
  taches_ids?: string[];
  taches_noms?: string[];
  taches_texte?: string | null;
  heure_debut?: string | null;
  heure_fin?: string | null;
  duree_heures?: number | null;
  tarif_initial?: number; // Tarif de base catalogue (ne jamais écraser le catalogue)
  montant_propose?: number; // Montant proposé par le caporal
  montant_valide?: number | null; // Montant définitif validé par l'administrateur
  tarif_modifie?: boolean; // true si montant_propose != tarif_initial
  motif_modification?: string | null;
  statut_validation?: StatutValidationContractuel;
  submitted_by_id?: string | null;
  submitted_by_nom?: string | null;
  submitted_at?: string | null;
  validated_by_id?: string | null;
  validated_by_nom?: string | null;
  validated_at?: string | null;
  motif_refus?: string | null;
  motif_rejet?: string | null;
  historique_validations?: ContractuelHistoriqueEntry[];
  activites?: ContractuelActivite[];
  montant_total_jour: number; // Montant officiel validé (0 si non validé ou absent)
  est_remplacement_roulement?: boolean;
  remplacement_de_ouvrier_id?: string | null;
  remplacement_de_nom?: string | null;
  remplacement_serres_ids?: string[];
  remplacement_serres_noms?: string[];
  remplacement_charge_dh?: number;
  created_by_id?: string;
  created_by_nom?: string;
  created_at: string;
  updated_at?: string;
}

export interface ContractuelFilter {
  date?: string;
  startDate?: string;
  endDate?: string;
  domaine_id?: string;
  serre_id?: string;
  ouvrier_id?: string;
  present?: boolean;
  statut_validation?: StatutValidationContractuel | 'ALL';
}

export interface ContractuelStats {
  totalOuvriers: number;
  totalPresents: number;
  totalAbsents: number;
  totalAyantTravaille: number;
  totalTachesRealisees: number;
  montantTotalJourDH: number;
}

export type QuinzaineCode = 'Q1' | 'Q2';

export type RoulementDeductionMode =
  | 'DEDUCTION_BASE_QUINZAINE'
  | 'DEDUCTION_SUR_GAINS'
  | 'JOURNALIER_SANS_DOUBLE_DEDUCTION';

export interface ContractuelRemplacementDetail {
  date: string;
  pointage_id: string;
  remplacant_id: string;
  remplacant_nom: string;
  remplacant_matricule: string;
  serres_ids: string[];
  serres_noms: string[];
  montant_paye: number;
  statut_validation: StatutValidationContractuel;
}

export interface ContractuelRoulementWorkerSummary {
  ouvrier: ContractuelOuvrier;
  domaineId: string;
  domaineCode: string;
  fixedSerres: Array<{ id: string; nom: string; code: string }>;
  tarifJour: number;
  forfaitQuinzaine: number | null;
  joursPresents: number;
  joursAbsents: number;
  joursAbsentsRemplaces: number;
  montantBrutTravaille: number;
  montantBrutBase: number;
  totalChargeRemplacementDeduit: number;
  montantNetTitulaire: number;
  totalPayeAuxRemplacants: number;
  remplacements: ContractuelRemplacementDetail[];
}

export interface ContractuelSerreTaskWorkerLine {
  workerId: string;
  nomComplet: string;
  matricule: string;
  roleType: 'TITULAIRE_ROULEMENT' | 'REMPLACANT_ROULEMENT' | 'STANDARD';
  remplaceDeNom?: string | null;
  joursCount: number;
  heuresCount: number;
  montantBrut: number;
  deductionRemplacement: number;
  montantNetSerre: number;
  dates: string[];
}

export interface ContractuelSerreTaskBreakdown {
  taskKey: string;
  taskLabel: string;
  isRoulement: boolean;
  totalBrut: number;
  totalDeductions: number;
  totalNet: number;
  workerLines: ContractuelSerreTaskWorkerLine[];
}

export interface ContractuelSerreDetailedSummary {
  serreId: string;
  serreNom: string;
  serreCode: string;
  domaineId: string;
  domaineCode: string;
  titulairesRoulement: Array<{ id: string; nom: string }>;
  tasks: ContractuelSerreTaskBreakdown[];
  nbOuvriersDistincts: number;
  nbInterventions: number;
  totalCoutSerre: number;
}


