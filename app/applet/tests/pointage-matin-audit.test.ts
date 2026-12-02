import { describe, it, expect, beforeEach } from 'vitest';
import * as storage from '../src/services/storage';
import { checkWorkerByNumber, pointWorker, addPointage, deletePointage, passerPointageEnAbsent, passerPointageEnPresent } from '../src/services/storage';

describe('Pointage Matin Audit & Verification', () => {
  const testCompanyId = 'cie_lahcen_pointeur';
  const testDate = '2026-12-01';

  beforeEach(() => {
    storage.clearAllDataPermanently();
    storage.initStorage();
  });

  it('should validate worker by number and prevent duplicate pointages', () => {
    const activeWorkers = storage.getActiveOuvriers(testCompanyId);
    expect(activeWorkers.length).toBeGreaterThan(0);
    const firstWorker = activeWorkers[0];

    // Check worker exists and is valid
    const check1 = storage.checkWorkerByNumber(testCompanyId, firstWorker.numero, testDate);
    expect(check1.valid).toBe(true);
    expect(check1.ouvrier?.id).toBe(firstWorker.id);

    // Point the worker
    const pointRes = storage.addPointage(testCompanyId, firstWorker.id, testDate, null, 'dom_d2');
    expect(pointRes.success).toBe(true);

    // Check worker again - should now report already pointed
    const check2 = storage.checkWorkerByNumber(testCompanyId, firstWorker.numero, testDate);
    expect(check2.valid).toBe(false);
    expect(check2.isAlreadyPointed).toBe(true);
    expect(check2.existingPointage).toBeDefined();

    // Adding pointage again should return duplicate error
    const pointRes2 = storage.addPointage(testCompanyId, firstWorker.id, testDate, null, 'dom_d2');
    expect(pointRes2.success).toBe(false);
    expect(pointRes2.isDuplicate).toBe(true);
  });

  it('should successfully handle passerEnAbsent and passerEnPresent transitions', () => {
    const activeWorkers = storage.getActiveOuvriers(testCompanyId);
    const worker = activeWorkers[1];

    // Point worker present first
    const p1 = storage.addPointage(testCompanyId, worker.id, testDate, 'tch_instable', 'dom_d2');
    expect(p1.success).toBe(true);
    expect(storage.getPointages(testCompanyId, testDate).filter(p => p.present !== false).length).toBe(1);

    // Pass to absent
    const absRes = storage.passerPointageEnAbsent(testCompanyId, worker.id, testDate);
    expect(absRes.success).toBe(true);
    const pointagesAfterAbs = storage.getPointages(testCompanyId, testDate);
    const pointedPresent = pointagesAfterAbs.filter(p => p.present !== false);
    expect(pointedPresent.length).toBe(0);

    // Pass back to present
    const presRes = storage.passerPointageEnPresent(testCompanyId, worker.id, testDate, 'dom_d3');
    expect(presRes.success).toBe(true);
    const pointagesAfterPres = storage.getPointages(testCompanyId, testDate);
    const presentAgain = pointagesAfterPres.filter(p => p.present !== false);
    expect(presentAgain.length).toBe(1);
    expect(presentAgain[0].domaine_id).toBe('dom_d3');
  });

  it('should delete pointage cleanly and remove associated affectations', () => {
    const worker = storage.getActiveOuvriers(testCompanyId)[2];
    const res = storage.addPointage(testCompanyId, worker.id, testDate, 'tch_recolte', 'dom_d2', 'serre_1', 'Serre 1');
    expect(res.success).toBe(true);
    expect(res.pointage).toBeDefined();

    const affs = storage.getAffectations(testCompanyId, testDate);
    expect(affs.length).toBe(1);

    storage.deletePointage(res.pointage!.id);
    expect(storage.getPointages(testCompanyId, testDate).length).toBe(0);
    expect(storage.getAffectations(testCompanyId, testDate).length).toBe(0);
  });
});
