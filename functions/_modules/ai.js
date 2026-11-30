/**
 * AI Assistant Module (Gemini Integration)
 */
import { isUserSuperAdmin, userHasPermission } from './security.js';
import { getDefaultPeriod, parsePeriodYearMonth, getPreviousPeriodStr } from './date-utils.js';

const THAI_MONTHS_FULL = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
];
const THAI_MONTHS_ABBR = [
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
];

function detectTargetPeriodFromMessage(userMsg, fallbackPeriod) {
  const msg = String(userMsg || '');
  if (/งวดที่แล้ว|เดือนที่แล้ว|งวดก่อน|เดือนก่อน/.test(msg)) {
    return { targetPeriod: getPreviousPeriodStr(fallbackPeriod), wasExplicit: true };
  }
  let foundMonthIdx = -1;
  for (let i = 0; i < THAI_MONTHS_FULL.length; i++) {
    if (msg.includes(THAI_MONTHS_FULL[i]) || msg.includes(THAI_MONTHS_ABBR[i])) {
      foundMonthIdx = i;
      break;
    }
  }
  if (foundMonthIdx === -1) {
    return { targetPeriod: fallbackPeriod, wasExplicit: false };
  }

  const fbParsed = parsePeriodYearMonth(fallbackPeriod);
  let yearBE = fbParsed.yearBE;
  const y4 = msg.match(/\b(25\d{2}|20\d{2})\b/);
  if (y4) {
    const yNum = parseInt(y4[1], 10);
    yearBE = yNum < 2400 ? yNum + 543 : yNum;
  } else {
    const y2 = msg.match(/(?:ปี|พ\.ศ\.|\s)(\d{2})(?:\s|$)/);
    if (y2) {
      const yNum = parseInt(y2[1], 10);
      if (yNum >= 60 && yNum <= 99) yearBE = 2500 + yNum;
    }
  }
  return { targetPeriod: `${THAI_MONTHS_FULL[foundMonthIdx]} ${yearBE}`, wasExplicit: true };
}

function getCutoffDateRangeForPeriod(periodStr) {
  const { yearCE, month } = parsePeriodYearMonth(periodStr);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? yearCE - 1 : yearCE;
  const pad = n => String(n).padStart(2, '0');
  return {
    startDate: `${prevYear}-${pad(prevMonth)}-26`,
    endDate: `${yearCE}-${pad(month)}-25`
  };
}

function detectMentionedEmployees(userMsg, employees) {
  const msgLower = String(userMsg || '').toLowerCase();
  const matched = [];
  const seen = new Set();

  // 1. Match by emp_id (e.g. EMP040, emp040)
  const idMatches = msgLower.match(/\bemp\d+\b/gi) || [];
  for (const rawId of idMatches) {
    const emp = employees.find(e => String(e.emp_id || '').toLowerCase() === rawId.toLowerCase());
    if (emp && !seen.has(emp.emp_id)) {
      seen.add(emp.emp_id);
      matched.push(emp);
    }
  }

  // 2. Match by full_name parts or nickname (>= 2 chars)
  if (matched.length < 5) {
    for (const emp of employees) {
      if (seen.has(emp.emp_id)) continue;
      const fullNameClean = String(emp.full_name || '')
        .replace(/^(นาย|นางสาว|นาง|น\.ส\.|ด\.ช\.|ด\.ญ\.)\s*/i, '')
        .trim()
        .toLowerCase();
      const firstName = fullNameClean.split(/\s+/)[0] || '';
      const nick = String(emp.nickname || '').trim().toLowerCase();

      const hitFull = fullNameClean.length >= 3 && msgLower.includes(fullNameClean);
      const hitFirst = firstName.length >= 3 && msgLower.includes(firstName);
      const hitNick = nick.length >= 2 && msgLower.includes(nick);

      if (hitFull || hitFirst || hitNick) {
        seen.add(emp.emp_id);
        matched.push(emp);
        if (matched.length >= 5) break;
      }
    }
  }
  return matched;
}

