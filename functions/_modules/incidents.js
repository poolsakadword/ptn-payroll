/**
 * Incident & Damage Deductions Management Module
 * บริษัท พีทีเอ็น ฟาร์มาเซ็นเตอร์ จำกัด
 */
import { logSystemActivity, executeBatch } from './db.js';
import { isUserSuperAdmin, userHasPermission } from './security.js';
import { getDefaultPeriod, getNextPeriodStr, normalizeDateToIso } from './date-utils.js';
import { calculateAndSavePayroll } from './payroll.js';
import { sendPushToEmployee } from './notifications.js';

async function hasAnyIncidentPermission(db, callerUser, permKeys) {
  if (!callerUser) return false;
  if (String(callerUser).trim().toLowerCase() === 'admin') return true;
  if (await isUserSuperAdmin(db, callerUser)) return true;
  for (const key of permKeys) {
    if (await userHasPermission(db, callerUser, key)) return true;
  }
  return false;
}

export const incidentHandlers = {
  getIncidents: async (db, params) => {
    const callerUser = params.currentUsername || params.username || '';
    const allowed = await hasAnyIncidentPermission(db, callerUser, ['view_incidents', 'edit_incidents', 'approve_incidents']);
    if (!allowed) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอในการดูศูนย์จัดการค่าเสียหาย' };
    }
    const statusFilter = params.status || 'ALL';
    const branchFilter = params.branchId || 'ALL';

    let sql = `
      SELECT i.id, i.incident_code, i.incident_date, i.branch_id, i.category, i.title, i.description,
             CASE WHEN i.evidence_photo_url IS NOT NULL AND i.evidence_photo_url != '' THEN 1 ELSE 0 END AS has_evidence_photo,
             i.total_incident_amount, i.company_absorbed_amount, i.net_employee_amount, i.split_count,
             i.status, i.reporter_username, i.approver_username, i.approved_at, i.created_at,
             b.branch_name
      FROM incident_deductions i
      LEFT JOIN branches b ON i.branch_id = b.branch_id
      WHERE 1=1
    `;
    const binds = [];
    if (statusFilter && statusFilter !== 'ALL') {
      sql += ' AND i.status = ?';
      binds.push(statusFilter);
    }
    if (branchFilter && branchFilter !== 'ALL') {
      sql += ' AND i.branch_id = ?';
      binds.push(branchFilter);
    }
    sql += ' ORDER BY i.id DESC';

    const incidentsRes = await db.prepare(sql).bind(...binds).all().catch(() => ({ results: [] }));
    const incidents = incidentsRes.results || [];

    // Fetch schedules only for returned incidents
    let schedulesRows = [];
    if (incidents.length > 0 && incidents.length <= 100) {
      const incIds = incidents.map(i => i.id);
      const placeholders = incIds.map(() => '?').join(',');
      const schedulesRes = await db.prepare(`
        SELECT s.*, e.full_name, e.nickname, e.department, e.status as emp_status
        FROM incident_deduction_schedules s
        LEFT JOIN employees e ON s.emp_id = e.emp_id
        WHERE s.incident_id IN (${placeholders})
        ORDER BY s.incident_id DESC, s.installment_no ASC
      `).bind(...incIds).all().catch(() => ({ results: [] }));
      schedulesRows = schedulesRes.results || [];
    } else if (incidents.length > 100) {
      const schedulesRes = await db.prepare(`
        SELECT s.*, e.full_name, e.nickname, e.department, e.status as emp_status
        FROM incident_deduction_schedules s
        LEFT JOIN employees e ON s.emp_id = e.emp_id
        ORDER BY s.incident_id DESC, s.installment_no ASC
      `).all().catch(() => ({ results: [] }));
      schedulesRows = schedulesRes.results || [];
    }

    const closedSettingsRes = await db.prepare(`
      SELECT key, value FROM settings WHERE key LIKE 'Period_Status_%'
    `).all().catch(() => ({ results: [] }));
    const closedSettingsRows = closedSettingsRes.results || [];
    const closedPeriodSet = new Set();
    for (const row of (closedSettingsRows || [])) {
      if (String(row.value || '').startsWith('CLOSED')) {
        closedPeriodSet.add(String(row.key).slice('Period_Status_'.length));
      }
    }

    const schedMap = {};
    for (const s of schedulesRows) {
      if (!schedMap[s.incident_id]) schedMap[s.incident_id] = [];
      schedMap[s.incident_id].push(s);
    }

    const items = incidents.map(inc => {
      const rawScheds = schedMap[inc.id] || [];
      const incScheds = rawScheds.map(s => {
        const isDeducted = inc.status === 'APPROVED' && (
          s.status === 'DEDUCTED' ||
          (s.status === 'SCHEDULED' && closedPeriodSet.has(s.target_period))
        );
        return {
          ...s,
          is_deducted: isDeducted
        };
      });

      const empSet = new Set(incScheds.map(s => s.emp_id));
      const empNames = Array.from(empSet).map(empId => {
        const item = incScheds.find(s => s.emp_id === empId);
        return item ? `[${empId}] ${item.full_name}${item.nickname ? ' (' + item.nickname + ')' : ''}` : empId;
      });

      const totalScheduleCount = incScheds.length;
      const deductedScheduleCount = incScheds.filter(s => s.is_deducted).length;

      const installmentMap = new Map();
      for (const s of incScheds) {
        const instKey = String(s.installment_no || s.target_period || '');
        if (!installmentMap.has(instKey)) installmentMap.set(instKey, []);
        installmentMap.get(instKey).push(s);
      }
      const totalInstallmentCount = installmentMap.size || (incScheds[0]?.total_installments || 0);
      let deductedInstallmentCount = 0;
      for (const group of installmentMap.values()) {
        if (group.length > 0 && group.every(s => s.is_deducted)) {
          deductedInstallmentCount++;
        }
      }

      const deductedAmount = Math.round(
        incScheds.reduce((sum, s) => sum + (s.is_deducted ? (Number(s.amount ?? s.deduction_amount) || 0) : 0), 0) * 100
      ) / 100;
      const totalScheduledAmount = Math.round(
        incScheds.reduce((sum, s) => sum + (Number(s.amount ?? s.deduction_amount) || 0), 0) * 100
      ) / 100;
      const remainingAmount = Math.max(0, Math.round((totalScheduledAmount - deductedAmount) * 100) / 100);

      let deductionProgressStatus = 'NOT_STARTED';
      if (inc.status === 'PENDING') {
        deductionProgressStatus = 'PENDING';
      } else if (inc.status === 'REJECTED') {
        deductionProgressStatus = 'REJECTED';
      } else if (totalScheduleCount > 0 && deductedScheduleCount === totalScheduleCount) {
        deductionProgressStatus = 'COMPLETED';
      } else if (deductedScheduleCount > 0) {
        deductionProgressStatus = 'IN_PROGRESS';
      }

      return {
        ...inc,
        schedules: incScheds,
        involvedEmpCount: empSet.size || inc.split_count || 1,
        involvedEmployeesList: empNames,
        involvedEmployeesText: empNames.join(', '),
        totalScheduleCount,
        deductedScheduleCount,
        totalInstallmentCount,
        deductedInstallmentCount,
        deductedAmount,
        remainingAmount,
        deductionProgressStatus
      };
    });

    return {
      success: true,
      incidents: items
    };
  },

  saveIncident: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const canSave = await hasAnyIncidentPermission(db, callerUser, ['edit_incidents', 'approve_incidents']);
    if (!canSave) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอในการบันทึกเหตุการณ์ความเสียหาย' };
    }
    const canApprove = await hasAnyIncidentPermission(db, callerUser, ['approve_incidents']);

    const incId = params.id ? Number(params.id) : null;
    const incidentDate = normalizeDateToIso(params.incidentDate) || new Date().toISOString().substring(0, 10);
    const branchId = params.branchId || 'B01';
    const category = params.category || 'OTHER';
    const title = String(params.title || '').trim();
    const description = String(params.description || '').trim();
    const evidencePhotoUrl = String(params.evidencePhotoUrl || '').trim();
    const clearPhoto = params.clearPhoto === true;
    const totalAmount = Math.max(0, Number(params.totalIncidentAmount !== undefined ? params.totalIncidentAmount : (params.amount || 0)));
    const companyAbsorbed = Math.max(0, Number(params.companyAbsorbedAmount || 0));
    const netEmployeeAmount = Math.max(0, totalAmount - companyAbsorbed);

    if (!title) {
      return { success: false, message: 'กรุณาระบุหัวข้อหรือสาเหตุของเหตุการณ์' };
    }

    if (incId) {
      const existingInc = await db.prepare('SELECT * FROM incident_deductions WHERE id = ?').bind(incId).first();
      if (!existingInc) {
        return { success: false, message: 'ไม่พบรายการความเสียหายที่ต้องการแก้ไข' };
      }

      if (existingInc.status === 'APPROVED') {
        if (!canApprove) {
          return { success: false, message: 'สิทธิ์ไม่เพียงพอ: เฉพาะผู้มีสิทธิ์อนุมัติเท่านั้นที่แก้ไขรายการที่อนุมัติแล้วได้' };
        }
        const nextPhotoExpr = clearPhoto ? "''" : 'COALESCE(?, evidence_photo_url)';
        const bindArgs = clearPhoto
          ? [incidentDate, branchId, category, title, description, incId]
          : [incidentDate, branchId, category, title, description, evidencePhotoUrl || null, incId];

        await db.prepare(`
          UPDATE incident_deductions
          SET incident_date = ?, branch_id = ?, category = ?, title = ?, description = ?,
              evidence_photo_url = ${nextPhotoExpr}
          WHERE id = ?
        `).bind(...bindArgs).run();

        const oldWasAdv = String(existingInc.category || '').toUpperCase() === 'SALARY_ADVANCE';
        const newIsAdv = String(category || '').toUpperCase() === 'SALARY_ADVANCE';
        if (oldWasAdv !== newIsAdv) {
          const schedPeriodsRes = await db.prepare(`
            SELECT DISTINCT target_period FROM incident_deduction_schedules
            WHERE incident_id = ? AND status = 'SCHEDULED'
          `).bind(incId).all().catch(() => ({ results: [] }));
          const closedRows = (await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'Period_Status_%'").all().catch(() => ({ results: [] }))).results || [];
          const closedSet = new Set(
            closedRows.filter(r => String(r.value || '').startsWith('CLOSED')).map(r => String(r.key).slice('Period_Status_'.length))
          );
          for (const row of (schedPeriodsRes.results || [])) {
            if (row.target_period && !closedSet.has(row.target_period)) {
              await calculateAndSavePayroll(db, row.target_period).catch(() => {});
            }
          }
        }

        await logSystemActivity(db, callerUser, 'INCIDENT_UPDATE_APPROVED', `แก้ไขข้อมูล/รูปภาพรายการที่อนุมัติแล้ว [${existingInc.incident_code || incId}]: ${title}`);
        return {
          success: true,
          incidentId: incId,
          message: 'อัปเดตข้อมูลและรูปภาพหลักฐานเรียบร้อยแล้ว (คงสถานะอนุมัติและตารางงวดเดิม)'
        };
      }
    }

    let involvedEmpIds = Array.isArray(params.involvedEmpIds) ? params.involvedEmpIds.filter(Boolean) : [];
    if (involvedEmpIds.length === 0 && params.empId) {
      involvedEmpIds = [String(params.empId).trim()];
    }
    if (involvedEmpIds.length === 0) {
      return { success: false, message: 'กรุณาระบุพนักงานผู้รับผิดชอบอย่างน้อย 1 ท่าน' };
    }
    if (totalAmount <= 0) {
      return { success: false, message: 'กรุณาระบุจำนวนเงินความเสียหาย' };
    }

    const splitCount = involvedEmpIds.length;
    const splitAmount = Math.round((netEmployeeAmount / splitCount) * 100) / 100;
    const installments = Math.min(60, Math.max(1, parseInt(params.installments || 1, 10) || 1));
    let startPeriod = params.startPeriod || getDefaultPeriod();

    const isAutoApprove = canApprove && (params.autoApprove === true || params.status === 'APPROVED');
    const status = isAutoApprove ? 'APPROVED' : (params.status || 'PENDING');

    let savedIncidentId = incId;
    if (incId) {
      const nextPhotoExpr = clearPhoto ? "''" : 'COALESCE(?, evidence_photo_url)';
      const updateBinds = clearPhoto
        ? [incidentDate, branchId, category, title, description, totalAmount, companyAbsorbed, netEmployeeAmount, splitCount, status, incId]
        : [incidentDate, branchId, category, title, description, evidencePhotoUrl || null, totalAmount, companyAbsorbed, netEmployeeAmount, splitCount, status, incId];

      await db.prepare(`
        UPDATE incident_deductions
        SET incident_date = ?, branch_id = ?, category = ?, title = ?, description = ?,
            evidence_photo_url = ${nextPhotoExpr}, total_incident_amount = ?,
            company_absorbed_amount = ?, net_employee_amount = ?, split_count = ?,
            status = ?
        WHERE id = ?
      `).bind(...updateBinds).run();
    } else {
      const ym = incidentDate.replace(/-/g, '').substring(0, 6);
      const codePrefix = category === 'SALARY_ADVANCE' ? 'ADV' : (category === 'STAFF_LOAN' ? 'LOAN' : 'INC');
      const countRow = await db.prepare('SELECT COUNT(*) as c FROM incident_deductions WHERE incident_code LIKE ?').bind(`${codePrefix}-${ym}-%`).first().catch(() => ({ c: 0 }));
      const nextNum = (countRow?.c || 0) + 1;
      const code = `${codePrefix}-${ym}-${String(nextNum).padStart(3, '0')}`;

      const insertRes = await db.prepare(`
        INSERT INTO incident_deductions
        (incident_code, incident_date, branch_id, category, title, description, evidence_photo_url, total_incident_amount, company_absorbed_amount, net_employee_amount, split_count, status, reporter_username, approver_username, approved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        code, incidentDate, branchId, category, title, description, evidencePhotoUrl || '',
        totalAmount, companyAbsorbed, netEmployeeAmount, splitCount, status, callerUser,
        isAutoApprove ? callerUser : null, isAutoApprove ? new Date().toISOString() : null
      ).run();
      savedIncidentId = insertRes.meta?.last_row_id || insertRes.lastRowId;
    }

    if (savedIncidentId) {
      await db.prepare('DELETE FROM incident_deduction_schedules WHERE incident_id = ?').bind(savedIncidentId).run();

      const schedStatus = isAutoApprove ? 'SCHEDULED' : 'PENDING';
      let curPeriod = startPeriod;
      const periodList = [curPeriod];
      for (let i = 1; i < installments; i++) {
        curPeriod = getNextPeriodStr(curPeriod);
        periodList.push(curPeriod);
      }

      const schedStmts = [];
      for (const empId of involvedEmpIds) {
        let remaining = splitAmount;
        for (let instNo = 1; instNo <= installments; instNo++) {
          const targetP = periodList[instNo - 1];
          let instAmt = 0;
          if (instNo === installments) {
            instAmt = Math.round(remaining * 100) / 100;
          } else {
            instAmt = Math.floor((splitAmount / installments) * 100) / 100;
            remaining -= instAmt;
          }

          schedStmts.push(
            db.prepare(`
              INSERT INTO incident_deduction_schedules
              (incident_id, emp_id, target_period, installment_no, total_installments, amount, status)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `).bind(savedIncidentId, empId, targetP, instNo, installments, instAmt, schedStatus)
          );
        }
      }
      if (schedStmts.length > 0) {
        await executeBatch(db, schedStmts, 50);
      }
    }

    if (isAutoApprove) {
      await calculateAndSavePayroll(db, startPeriod).catch(() => {});
      for (const empId of involvedEmpIds) {
        sendPushToEmployee(db, empId, {
          title: 'แจ้งเตือนรายการหักเงินค่าเสียหาย',
          body: `รายการ: ${title} ยอดชดใช้ ${splitAmount.toLocaleString()} บาท (${installments} งวด)`,
          url: '/#payslip'
        }).catch(() => {});
      }
    }

    await logSystemActivity(db, callerUser, 'INCIDENT_SAVE', `บันทึกรายการความเสียหาย: ${title} (${totalAmount} บาท)`);

    return {
      success: true,
      incidentId: savedIncidentId,
      message: isAutoApprove ? 'บันทึกและอนุมัติรายการหักเงินเรียบร้อยแล้ว' : 'บันทึกเหตุการณ์ความเสียหายเรียบร้อยแล้ว (รอ HR อนุมัติ)'
    };
  },

  approveIncident: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const canApprove = await hasAnyIncidentPermission(db, callerUser, ['approve_incidents']);
    if (!canApprove) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอ: บัญชีของคุณไม่ได้รับสิทธิ์อนุมัติการหักเงิน' };
    }

    const incId = Number(params.id);
    if (!incId) return { success: false, message: 'ไม่พบรหัสรายการ' };

    const inc = await db.prepare('SELECT * FROM incident_deductions WHERE id = ?').bind(incId).first();
    if (!inc) return { success: false, message: 'ไม่พบรายการความเสียหายนี้ในระบบ' };

    const totalAmount = Number(params.totalIncidentAmount !== undefined ? params.totalIncidentAmount : inc.total_incident_amount);
    const companyAbsorbed = Math.max(0, Number(params.companyAbsorbedAmount !== undefined ? params.companyAbsorbedAmount : inc.company_absorbed_amount));
    const netEmployeeAmount = Math.max(0, totalAmount - companyAbsorbed);
    const installments = Math.min(60, Math.max(1, parseInt(params.installments || 1, 10) || 1));
    const startPeriod = params.startPeriod || getDefaultPeriod();

    let involvedEmpIds = Array.isArray(params.involvedEmpIds) ? params.involvedEmpIds.filter(Boolean) : [];
    if (involvedEmpIds.length === 0) {
      const curScheds = await db.prepare('SELECT DISTINCT emp_id FROM incident_deduction_schedules WHERE incident_id = ?').bind(incId).all();
      involvedEmpIds = (curScheds.results || []).map(r => r.emp_id);
    }
    if (involvedEmpIds.length === 0) {
      return { success: false, message: 'ไม่พบรายชื่อพนักงานที่เกี่ยวข้อง' };
    }

    const splitCount = involvedEmpIds.length;
    const splitAmount = Math.round((netEmployeeAmount / splitCount) * 100) / 100;

    await db.prepare(`
      UPDATE incident_deductions
      SET total_incident_amount = ?, company_absorbed_amount = ?, net_employee_amount = ?,
          split_count = ?, status = 'APPROVED', approver_username = ?, approved_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(totalAmount, companyAbsorbed, netEmployeeAmount, splitCount, callerUser, incId).run();

    await db.prepare('DELETE FROM incident_deduction_schedules WHERE incident_id = ?').bind(incId).run();

    let curPeriod = startPeriod;
    const periodList = [curPeriod];
    for (let i = 1; i < installments; i++) {
      curPeriod = getNextPeriodStr(curPeriod);
      periodList.push(curPeriod);
    }

    const approveStmts = [];
    for (const empId of involvedEmpIds) {
      let remaining = splitAmount;
      for (let instNo = 1; instNo <= installments; instNo++) {
        const targetP = periodList[instNo - 1];
        let instAmt = 0;
        if (instNo === installments) {
          instAmt = Math.round(remaining * 100) / 100;
        } else {
          instAmt = Math.floor((splitAmount / installments) * 100) / 100;
          remaining -= instAmt;
        }

        approveStmts.push(
          db.prepare(`
            INSERT INTO incident_deduction_schedules
            (incident_id, emp_id, target_period, installment_no, total_installments, amount, status)
            VALUES (?, ?, ?, ?, ?, ?, 'SCHEDULED')
          `).bind(incId, empId, targetP, instNo, installments, instAmt)
        );
      }
    }
    if (approveStmts.length > 0) {
      await executeBatch(db, approveStmts, 50);
    }

    await calculateAndSavePayroll(db, startPeriod).catch(() => {});

    for (const empId of involvedEmpIds) {
      sendPushToEmployee(db, empId, {
        title: 'อนุมัติการหักเงินค่าชดใช้ความเสียหาย',
        body: `รายการ: ${inc.title} ยอดหัก ${splitAmount.toLocaleString()} บาท (ผ่อน ${installments} งวด เริ่มงวด ${startPeriod})`,
        url: '/#payslip'
      }).catch(() => {});
    }

    await logSystemActivity(db, callerUser, 'INCIDENT_APPROVE', `อนุมัติรายการหักเงิน [${inc.incident_code || incId}]: ${inc.title} ยอดสุทธิ ${netEmployeeAmount} บาท`);

    return {
      success: true,
      message: `อนุมัติรายการหักเงินเรียบร้อยแล้ว (เริ่มหักงวด ${startPeriod})`
    };
  },

  rejectIncident: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const canApprove = await hasAnyIncidentPermission(db, callerUser, ['approve_incidents']);
    if (!canApprove) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอในการปฏิเสธรายการ' };
    }

    const incId = Number(params.id);
    await db.prepare("UPDATE incident_deductions SET status = 'REJECTED', approver_username = ?, approved_at = CURRENT_TIMESTAMP WHERE id = ?").bind(callerUser, incId).run();
    await db.prepare("UPDATE incident_deduction_schedules SET status = 'CANCELLED' WHERE incident_id = ?").bind(incId).run();
    await logSystemActivity(db, callerUser, 'INCIDENT_REJECT', `ปฏิเสธรายการหักเงิน ID: ${incId}`);

    return { success: true, message: 'ปฏิเสธรายการเรียบร้อยแล้ว' };
  },

  deleteIncident: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const canDelete = await hasAnyIncidentPermission(db, callerUser, ['approve_incidents']);
    if (!canDelete) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอในการลบรายการความเสียหาย' };
    }

    const incId = Number(params.id);
    await db.prepare('DELETE FROM incident_deductions WHERE id = ?').bind(incId).run();
    await db.prepare('DELETE FROM incident_deduction_schedules WHERE incident_id = ?').bind(incId).run();
    await logSystemActivity(db, callerUser, 'INCIDENT_DELETE', `ลบรายการหักเงิน ID: ${incId}`);

    return { success: true, message: 'ลบรายการความเสียหายเรียบร้อยแล้ว' };
  },

  getIncidentPhoto: async (db, params) => {
    const callerUser = params.currentUsername || params.username || '';
    const allowed = await hasAnyIncidentPermission(db, callerUser, [
      'view_incidents', 'edit_incidents', 'approve_incidents', 'view_payroll', 'view_payslip', 'view_inputs'
    ]);
    if (!allowed) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอในการดูรูปภาพหลักฐาน' };
    }
    const id = Number(params.id);
    if (!id) return { success: false, message: 'ไม่พบรหัสรายการ' };
    const row = await db.prepare('SELECT id, evidence_photo_url FROM incident_deductions WHERE id = ?').bind(id).first();
    return {
      success: true,
      id,
      evidence_photo_url: row?.evidence_photo_url || ''
    };
  },

  getEmployeeIncidentBreakdown: async (db, params) => {
    const callerUser = params.currentUsername || params.username || '';
    const allowed = await hasAnyIncidentPermission(db, callerUser, [
      'view_incidents', 'edit_incidents', 'approve_incidents', 'view_payroll', 'view_payslip', 'view_inputs'
    ]);
    if (!allowed) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอในการดูรายละเอียดรายการหักเงิน' };
    }
    const empId = params.empId ? String(params.empId).trim() : '';
    const period = params.period ? String(params.period).trim() : getDefaultPeriod();
    if (!empId) return { success: false, message: 'ระบุ empId' };

    const rows = await db.prepare(`
      SELECT s.*, i.incident_code, i.incident_date, i.branch_id, i.category, i.title, i.description,
             CASE WHEN i.evidence_photo_url IS NOT NULL AND i.evidence_photo_url != '' THEN 1 ELSE 0 END AS has_evidence_photo,
             b.branch_name
      FROM incident_deduction_schedules s
      JOIN incident_deductions i ON s.incident_id = i.id
      LEFT JOIN branches b ON i.branch_id = b.branch_id
      WHERE s.emp_id = ? AND s.target_period = ? AND s.status = 'SCHEDULED'
      ORDER BY i.incident_date ASC
    `).bind(empId, period).all().catch(() => ({ results: [] }));

    const items = rows.results || [];
    const totalAmount = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

    return {
      success: true,
      empId,
      period,
      totalAmount,
      items
    };
  }
};
