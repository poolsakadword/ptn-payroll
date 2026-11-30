/**
 * Employee Disciplinary Warnings Module
 * บริษัท พีทีเอ็น ฟาร์มาเซ็นเตอร์ จำกัด
 */
import { logSystemActivity } from './db.js';
import { isUserSuperAdmin, userHasPermission } from './security.js';

function getBangkokTodayIso() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().substring(0, 10);
}

function getOneYearAgoIso(todayIso) {
  const d = new Date(todayIso + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().substring(0, 10);
}

async function generateNextWarnRefCode(db, warnDateIso) {
  const ym = String(warnDateIso || getBangkokTodayIso()).replace(/-/g, '').substring(0, 6);
  const prefix = `WARN-${ym}-`;
  const row = await db.prepare(
    `SELECT ref_code FROM employee_warnings WHERE ref_code LIKE ? ORDER BY id DESC LIMIT 1`
  ).bind(`${prefix}%`).first().catch(() => null);

  let nextNum = 1;
  if (row && row.ref_code) {
    const parts = String(row.ref_code).split('-');
    const last = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(last) && last >= 1) nextNum = last + 1;
  } else {
    const countRow = await db.prepare(
      `SELECT COUNT(*) AS c FROM employee_warnings WHERE ref_code LIKE ?`
    ).bind(`${prefix}%`).first().catch(() => ({ c: 0 }));
    nextNum = (Number(countRow?.c) || 0) + 1;
  }
  return `${prefix}${String(nextNum).padStart(3, '0')}`;
}

function computeSuggestedLevel(recentWarnings) {
  if (!recentWarnings || recentWarnings.length === 0) return 'FIRST';
  const levels = new Set(recentWarnings.map(w => String(w.level || '').toUpperCase()));
  if (levels.has('SECOND') || levels.has('FINAL') || recentWarnings.length >= 2) {
    return 'FINAL';
  }
  return 'SECOND';
}