async function buildEmployeePayrollBreakdown(db, emp, targetPeriod, canViewSalary, isSuperAdminUser) {
  const isConf = emp.is_confidential === 1 || emp.is_confidential === '1';
  if (isConf && !isSuperAdminUser) {
    return {
      empId: emp.emp_id,
      name: emp.full_name,
      nickname: emp.nickname || '',
      period: targetPeriod,
      restricted: true,
      note: 'พนักงานกลุ่มความลับ (เฉพาะ SuperAdmin เท่านั้นที่ดูตัวเลขเงินเดือนได้)'
    };
  }

  const calc = await db.prepare('SELECT * FROM payroll_calcs WHERE period = ? AND emp_id = ?').bind(targetPeriod, emp.emp_id).first().catch(() => null);
  const inp = await db.prepare('SELECT * FROM monthly_inputs WHERE period = ? AND emp_id = ?').bind(targetPeriod, emp.emp_id).first().catch(() => null);
  const incRows = (await db.prepare(`
    SELECT s.amount, s.installment_no, s.total_installments, i.incident_code, i.category, i.title
    FROM incident_deduction_schedules s
    JOIN incident_deductions i ON s.incident_id = i.id
    WHERE s.emp_id = ? AND s.target_period = ? AND i.status = 'APPROVED'
  `).bind(emp.emp_id, targetPeriod).all().catch(() => ({ results: [] }))).results || [];

  const { startDate, endDate } = getCutoffDateRangeForPeriod(targetPeriod);
  const lateLogs = (await db.prepare(`
    SELECT date, late_minutes, overbreak_minutes
    FROM time_logs
    WHERE emp_id = ? AND date >= ? AND date <= ? AND (COALESCE(late_minutes,0) > 0 OR COALESCE(overbreak_minutes,0) > 0)
    ORDER BY date ASC
  `).bind(emp.emp_id, startDate, endDate).all().catch(() => ({ results: [] }))).results || [];

  const totalLateMinutes = lateLogs.reduce((s, r) => s + (Number(r.late_minutes) || 0) + (Number(r.overbreak_minutes) || 0), 0);

  if (!calc && !inp) {
    return {
      empId: emp.emp_id,
      name: emp.full_name,
      nickname: emp.nickname || '',
      department: emp.department || '-',
      position: emp.position || '-',
      period: targetPeriod,
      hasData: false,
      note: `ยังไม่มีข้อมูลการคำนวณเงินเดือนหรือบันทึกประจำงวด ${targetPeriod}`
    };
  }

  const mask = v => (canViewSalary ? Number(v || 0) : '***');
  return {
    empId: emp.emp_id,
    name: emp.full_name,
    nickname: emp.nickname || '',
    department: emp.department || '-',
    position: emp.position || '-',
    period: targetPeriod,
    cutoffRange: `${startDate} ถึง ${endDate}`,
    hasData: true,
    hasCalculatedPayroll: Boolean(calc),
    earnings: {
      baseSalary: mask(calc?.base_salary ?? emp.base_salary),
      otHours: Number(calc?.ot_hours ?? inp?.ot_hours ?? 0),
      otRate: mask(calc?.ot_rate ?? inp?.ot_rate ?? 40),
      otPay: mask(calc?.ot_pay ?? 0),
      allowance: mask(calc?.allowance ?? inp?.allowance ?? 0),
      bonus: mask(calc?.bonus ?? inp?.bonus ?? 0),
      otherIncome: mask(calc?.other_income ?? inp?.other_income ?? 0),
      grossPay: mask(calc?.gross_pay ?? 0)
    },
    attendanceAndDeductions: {
      absentDays: Number(inp?.absent_days ?? 0),
      leaveDays: Number(inp?.leave_days ?? 0),
      sickLeaveDays: Number(inp?.sick_leave_days ?? 0),
      unpaidSickLeaveDays: Number(inp?.unpaid_sick_leave_days ?? 0),
      lateDaysCount: lateLogs.length,
      totalLateMinutes,
      lateDaysDetail: lateLogs.slice(0, 10).map(l => `${l.date} (สาย ${l.late_minutes || 0} น., เกินพัก ${l.overbreak_minutes || 0} น.)`),
      lateDeduct: mask(inp?.late_deduct ?? calc?.late_deduct ?? 0),
      leaveDeduction: mask(calc?.leave_deduction ?? 0),
      sso: mask(calc?.sso ?? 0),
      pf: mask(calc?.pf ?? 0),
      tax: mask(calc?.tax ?? 0),
      advanceDeduct: mask(calc?.advance_deduct ?? 0),
      otherDeduct: mask(calc?.other_deduct ?? inp?.other_deduct ?? 0),
      incidentBreakdown: incRows.map(r => ({
        code: r.incident_code,
        title: r.title,
        installment: `${r.installment_no}/${r.total_installments}`,
        amount: mask(r.amount)
      })),
      totalDeductions: mask(calc?.total_deductions ?? 0)
    },
    netPay: mask(calc?.net_pay ?? 0),
    note: inp?.note || ''
  };
}

