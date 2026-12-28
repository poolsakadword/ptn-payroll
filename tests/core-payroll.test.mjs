import test from 'node:test';
import assert from 'node:assert/strict';

import {
  timeStringToMinutes,
  normalizeDateToIso,
  getPeriodSortKey,
  getPreviousPeriodStr,
  getNextPeriodStr,
  calculatePeriodProRataRatio,
} from '../functions/_modules/date-utils.js';

import { splitLeaveAndSickDeductions } from '../functions/_modules/payroll.js';
import { categorizeLeaveType, buildTeamOtDaysMap, findSkippedTeamOtDates } from '../functions/_modules/attendance.js';
import {
  generateSessionToken,
  verifySessionToken,
  hashUserPassword,
  verifyUserPassword,
} from '../functions/_modules/security.js';

test('date-utils: timeStringToMinutes & normalizeDateToIso', () => {
  assert.equal(timeStringToMinutes('09:30'), 570);
  assert.equal(timeStringToMinutes('19:45'), 1185);
  assert.equal(timeStringToMinutes(''), null);

  assert.equal(normalizeDateToIso('17/12/2569'), '2026-12-17');
  assert.equal(normalizeDateToIso('2026-12-17'), '2026-12-17');
  assert.equal(normalizeDateToIso('2569-01-05'), '2026-01-05');
  assert.equal(normalizeDateToIso(''), '');
});

test('date-utils: period sorting and wrap-around navigation', () => {
  assert.equal(getPeriodSortKey('ธันวาคม 2569'), 202612);
  assert.equal(getPeriodSortKey('2026-12'), 202612);
  assert.ok(getPeriodSortKey('ธันวาคม 2569') > getPeriodSortKey('พฤศจิกายน 2569'));

  assert.equal(getPreviousPeriodStr('มกราคม 2569'), 'ธันวาคม 2568');
  assert.equal(getNextPeriodStr('ธันวาคม 2568'), 'มกราคม 2569');
});

test('date-utils: calculatePeriodProRataRatio handles full, mid-join, and mid-resign', () => {
  const full = calculatePeriodProRataRatio('2025-01-01', '', '2026-11-26', '2026-12-25');
  assert.equal(full.ratio, 1);
  assert.equal(full.isMidPeriod, false);

  const midJoin = calculatePeriodProRataRatio('2026-12-10', '', '2026-11-26', '2026-12-25');
  assert.equal(midJoin.isNewHireMidPeriod, true);
  assert.ok(midJoin.ratio > 0 && midJoin.ratio < 1, `Expected 0 < midJoin.ratio < 1, got ${midJoin.ratio}`);

  const midResign = calculatePeriodProRataRatio('2025-01-01', '2026-12-10', '2026-11-26', '2026-12-25');
  assert.equal(midResign.isExitMidPeriod, true);
  assert.ok(midResign.ratio > 0 && midResign.ratio < 1, `Expected 0 < midResign.ratio < 1, got ${midResign.ratio}`);
});