export const warningHandlers = {
  getEmployeeWarnings: async (db, params) => {
    const empId = params.empId ? String(params.empId).trim() : '';
    const ackStatus = params.ackStatus ? String(params.ackStatus).trim() : 'ALL';
    const levelFilter = params.level ? String(params.level).trim() : 'ALL';

    let sql = `
      SELECT w.*, e.full_name, e.nickname, e.department, e.position, e.branch_id, b.branch_name
      FROM employee_warnings w
      LEFT JOIN employees e ON w.emp_id = e.emp_id
      LEFT JOIN branches b ON e.branch_id = b.branch_id
      WHERE 1=1
    `;
    const binds = [];
    if (empId && empId !== 'ALL') {
      sql += ' AND w.emp_id = ?';
      binds.push(empId);
    }
    if (ackStatus && ackStatus !== 'ALL') {
      sql += ' AND w.ack_status = ?';
      binds.push(ackStatus);
    }
    if (levelFilter && levelFilter !== 'ALL') {
      sql += ' AND w.level = ?';
      binds.push(levelFilter);
    }
    sql += ' ORDER BY w.warn_date DESC, w.id DESC';

    const res = await db.prepare(sql).bind(...binds).all().catch(() => ({ results: [] }));
    const warnings = res.results || [];

    const todayIso = getBangkokTodayIso();
    const oneYearAgo = getOneYearAgoIso(todayIso);
    const nextRefCode = await generateNextWarnRefCode(db, params.warnDate || todayIso);

    let suggestedLevel = 'FIRST';
    let recentCount1Yr = 0;
    if (empId && empId !== 'ALL') {
      const recent = warnings.filter(w => String(w.warn_date || '') >= oneYearAgo);
      recentCount1Yr = recent.length;
      suggestedLevel = computeSuggestedLevel(recent);
    }

    return {
      success: true,
      warnings,
      nextRefCode,
      suggestedLevel,
      recentCount1Yr
    };
  },

  saveEmployeeWarning: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const canManage = (await isUserSuperAdmin(db, callerUser)) ||
      (await userHasPermission(db, callerUser, 'manage_employees')) ||
      (await userHasPermission(db, callerUser, 'edit_employees')) ||
      (await userHasPermission(db, callerUser, 'view_payroll'));
    if (!canManage) {
      return { success: false, message: 'สิทธิ์ไม่เพียงพอสำหรับการบันทึกหนังสือเตือนพนักงาน' };
    }

    const id = params.id ? Number(params.id) : null;
    const empId = String(params.empId || '').trim();
    if (!empId) return { success: false, message: 'กรุณาระบุรหัสพนักงาน' };

    const warnDate = String(params.warnDate || getBangkokTodayIso()).trim();
    const incidentDate = String(params.incidentDate || warnDate).trim();
    const level = ['FIRST', 'SECOND', 'FINAL'].includes(params.level) ? params.level : 'FIRST';
    const category = String(params.category || 'ATTENDANCE').trim();
    const signatoryName = String(params.signatoryName || '').trim();
    const signatoryTitle = String(params.signatoryTitle || '').trim();
    const witnessName = String(params.witnessName || '').trim();
    const paperHtml = String(params.paperHtml || '');
    const ackStatus = ['PENDING_SIGN', 'SIGNED', 'REFUSED'].includes(params.ackStatus) ? params.ackStatus : 'PENDING_SIGN';
    const ackDate = String(params.ackDate || '').trim();
    const ackNote = String(params.ackNote || '').trim();
    let refCode = String(params.refCode || '').trim();

    if (id) {
      await db.prepare(`
        UPDATE employee_warnings
        SET ref_code = ?, warn_date = ?, incident_date = ?, level = ?, category = ?,
            signatory_name = ?, signatory_title = ?, witness_name = ?, paper_html = ?,
            ack_status = ?, ack_date = ?, ack_note = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).bind(
        refCode || (await generateNextWarnRefCode(db, warnDate)),
        warnDate, incidentDate, level, category,
        signatoryName, signatoryTitle, witnessName, paperHtml,
        ackStatus, ackDate, ackNote, id
      ).run();

      const updated = await db.prepare('SELECT * FROM employee_warnings WHERE id = ?').bind(id).first();
      await logSystemActivity(db, callerUser, 'UPDATE_WARNING_LETTER', `แก้ไขหนังสือเตือน ${updated?.ref_code || id} พนักงาน ${empId}`);
      return { success: true, warning: updated };
    }

    if (!refCode) {
      refCode = await generateNextWarnRefCode(db, warnDate);
    } else {
      const dup = await db.prepare('SELECT id FROM employee_warnings WHERE ref_code = ?').bind(refCode).first().catch(() => null);
      if (dup) {
        refCode = await generateNextWarnRefCode(db, warnDate);
      }
    }

    const insertRes = await db.prepare(`
      INSERT INTO employee_warnings (
        ref_code, emp_id, warn_date, incident_date, level, category,
        signatory_name, signatory_title, witness_name, paper_html,
        ack_status, ack_date, ack_note, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      refCode, empId, warnDate, incidentDate, level, category,
      signatoryName, signatoryTitle, witnessName, paperHtml,
      ackStatus, ackDate, ackNote, callerUser
    ).run();

    const newId = insertRes?.meta?.last_row_id;
    const created = newId
      ? await db.prepare('SELECT * FROM employee_warnings WHERE id = ?').bind(newId).first()
      : null;

    await logSystemActivity(db, callerUser, 'CREATE_WARNING_LETTER', `บันทึกหนังสือเตือน ${refCode} (${level}) พนักงาน ${empId}`);
    return { success: true, warning: created };
  },

  updateWarningAckStatus: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const id = Number(params.id);
    if (!id) return { success: false, message: 'ไม่พบรหัสหนังสือเตือน' };

    const ackStatus = ['PENDING_SIGN', 'SIGNED', 'REFUSED'].includes(params.ackStatus) ? params.ackStatus : 'PENDING_SIGN';
    const ackDate = String(params.ackDate || (ackStatus !== 'PENDING_SIGN' ? getBangkokTodayIso() : '')).trim();
    const ackNote = String(params.ackNote || '').trim();

    await db.prepare(`
      UPDATE employee_warnings
      SET ack_status = ?, ack_date = ?, ack_note = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(ackStatus, ackDate, ackNote, id).run();

    const updated = await db.prepare('SELECT * FROM employee_warnings WHERE id = ?').bind(id).first();
    await logSystemActivity(db, callerUser, 'UPDATE_WARNING_ACK', `อัปเดตสถานะรับทราบหนังสือเตือน ${updated?.ref_code || id} -> ${ackStatus}`);
    return { success: true, warning: updated };
  },

  deleteEmployeeWarning: async (db, params) => {
    const callerUser = params.currentUsername || params.username || 'Admin';
    const id = Number(params.id);
    if (!id) return { success: false, message: 'ไม่พบรหัสหนังสือเตือน' };

    const existing = await db.prepare('SELECT ref_code, emp_id FROM employee_warnings WHERE id = ?').bind(id).first().catch(() => null);
    await db.prepare('DELETE FROM employee_warnings WHERE id = ?').bind(id).run();
    await logSystemActivity(db, callerUser, 'DELETE_WARNING_LETTER', `ลบหนังสือเตือน ${existing?.ref_code || id} พนักงาน ${existing?.emp_id || '-'}`);
    return { success: true };
  }
};