export const aiHandlers = {
  testGeminiApiKey: async (db, params) => {
      const apiKey = (params.apiKey || '').trim();
      if (!apiKey) return { success: false, message: 'กรุณาระบุ API Key' };
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${apiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'สวัสดี ทดสอบการเชื่อมต่อ' }] }] })
        });
        const data = await res.json();
        if (data.candidates && data.candidates[0]) {
          return { success: true, message: 'เชื่อมต่อ Google Gemini 3.6 Flash สำเร็จสมบูรณ์ 🟢' };
        } else {
          const errMsg = data.error?.message || 'ไม่สามารถเชื่อมต่อได้';
          return { success: false, message: 'การเชื่อมต่อล้มเหลว: ' + errMsg };
        }
      } catch(e) {
        return { success: false, message: 'เกิดข้อผิดพลาดในการเชื่อมต่อ: ' + e.message };
      }
  },

  askAiAssistant: async (db, params) => {
    let period = params.period;
      const userMsg = (params.message || '').trim();
      const currentPeriod = period;
      const { targetPeriod, wasExplicit: isExplicitTargetPeriod } = detectTargetPeriodFromMessage(userMsg, currentPeriod);
      const currentUser = params.user || {};
      const userRole = currentUser.role || 'User';
      const perms = currentUser.permissions || [];
      const callerUsername = currentUser.username || '';
      const isSuperAdminUser = await isUserSuperAdmin(db, callerUsername);
      const canViewSalary = (callerUsername === 'admin' || isSuperAdminUser || userRole.indexOf('Admin') >= 0 || perms.includes('all') || perms.includes('view_salary'));

      if (!userMsg) {
        return { success: false, message: 'กรุณาระบุคำถาม' };
      }

      // Gather Live Data Context from D1 (for targetPeriod: either explicit in question or currentPeriod)
      const employees = (await db.prepare('SELECT emp_id, full_name, nickname, department, position, base_salary, status, join_date, branch_id, is_confidential FROM employees ORDER BY emp_id ASC').all()).results || [];
      const calcs = (await db.prepare('SELECT * FROM payroll_calcs WHERE period = ?').bind(targetPeriod).all()).results || [];
      const inputs = (await db.prepare('SELECT * FROM monthly_inputs WHERE period = ?').bind(targetPeriod).all()).results || [];
      const settingsRows = (await db.prepare('SELECT key, value FROM settings').all().catch(() => ({ results: [] }))).results || [];
      const settingsMap = {};
      settingsRows.forEach(s => { settingsMap[s.key] = s.value; });
      const compName = settingsMap.CompanyName || 'บริษัท พีทีเอ็น ฟาร์มาเซ็นเตอร์ จำกัด';
      const isTargetPeriodClosed = String(settingsMap[`Period_Status_${targetPeriod}`] || '').startsWith('CLOSED');
      const isPeriodClosed = isTargetPeriodClosed;
      const effectivePeriod = targetPeriod;

      // Detect specific employees mentioned in question & load their full payroll breakdown
      const mentionedEmployees = detectMentionedEmployees(userMsg, employees);
      const matchedEmployeeBreakdowns = [];
      for (const emp of mentionedEmployees) {
        matchedEmployeeBreakdowns.push(
          await buildEmployeePayrollBreakdown(db, emp, targetPeriod, canViewSalary, isSuperAdminUser)
        );
      }

      // Department Aggregation
      const deptCounts = {};
      employees.forEach(e => {
        const d = e.department || 'ไม่ระบุ';
        deptCounts[d] = (deptCounts[d] || 0) + 1;
      });

      // Calculate totals for current period
      const totalEmployees = employees.length;
      const totalGross = calcs.reduce((a, b) => a + Number(b.gross_pay || 0), 0);
      const totalDeductions = calcs.reduce((a, b) => a + Number(b.total_deductions || 0), 0);
      const totalNet = calcs.reduce((a, b) => a + Number(b.net_pay || 0), 0);
      const totalOtPay = calcs.reduce((a, b) => a + Number(b.ot_pay || 0), 0);
      const totalOtHours = inputs.reduce((a, b) => a + Number(b.ot_hours || 0), 0);
      const totalAllowance = calcs.reduce((a, b) => a + Number(b.allowance || 0), 0);
      const totalBonus = calcs.reduce((a, b) => a + Number(b.bonus || 0), 0);
      const totalAbsent = inputs.reduce((a, b) => a + Number(b.absent_days || 0), 0);
      const totalLeave = inputs.reduce((a, b) => a + Number(b.leave_days || 0), 0);
      const totalSick = inputs.reduce((a, b) => a + Number(b.sick_leave_days || 0), 0);
      const totalLate = inputs.reduce((a, b) => a + Number(b.late_deduct || 0), 0);

      // Top OT Earners
      const topOtList = [...inputs].filter(i => Number(i.ot_hours) > 0).sort((a, b) => Number(b.ot_hours) - Number(a.ot_hours)).slice(0, 5).map(i => {
        const emp = employees.find(e => e.emp_id === i.emp_id) || {};
        return {
          empId: i.emp_id,
          name: emp.full_name || i.emp_name,
          dept: emp.department || '-',
          otHours: Number(i.ot_hours),
          otRate: Number(i.ot_rate || 40),
          otPay: canViewSalary ? (Number(i.ot_hours) * Number(i.ot_rate || 40)) : '฿***'
        };
      });

      // Allowance Earners
      const allowanceList = [...inputs].filter(i => Number(i.allowance) > 0).map(i => {
        const emp = employees.find(e => e.emp_id === i.emp_id) || {};
        return {
          empId: i.emp_id,
          name: emp.full_name || i.emp_name,
          dept: emp.department || '-',
          allowance: canViewSalary ? `฿${Number(i.allowance).toLocaleString('th-TH', {minimumFractionDigits:2})}` : '฿***'
        };
      });

      // Absent / Leave Staff
      const leaveList = [...inputs].filter(i => Number(i.absent_days) > 0 || Number(i.leave_days) > 0 || Number(i.sick_leave_days) > 0 || Number(i.late_deduct) > 0).map(i => {
        const emp = employees.find(e => e.emp_id === i.emp_id) || {};
        return {
          empId: i.emp_id,
          name: emp.full_name || i.emp_name,
          absent: Number(i.absent_days || 0),
          leave: Number(i.leave_days || 0),
          sick: Number(i.sick_leave_days || 0),
          lateDeduct: canViewSalary ? `฿${Number(i.late_deduct || 0).toLocaleString('th-TH', {minimumFractionDigits:2})}` : (Number(i.late_deduct) > 0 ? 'มีหักสาย' : '-')
        };
      });

      // Extra Context: Branches & Today PTN Time
      const branchRows = (await db.prepare('SELECT branch_id, branch_name, work_start_time, work_end_time FROM branches').all().catch(() => ({ results: [] }))).results || [];
      const todayDate = new Date().toISOString().substring(0, 10);
      const todayLogs = (await db.prepare('SELECT status, late_minutes, overbreak_minutes FROM time_logs WHERE date = ?').bind(todayDate).all().catch(() => ({ results: [] }))).results || [];
      const pendingRow = await db.prepare(`
        SELECT 
          (SELECT COUNT(*) FROM leave_requests WHERE status = 'PENDING') as pending_leaves,
          (SELECT COUNT(*) FROM ot_requests WHERE status = 'PENDING' AND (COALESCE(reason, '') NOT LIKE '%OT งานเสร็จประจำวัน%' AND COALESCE(reason, '') NOT LIKE '%(Admin ปรับปรุงเวลา)%' AND COALESCE(reason, '') NOT LIKE '%(HR ลงเวลาแทน)%')) as pending_ots,
          (SELECT COUNT(*) FROM advance_requests WHERE status = 'PENDING') as pending_advances
      `).first().catch(() => null);

      // 1. TRY GOOGLE GEMINI 3.6 FLASH
      let geminiKey = (await db.prepare('SELECT value FROM settings WHERE key = "GeminiApiKey"').first().catch(() => null))?.value;
      geminiKey = (geminiKey || '').trim();

      if (geminiKey) {
        try {
          const systemContext = `
คุณคือ "PTN AI Assistant" ผู้ช่วยปัญญาประดิษฐ์ประจำระบบเงินเดือนและบริหารบุคคล (PTN Payroll & PTN Time) ของ บริษัท พีทีเอ็น ฟาร์มาเซ็นเตอร์ จำกัด
จงตอบคำถามเป็นภาษาไทยอย่างเป็นมิตร สุภาพ มีความเชี่ยวชาญด้านงาน HR และเงินเดือน ใช้ Markdown (เช่น ตาราง, ตัวหนา, bullet points) ให้อ่านง่าย

บริบทข้อมูลจริงของระบบในปัจจุบัน (Live System Context):
- ชื่อบริษัท: ${compName}
- งวดเงินเดือนที่กำลังสอบถาม: ${effectivePeriod} (${isPeriodClosed ? '🔴 ปิดงวดแล้ว' : '🟢 กำลังเปิดคำนวณ'})${isExplicitTargetPeriod ? ` (งวดหน้าจอปัจจุบัน: ${currentPeriod})` : ''}
- สิทธิ์ผู้ใช้งาน: ${canViewSalary ? 'ผู้ดูแลระบบ/มีสิทธิ์ดูตัวเลขเงินเดือน' : 'พนักงานทั่วไป (ไม่มีสิทธิ์ดูตัวเลขเงินเดือน ห้ามบอกยอดเงินเด็ดขาด ให้แสดง ฿***)'}
- จำนวนพนักงานทั้งหมด: ${totalEmployees} คน
- แผนกทั้งหมด: ${JSON.stringify(deptCounts)}
- สาขาทั้งหมด: ${branchRows.map(b => `${b.branch_id}: ${b.branch_name} (เวลา ${b.work_start_time}-${b.work_end_time} น.)`).join(', ')}
- สถิติเงินเดือนงวดนี้: รวมชั่วโมง OT = ${totalOtHours} ชม., มีคนได้เบี้ยขยัน = ${allowanceList.length} คน, ขาดงานรวม = ${totalAbsent} วัน, ลากิจ = ${totalLeave} วัน, ลาป่วย = ${totalSick} วัน, หักสายรวม = ${totalLate > 0 ? 'มีหักสาย' : 'ไม่มี'}
${canViewSalary ? `- ยอดการเงินงวดนี้: เงินได้รวม Gross = ฿${totalGross.toLocaleString('th-TH')}, หักรวม = ฿${totalDeductions.toLocaleString('th-TH')}, จ่ายสุทธิ Net = ฿${totalNet.toLocaleString('th-TH')}, เงิน OT รวม = ฿${totalOtPay.toLocaleString('th-TH')}` : ''}
- ท็อป OT งวดนี้: ${JSON.stringify(topOtList)}
- พนักงานที่ได้เบี้ยขยัน: ${JSON.stringify(allowanceList.map(a => `${a.empId} ${a.name} (${a.dept})`))}
- รายการขาดลามาสาย: ${JSON.stringify(leaveList)}
- สถิติ PTN Time วันนี้ (${todayDate}): เข้างานแล้ว ${todayLogs.length} คน, สาย ${todayLogs.filter(t => (t.late_minutes||0) > 0 || (t.overbreak_minutes||0) > 0).length} คน
- คำขอรออนุมัติ: คำขอลา ${pendingRow?.pending_leaves || 0} รายการ, ขอโอที ${pendingRow?.pending_ots || 0} รายการ, ขอเบิกฉุกเฉิน ${pendingRow?.pending_advances || 0} รายการ
- นโยบายบริษัท: โอทีปกติ ${settingsMap.DefaultOtRate || 40} บาท/ชม., โควตาลาป่วยมีใบรับรองแพทย์ ${settingsMap.SickLeaveQuota || 30} วัน/ปี (เกินโควตาหรือไม่มีใบรับรองแพทย์หักรายวันตามจริง), ขาดงานหัก ${settingsMap.AbsentDeductionFactor || 2} เท่า, ลากิจหัก ${settingsMap.LeaveDeductionFactor || 1} เท่า
${matchedEmployeeBreakdowns.length > 0 ? `\n- ข้อมูลการคำนวณเงินเดือนรายบุคคลที่ถูกถามถึง (งวด: ${targetPeriod} • ${isTargetPeriodClosed ? '🔴 ปิดงวดแล้ว' : '🟢 เปิดคำนวณ'}):\n${JSON.stringify(matchedEmployeeBreakdowns, null, 2)}` : (isExplicitTargetPeriod ? `\n- งวดที่ผู้ใช้ระบุในคำถาม: ${targetPeriod} (หากต้องการรายละเอียดรายบุคคล ให้ระบุรหัสพนักงานหรือชื่อพนักงานด้วย)` : '')}

คำถามจากผู้ใช้: "${userMsg}"
ตอบคำถามโดยอ้างอิงข้อมูลด้านบนนี้อย่างแม่นยำ เป็นประโยชน์ หากผู้ใช้ถามเรื่องการคำนวณเงินเดือนของพนักงาน ให้แจกแจงเป็นตารางรายรับ-รายหัก และอธิบายสาเหตุการหัก (เช่น สายกี่วันกี่นาที, ขาด/ลา, ค่าเสียหาย/เงินกู้) อย่างชัดเจน
          `.trim();

          const gRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${geminiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                { role: 'user', parts: [{ text: systemContext }] }
              ],
              generationConfig: {
                temperature: 0.3,
                maxOutputTokens: 2048
              }
            })
          });

          const gData = await gRes.json();
          const gReply = gData.candidates?.[0]?.content?.parts?.[0]?.text;
          if (gReply && gReply.trim()) {
            return {
              success: true,
              reply: gReply.trim(),
              source: 'gemini'
            };
          }
        } catch(gErr) {
          console.warn('Gemini API call note, using fallback engine:', gErr);
        }
      }

      // 2. FALLBACK TO INTELLIGENT RULE-BASED ENGINE
      const q = userMsg.toLowerCase();
      let reply = '';

      if (matchedEmployeeBreakdowns.length > 0) {
        const fmtVal = v => (typeof v === 'number' ? `฿${v.toLocaleString('th-TH', { minimumFractionDigits: 2 })}` : String(v));
        reply = matchedEmployeeBreakdowns.map(b => {
          if (b.restricted) return `### 🔒 [${b.empId}] ${b.name}\n${b.note}`;
          if (!b.hasData) return `### 📋 [${b.empId}] ${b.name} — งวด ${b.period}\n${b.note}`;
          const e = b.earnings;
          const d = b.attendanceAndDeductions;
          return `### 💰 สรุปการคำนวณเงินเดือน [${b.empId}] ${b.name}${b.nickname ? ' (' + b.nickname + ')' : ''}\n` +
            `* 📅 **งวด:** ${b.period} (รอบลงเวลา ${b.cutoffRange})\n` +
            `* 🏢 **แผนก / ตำแหน่ง:** ${b.department} / ${b.position}\n\n` +
            `| รายการ | รายละเอียด | จำนวนเงิน |\n|---|---|---:|\n` +
            `| เงินเดือนฐาน | - | ${fmtVal(e.baseSalary)} |\n` +
            `| ค่าล่วงเวลา (OT) | ${e.otHours} ชม. | ${fmtVal(e.otPay)} |\n` +
            `| เบี้ยขยัน / โบนัส / อื่นๆ | เบี้ยขยัน ${fmtVal(e.allowance)}, โบนัส ${fmtVal(e.bonus)} | ${fmtVal(e.otherIncome)} |\n` +
            `| **รวมรายได้ (Gross)** | | **${fmtVal(e.grossPay)}** |\n` +
            `| หักมาสาย | ${d.lateDaysCount} วัน (รวม ${d.totalLateMinutes} นาที) | -${fmtVal(d.lateDeduct)} |\n` +
            `| หักขาด/ลากิจ/ลาป่วยเกิน | ขาด ${d.absentDays} ว., ลากิจ ${d.leaveDays} ว., ป่วยไม่จ่าย ${d.unpaidSickLeaveDays} ว. | -${fmtVal(d.leaveDeduction)} |\n` +
            `| หักค่าเสียหาย/เงินกู้/อื่นๆ | ${d.incidentBreakdown.map(x => `${x.code} ${x.title} (${x.installment})`).join(', ') || '-'} | -${fmtVal(d.otherDeduct)} |\n` +
            `| ประกันสังคม / ภาษี / PF | SSO ${fmtVal(d.sso)}, ภาษี ${fmtVal(d.tax)}, PF ${fmtVal(d.pf)} | -${fmtVal(d.totalDeductions)} |\n` +
            `| **รับสุทธิ (Net Pay)** | | **${fmtVal(b.netPay)}** |`;
        }).join('\n\n---\n\n');
      } else if (q.includes('สรุป') && (q.includes('งวด') || q.includes('ภาพรวม') || q.includes('ประจำเดือน') || isExplicitTargetPeriod)) {
        reply = `### 📊 สรุปภาพรวมงวดประจำเดือน **${effectivePeriod}**\n` +
          `* 🏢 **บริษัท**: ${compName}\n` +
          `* 🔒 **สถานะงวด**: ${isPeriodClosed ? '🔴 ปิดงวดแล้ว (ล็อคผลการคำนวณ)' : '🟢 กำลังเปิดคำนวณ (Open)'}\n` +
          `* 👥 **พนักงานทั้งหมด**: ${totalEmployees} คน (คำนวณแล้ว ${calcs.length} คน)\n` +
          `* ⏱️ **รวมชั่วโมง OT**: ${totalOtHours} ชม. (เงิน OT รวม: ${canViewSalary ? '฿' + totalOtPay.toLocaleString('th-TH', {minimumFractionDigits:2}) : '฿***'})\n` +
          `* 🌟 **รวมเบี้ยขยัน**: ${canViewSalary ? '฿' + totalAllowance.toLocaleString('th-TH', {minimumFractionDigits:2}) : '฿***'}\n` +
          (canViewSalary ? `* 💰 **ยอดเงินได้รวม (Gross)**: **฿${totalGross.toLocaleString('th-TH', {minimumFractionDigits:2})}**\n` +
          `* 🧾 **รวมหักทั้งหมด**: ฿${totalDeductions.toLocaleString('th-TH', {minimumFractionDigits:2})}\n` +
          `* 💵 **ยอดจ่ายสุทธิ (Net Pay)**: **฿${totalNet.toLocaleString('th-TH', {minimumFractionDigits:2})}**` : `* 🔒 *ข้อมูลตัวเลขเงินเดือนและยอดจ่ายถูกปิดบังตามสิทธิ์ความปลอดภัย*`);
      } else if (q.includes('แผนก') || q.includes('กี่คน') || q.includes('ตำแหน่ง')) {
        let deptRows = Object.entries(deptCounts).map(([d, c]) => `| ${d} | **${c} คน** | ${((c/totalEmployees)*100).toFixed(1)}% |`).join('\n');
        reply = `### 🏢 สถิติพนักงานแยกตามแผนก (${totalEmployees} คน)\n\n` +
          `| แผนก | จำนวนพนักงาน | สัดส่วน |\n|---|---|---|\n` + deptRows +
          `\n\n💡 *แผนกหลักของบริษัทคือ **โกดัง** (${deptCounts['โกดัง'] || 0} คน)*`;
      } else if (q.includes('ot') || q.includes('โอที') || q.includes('ล่วงเวลา')) {
        if (topOtList.length === 0) {
          reply = `### ⏱️ ข้อมูลค่าล่วงเวลา (OT) งวด **${effectivePeriod}**\nยังไม่มีการบันทึกชั่วโมง OT ในงวดนี้ครับ`;
        } else {
          let otRows = topOtList.map((x, idx) => `| ${idx+1} | ${x.empId} | ${x.name} | ${x.dept} | **${x.otHours} ชม.** | ${x.otPay} |`).join('\n');
          reply = `### ⏱️ อันดับพนักงานที่ทำ OT สูงสุดงวด **${effectivePeriod}**\n\n` +
            `* รวมชั่วโมง OT ทั้งบริษัท: **${totalOtHours} ชั่วโมง**\n` +
            `* รวมเงิน OT: **${canViewSalary ? '฿' + totalOtPay.toLocaleString('th-TH', {minimumFractionDigits:2}) : '฿***'}**\n\n` +
            `| อันดับ | รหัส | ชื่อ-นามสกุล | แผนก | ชม. OT | รวมเงิน OT |\n|:---:|---|---|---|:---:|:---:|\n` + otRows;
        }
      } else if (q.includes('เบี้ยขยัน') || q.includes('โบนัส')) {
        if (allowanceList.length === 0) {
          reply = `### 🌟 ข้อมูลเบี้ยขยันและโบนัสงวด **${effectivePeriod}**\nงวดนี้ยังไม่มีพนักงานที่ได้รับเบี้ยขยันครับ`;
        } else {
          let alRows = allowanceList.map((x, idx) => `| ${idx+1} | ${x.empId} | ${x.name} | ${x.dept} | ${x.allowance} |`).join('\n');
          reply = `### 🌟 รายชื่อพนักงานที่ได้รับเบี้ยขยันงวด **${effectivePeriod}** (${allowanceList.length} คน)\n\n` +
            `* รวมเงินเบี้ยขยันทั้งหมด: **${canViewSalary ? '฿' + totalAllowance.toLocaleString('th-TH', {minimumFractionDigits:2}) : '฿***'}**\n\n` +
            `| # | รหัส | ชื่อ-นามสกุล | แผนก | เบี้ยขยัน |\n|:---:|---|---|---|:---:|\n` + alRows;
        }
      } else if (q.includes('ขาด') || q.includes('ลา') || q.includes('สาย') || q.includes('ป่วย')) {
        if (leaveList.length === 0) {
          reply = `### 📅 สถิติการขาด / ลา / มาสาย งวด **${effectivePeriod}**\nยอดเยี่ยมมากครับ! งวดนี้ไม่มีพนักงานขาดงาน ลากิจ หรือลาป่วยเลยครับ 👏✨`;
        } else {
          let lvRows = leaveList.map((x, idx) => `| ${idx+1} | ${x.empId} | ${x.name} | ${x.absent} | ${x.leave} | ${x.sick} | ${x.lateDeduct} |`).join('\n');
          reply = `### 📅 สรุปรายการ ขาด / ลา / มาสาย งวด **${effectivePeriod}** (${leaveList.length} คน)\n\n` +
            `* 🔴 รวมขาดงาน: **${totalAbsent} วัน** (หัก 1.5 เท่า)\n` +
            `* 🟡 รวมลากิจ: **${totalLeave} วัน**\n` +
            `* 🟢 รวมลาป่วย: **${totalSick} วัน**\n\n` +
            `| # | รหัส | ชื่อ-นามสกุล | ขาด (วัน) | ลากิจ (วัน) | ลาป่วย (วัน) | หักสาย |\n|:---:|---|---|:---:|:---:|:---:|:---:|\n` + lvRows;
        }
      } else if (q.includes('ช่วย') || q.includes('ทำอะไรได้') || q.includes('help')) {
        reply = `### 🤖 ผมคือ PTN AI Payroll Assistant\nคุณสามารถพิมพ์ถามข้อมูลได้หลากหลาย เช่น:\n\n` +
          `* 📊 *"สรุปภาพรวมงวดปัจจุบัน"* &rarr; รายงานยอดเงินรวม, สถานะงวด, จำนวนพนักงาน\n` +
          `* 🏢 *"สถิติพนักงานแยกตามแผนก"* &rarr; แจกแจงจำนวนคนในแต่ละแผนก\n` +
          `* ⏱️ *"ใครทำ OT สูงสุดในงวดนี้"* &rarr; จัดอันดับชั่วโมง OT รายคน\n` +
          `* 🌟 *"ใครได้เบี้ยขยันบ้าง"* &rarr; รายชื่อคนได้รับเบี้ยขยัน\n` +
          `* 📅 *"สรุปสถิติขาดลามาสาย"* &rarr; สรุปวันขาด ลา ป่วย และสายงวดนี้`;
      } else {
        // Fallback intelligent query
        reply = `### 💡 ผลการค้นหาข้อมูลสำหรับ: "${userMsg}"\n` +
          `* 🏢 **บริษัท**: ${compName}\n` +
          `* 📅 **งวดปัจจุบัน**: ${currentPeriod} (${isPeriodClosed ? 'ปิดงวดแล้ว' : 'กำลังเปิดคำนวณ'})\n` +
          `* 👥 **พนักงานทั้งหมด**: ${totalEmployees} คน\n` +
          (canViewSalary ? `* 💰 **ยอดจ่ายสุทธิประจำงวด**: **฿${totalNet.toLocaleString('th-TH', {minimumFractionDigits:2})}**\n` : '') +
          `\nท่านสามารถกดปุ่มหัวข้อด้านบน หรือพิมพ์ถาม เช่น *"สรุปภาพรวมงวด"*, *"ใครทำ OT มากที่สุด"*, หรือ *"สถิติแยกแผนก"* ได้เลยครับ 😊`;
      }

      return {
        success: true,
        reply: reply
      };
  }
};