test('payroll: splitLeaveAndSickDeductions separates late, absent, and sick leave', () => {
  // Late only
  const lateOnly = splitLeaveAndSickDeductions({
    leaveDeduction: 200,
    inputRow: { late_deduct: 200, absent_days: 0, leave_days: 0, unpaid_sick_leave_days: 0, sick_leave_days: 0 },
  });
  assert.deepEqual(lateOnly, { lateDeduct: 200, absentLeaveDeduct: 0, sickLeaveDeduct: 0 });

  // Sick without certificate only
  const sickOnly = splitLeaveAndSickDeductions({
    leaveDeduction: 500,
    inputRow: { late_deduct: 0, absent_days: 0, leave_days: 0, unpaid_sick_leave_days: 1, sick_leave_days: 0 },
  });
  assert.deepEqual(sickOnly, { lateDeduct: 0, absentLeaveDeduct: 0, sickLeaveDeduct: 500 });

  // Absent (1.5x) + unpaid sick (1.0x)
  const mixed = splitLeaveAndSickDeductions({
    leaveDeduction: 1000,
    inputRow: { late_deduct: 0, absent_days: 1, leave_days: 0, unpaid_sick_leave_days: 1, sick_leave_days: 0 },
    absentFactor: 1.5,
    leaveFactor: 1.0,
  });
  assert.equal(mixed.lateDeduct, 0);
  assert.equal(mixed.sickLeaveDeduct, 400);
  assert.equal(mixed.absentLeaveDeduct, 600);

  // Certified sick within quota vs over quota
  const withinQuota = splitLeaveAndSickDeductions({
    leaveDeduction: 500,
    inputRow: { late_deduct: 0, absent_days: 1, leave_days: 0, unpaid_sick_leave_days: 0, sick_leave_days: 2 },
    sickLeaveQuota: 10,
    priorUsedSick: 5,
  });
  assert.equal(withinQuota.sickLeaveDeduct, 0);
  assert.equal(withinQuota.absentLeaveDeduct, 500);

  const overQuota = splitLeaveAndSickDeductions({
    leaveDeduction: 500,
    inputRow: { late_deduct: 0, absent_days: 0, leave_days: 0, unpaid_sick_leave_days: 0, sick_leave_days: 3 },
    sickLeaveQuota: 10,
    priorUsedSick: 9,
  });
  assert.equal(overQuota.sickLeaveDeduct, 500);
  assert.equal(overQuota.absentLeaveDeduct, 0);
});

test('attendance: categorizeLeaveType normalizes Thai and code leave types', () => {
  assert.equal(categorizeLeaveType('SICK_WITH_CERT', ''), 'SICK_WITH_CERT');
  assert.equal(categorizeLeaveType('SICK', 'https://example.com/cert.jpg'), 'SICK_WITH_CERT');
  assert.equal(categorizeLeaveType('ลาป่วยมีใบรับรองแพทย์', ''), 'SICK_WITH_CERT');

  assert.equal(categorizeLeaveType('SICK_NO_CERT', ''), 'SICK_NO_CERT');
  assert.equal(categorizeLeaveType('SICK', ''), 'SICK_NO_CERT');
  assert.equal(categorizeLeaveType('ลาป่วยไม่มีใบรับรอง', ''), 'SICK_NO_CERT');

  assert.equal(categorizeLeaveType('ANNUAL', ''), 'ANNUAL');
  assert.equal(categorizeLeaveType('ลาพักร้อน', ''), 'ANNUAL');
  assert.equal(categorizeLeaveType('BUSINESS', ''), 'BUSINESS');
  assert.equal(categorizeLeaveType('WITHOUT_PAY', ''), 'BUSINESS');
});

test('security: session tokens respect env.JWT_SESSION_SECRET and reject tampering', async () => {
  const envA = { JWT_SESSION_SECRET: 'test-secret-A-2026' };
  const envB = { JWT_SESSION_SECRET: 'test-secret-B-2026' };

  const token = await generateSessionToken('admin', 'Admin / HR', 'sha256:abc', envA);
  const verified = await verifySessionToken(token, envA);
  assert.ok(verified);
  assert.equal(verified.u, 'admin');
  assert.equal(verified.r, 'Admin / HR');

  // Wrong secret must fail
  assert.equal(await verifySessionToken(token, envB), null);
  // Tampered token must fail
  assert.equal(await verifySessionToken(token + 'x', envA), null);

  // Password hashing round-trip
  const hashed = await hashUserPassword('my-strong-pass');
  assert.ok(hashed.startsWith('sha256:'));
  assert.equal(await verifyUserPassword('my-strong-pass', hashed), true);
  assert.equal(await verifyUserPassword('wrong-pass', hashed), false);
});

test('attendance: Team OT skip disqualification applies only when branch majority does OT and respects exemptions', () => {
  const empMap = {
    E1: { emp_id: 'E1', branch_id: 'B01', is_ot_eligible: 'true', is_attendance_exempt: 'false' },
    E2: { emp_id: 'E2', branch_id: 'B01', is_ot_eligible: 'true', is_attendance_exempt: 'false' },
    E3: { emp_id: 'E3', branch_id: 'B01', is_ot_eligible: 'true', is_attendance_exempt: 'false' },
    E4: { emp_id: 'E4', branch_id: 'B01', is_ot_eligible: 'false', is_attendance_exempt: 'false' }, // Not OT eligible
    E5: { emp_id: 'E5', branch_id: 'B01', is_ot_eligible: 'true', is_attendance_exempt: 'true' },   // Attendance exempt
  };

  // Day 1 (2026-12-22): 2 of 3 non-exempt staff did OT >= 0.5h => Team OT day
  // Day 2 (2026-12-23): only 1 of 3 did OT => NOT Team OT day
  const logs = [
    { emp_id: 'E1', branch_id: 'B01', date: '2026-12-22', clock_out: '20:30', ot_hours: 1.5 },
    { emp_id: 'E2', branch_id: 'B01', date: '2026-12-22', clock_out: '20:00', ot_hours: 1.0 },
    { emp_id: 'E3', branch_id: 'B01', date: '2026-12-22', clock_out: '19:00', ot_hours: 0 },
    { emp_id: 'E4', branch_id: 'B01', date: '2026-12-22', clock_out: '19:00', ot_hours: 0 },
    { emp_id: 'E5', branch_id: 'B01', date: '2026-12-22', clock_out: '19:00', ot_hours: 0 },

    { emp_id: 'E1', branch_id: 'B01', date: '2026-12-23', clock_out: '20:00', ot_hours: 1.0 },
    { emp_id: 'E2', branch_id: 'B01', date: '2026-12-23', clock_out: '19:00', ot_hours: 0 },
    { emp_id: 'E3', branch_id: 'B01', date: '2026-12-23', clock_out: '19:00', ot_hours: 0 },
  ];

  const teamOtDays = buildTeamOtDaysMap(logs, empMap, new Set());
  assert.equal(teamOtDays.has('2026-12-22__B01'), true);
  assert.equal(teamOtDays.has('2026-12-23__B01'), false);

  // E3 skipped Team OT on 2026-12-22 -> disqualified
  assert.deepEqual(
    findSkippedTeamOtDates(empMap.E3, logs.filter(l => l.emp_id === 'E3'), teamOtDays, []),
    ['2026-12-22']
  );

  // E3 with approved leave on 2026-12-22 -> exempt
  assert.deepEqual(
    findSkippedTeamOtDates(empMap.E3, logs.filter(l => l.emp_id === 'E3'), teamOtDays, [{ start_date: '2026-12-22', end_date: '2026-12-22' }]),
    []
  );

  // E4 (not OT eligible) & E5 (attendance exempt) -> exempt
  assert.deepEqual(findSkippedTeamOtDates(empMap.E4, logs.filter(l => l.emp_id === 'E4'), teamOtDays, []), []);
  assert.deepEqual(findSkippedTeamOtDates(empMap.E5, logs.filter(l => l.emp_id === 'E5'), teamOtDays, []), []);

  // E1 did OT -> not disqualified
  assert.deepEqual(findSkippedTeamOtDates(empMap.E1, logs.filter(l => l.emp_id === 'E1'), teamOtDays, []), []);

  // EMP034 / EMP037 real-world case: team clocked out at 19:15:17 & 19:15:06 (ot=0.5)
  // while EMP034 clocked out at 19:14:55 (ot=0.0, just 22 seconds earlier!) -> MUST NOT be disqualified
  const boundaryLogs = [
    { emp_id: 'E1', branch_id: 'B01', date: '2026-12-03', clock_out: '19:15:17', ot_hours: 0.5 },
    { emp_id: 'E2', branch_id: 'B01', date: '2026-12-03', clock_out: '19:15:06', ot_hours: 0.5 },
    { emp_id: 'E3', branch_id: 'B01', date: '2026-12-03', clock_out: '19:14:55', ot_hours: 0.0 },
  ];
  const boundaryMap = buildTeamOtDaysMap(boundaryLogs, empMap, new Set());
  assert.deepEqual(findSkippedTeamOtDates(empMap.E3, [boundaryLogs[2]], boundaryMap, []), []);
});
