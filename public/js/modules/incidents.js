/**
 * Incident & Damage Deductions Management Module (PTN Payroll V4.0)
 * บริษัท พีทีเอ็น ฟาร์มาเซ็นเตอร์ จำกัด
 */

var cachedIncidents = [];
var activeReviewingIncidentId = null;
var activeCreatingIncidentId = null;
var incidentPhotoRegistry = {};
var adminIncSelectedEmpIds = new Set();
var adminIncIsApprovedLocked = false;
var adminIncClearPhotoFlag = false;

function renderIncidentPhotoSwalModal(photoUrl, titleText) {
  if (!photoUrl) return;
  if (typeof Swal !== 'undefined') {
    Swal.fire({
      title: titleText || '📷 รูปภาพหลักฐานความเสียหาย',
      html:
        '<div style="margin-top:8px;max-height:70vh;overflow:auto;background:#f8fafc;border-radius:12px;padding:8px;border:1px solid #e2e8f0">' +
          '<img src="' + photoUrl + '" style="max-width:100%;max-height:65vh;border-radius:8px;object-fit:contain;margin:0 auto;display:block" />' +
        '</div>' +
        '<div style="margin-top:10px;display:flex;justify-content:center;gap:8px">' +
          '<a href="' + photoUrl + '" download="evidence-photo.jpg" style="font-size:12px;text-decoration:none;padding:6px 14px;border-radius:8px;border:1px solid #cbd5e1;color:#334155;background:#fff;font-weight:700"><i class="fa-solid fa-download"></i> ดาวน์โหลดรูปภาพ</a>' +
        '</div>',
      width: 'min(92vw, 680px)',
      showCloseButton: true,
      confirmButtonText: 'ปิดหน้าต่าง',
      confirmButtonColor: '#0284c7'
    });
  } else {
    window.open(photoUrl, '_blank');
  }
}

function openIncidentPhotoLightbox(keyOrUrl, titleText, explicitIncId) {
  var strKey = String(keyOrUrl || '');
  var photoUrl = incidentPhotoRegistry[strKey] || ((strKey.indexOf('data:') === 0 || strKey.indexOf('http') === 0) ? strKey : '');
  if (photoUrl) {
    renderIncidentPhotoSwalModal(photoUrl, titleText);
    return;
  }

  var incId = explicitIncId || (strKey.match(/(\d+)$/) ? Number(RegExp.$1) : null);
  if (!incId) return;

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      title: titleText || '📷 รูปภาพหลักฐานความเสียหาย',
      html: '<div style="padding:32px;color:#64748b"><i class="fa-solid fa-spinner fa-spin" style="font-size:24px;margin-bottom:8px;display:block"></i>กำลังโหลดรูปภาพหลักฐาน...</div>',
      showConfirmButton: false,
      allowOutsideClick: true
    });
  }

  callApi('getIncidentPhoto', { id: incId })
    .then(function(r) {
      var fetchedUrl = (r && r.success && r.evidence_photo_url) ? r.evidence_photo_url : '';
      if (!fetchedUrl) {
        if (typeof Swal !== 'undefined') {
          Swal.fire('ไม่พบรูปภาพ', 'ไม่พบไฟล์รูปภาพหลักฐานสำหรับรายการนี้', 'info');
        }
        return;
      }
      incidentPhotoRegistry[strKey] = fetchedUrl;
      incidentPhotoRegistry['inc_' + incId] = fetchedUrl;
      var cachedItem = cachedIncidents.find(function(x) { return x.id === incId; });
      if (cachedItem) cachedItem.evidence_photo_url = fetchedUrl;
      renderIncidentPhotoSwalModal(fetchedUrl, titleText);
    })
    .catch(function(err) {
      if (typeof Swal !== 'undefined') {
        Swal.fire('เกิดข้อผิดพลาด', (err && err.message) || 'ไม่สามารถโหลดรูปภาพได้', 'error');
      }
    });
}

function getIncidentActiveUser() {
  return (State.currentUser && State.currentUser.username) || (window.currentUser && window.currentUser.username) || 'Admin';
}

function getThaiDefaultPeriodClient() {
  var months = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
  var d = new Date();
  return months[d.getMonth()] + ' ' + (d.getFullYear() + 543);
}

function canViewIncidents() {
  return (typeof isSuperAdmin === 'function' && isSuperAdmin()) ||
         (typeof hasPermission === 'function' && (
           hasPermission('view_incidents') || hasPermission('edit_incidents') || hasPermission('approve_incidents')
         ));
}

function canEditIncidents() {
  return (typeof isSuperAdmin === 'function' && isSuperAdmin()) ||
         (typeof hasPermission === 'function' && (
           hasPermission('edit_incidents') || hasPermission('approve_incidents')
         ));
}

function canApproveIncidents() {
  return (typeof isSuperAdmin === 'function' && isSuperAdmin()) ||
         (typeof hasPermission === 'function' && hasPermission('approve_incidents'));
}

function canExportIncidentsCsv() {
  return canViewIncidents() && (
    (typeof isSuperAdmin === 'function' && isSuperAdmin()) ||
    (typeof hasPermission === 'function' && hasPermission('export_csv'))
  );
}

function applyIncidentPermissionsUi() {
  var btnCreate = document.getElementById('btnOpenCreateIncident');
  if (btnCreate) btnCreate.style.display = canEditIncidents() ? 'inline-flex' : 'none';
  var btnExport = document.getElementById('btnExportIncidentsCsv');
  if (btnExport) btnExport.style.display = canExportIncidentsCsv() ? 'inline-flex' : 'none';
}
window.applyIncidentPermissionsUi = applyIncidentPermissionsUi;

// ==============================================================================
// 1. OPEN INCIDENTS LEDGER MODAL & KPI OVERVIEW
// ==============================================================================
function openIncidentsLedgerModal() {
  if (!canViewIncidents()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire('สิทธิ์ไม่เพียงพอ', 'บัญชีของคุณไม่ได้รับสิทธิ์เข้าดูศูนย์จัดการค่าเสียหาย', 'warning');
    } else if (typeof showToast === 'function') {
      showToast('สิทธิ์ไม่เพียงพอในการเข้าดูศูนย์จัดการค่าเสียหาย', 'error');
    }
    return;
  }

  applyIncidentPermissionsUi();

  if (typeof openModal === 'function') {
    openModal('modalIncidentsLedger');
  } else {
    document.getElementById('modalIncidentsLedger')?.classList.add('active');
  }

  // Populate branch filter options
  var branchSelect = document.getElementById('incFilterBranch');
  if (branchSelect && Array.isArray(State.branches) && branchSelect.options.length <= 1) {
    State.branches.forEach(function(b) {
      var opt = document.createElement('option');
      opt.value = b.branch_id || b.branchId;
      opt.textContent = b.branch_name || b.name || b.branch_id;
      branchSelect.appendChild(opt);
    });
  }

  loadIncidents();
}

var INCIDENT_CATEGORY_ORDER = [
  'SALARY_ADVANCE', 'STAFF_LOAN', 'CASH_SHORT', 'GOODS_DAMAGE', 'STOCK_LOSS', 'PROPERTY_DAMAGE', 'OTHER'
];

var INCIDENT_CATEGORY_META = {
  SALARY_ADVANCE: { label: '💳 เบิกเงินเดือนล่วงหน้า', shortLabel: 'เบิกล่วงหน้า', color: '#059669', bg: '#ecfdf5', border: '#a7f3d0', group: 'ADVANCE_LOAN' },
  STAFF_LOAN: { label: '🏦 เงินกู้ยืมพนักงาน', shortLabel: 'เงินกู้ยืม', color: '#4f46e5', bg: '#eef2ff', border: '#c7d2fe', group: 'ADVANCE_LOAN' },
  CASH_SHORT: { label: '💵 เงินสดขาด', shortLabel: 'เงินสดขาด', color: '#dc2626', bg: '#fef2f2', border: '#fecaca', group: 'SHOP_DAMAGE' },
  GOODS_DAMAGE: { label: '📦 สินค้าเสียหาย', shortLabel: 'สินค้าเสียหาย', color: '#d97706', bg: '#fffbeb', border: '#fde68a', group: 'SHOP_DAMAGE' },
  STOCK_LOSS: { label: '🔍 สต็อกหาย', shortLabel: 'สต็อกหาย', color: '#7c3aed', bg: '#f5f3ff', border: '#ddd6fe', group: 'SHOP_DAMAGE' },
  PROPERTY_DAMAGE: { label: '🏢 ทรัพย์สินร้าน', shortLabel: 'ทรัพย์สินร้าน', color: '#0284c7', bg: '#f0f9ff', border: '#bae6fd', group: 'SHOP_DAMAGE' },
  OTHER: { label: '📝 อื่นๆ', shortLabel: 'อื่นๆ', color: '#475569', bg: '#f8fafc', border: '#e2e8f0', group: 'SHOP_DAMAGE' }
};

function getIncidentPeriodSortNum(periodStr) {
  if (typeof getPeriodSortKey === 'function') return getPeriodSortKey(periodStr);
  var months = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
  var s = String(periodStr || '');
  var mIdx = 0;
  for (var i = 0; i < months.length; i++) {
    if (s.indexOf(months[i]) !== -1) { mIdx = i + 1; break; }
  }
  var yMatch = s.match(/\d{4}/);
  var year = yMatch ? parseInt(yMatch[0], 10) : 0;
  return year * 100 + mIdx;
}

function populateIncidentPeriodFilter(list) {
  var sel = document.getElementById('incFilterPeriod');
  if (!sel) return;
  var prevVal = sel.value || 'ALL';
  var periodSet = new Set();
  if (State && State.period) periodSet.add(String(State.period));
  (Array.isArray(list) ? list : []).forEach(function(inc) {
    (inc.schedules || []).forEach(function(s) {
      if (s.target_period) periodSet.add(String(s.target_period));
    });
  });

  var sortedPeriods = Array.from(periodSet).sort(function(a, b) {
    return getIncidentPeriodSortNum(b) - getIncidentPeriodSortNum(a);
  });

  sel.innerHTML = '<option value="ALL">-- ทุกงวด --</option>' + sortedPeriods.map(function(p) {
    return '<option value="' + esc(p) + '">' + esc(p) + '</option>';
  }).join('');

  sel.value = (prevVal !== 'ALL' && periodSet.has(prevVal)) ? prevVal : 'ALL';
}

function getFilteredIncidentsData(list) {
  var rows = Array.isArray(list) ? list : [];
  var searchQ = (document.getElementById('incSearchInput')?.value || '').trim().toLowerCase();
  var catFilter = document.getElementById('incFilterCategory')?.value || 'ALL';
  var progressFilter = document.getElementById('incFilterDeductProgress')?.value || 'ALL';
  var periodFilter = document.getElementById('incFilterPeriod')?.value || 'ALL';

  var baseList = rows.filter(function(i) {
    if (progressFilter === 'COMPLETED') {
      if (i.deductionProgressStatus !== 'COMPLETED') return false;
    } else if (progressFilter === 'IN_PROGRESS') {
      if (i.deductionProgressStatus !== 'IN_PROGRESS' && i.deductionProgressStatus !== 'NOT_STARTED') return false;
    }
    if (periodFilter && periodFilter !== 'ALL') {
      var hasPeriod = Array.isArray(i.schedules) && i.schedules.some(function(s) { return s.target_period === periodFilter; });
      if (!hasPeriod) return false;
    }
    if (!searchQ) return true;
    return (
      (i.incident_code || '').toLowerCase().includes(searchQ) ||
      (i.title || '').toLowerCase().includes(searchQ) ||
      (i.description || '').toLowerCase().includes(searchQ) ||
      (i.branch_name || '').toLowerCase().includes(searchQ) ||
      (i.involvedEmployeesText || '').toLowerCase().includes(searchQ)
    );
  });

  var finalList = baseList.filter(function(i) {
    if (catFilter && catFilter !== 'ALL' && i.category !== catFilter) return false;
    return true;
  });

  return { baseList: baseList, finalList: finalList, catFilter: catFilter, periodFilter: periodFilter };
}

function selectIncidentCategoryPill(catKey) {
  var catSelect = document.getElementById('incFilterCategory');
  if (catSelect) {
    var cur = catSelect.value || 'ALL';
    catSelect.value = (catKey !== 'ALL' && cur === catKey) ? 'ALL' : catKey;
  }
  renderIncidentsTable(cachedIncidents);
}
window.selectIncidentCategoryPill = selectIncidentCategoryPill;

function toggleIncidentPendingQuickFilter() {
  var statusEl = document.getElementById('incFilterStatus');
  if (!statusEl) return;
  statusEl.value = (statusEl.value === 'PENDING') ? 'ALL' : 'PENDING';
  loadIncidents();
}
window.toggleIncidentPendingQuickFilter = toggleIncidentPendingQuickFilter;

function renderIncidentCategoryPills(baseList, activeCat) {
  var bar = document.getElementById('incCategoryPillsBar');
  if (!bar) return;

  var stats = {};
  INCIDENT_CATEGORY_ORDER.forEach(function(k) { stats[k] = { count: 0, net: 0 }; });
  var totalCount = 0;
  var totalNet = 0;

  (Array.isArray(baseList) ? baseList : []).forEach(function(i) {
    totalCount++;
    var isRejected = i.status === 'REJECTED';
    var net = isRejected ? 0 : (Number(i.net_employee_amount) || 0);
    totalNet += net;
    if (!stats[i.category]) stats[i.category] = { count: 0, net: 0 };
    stats[i.category].count++;
    stats[i.category].net += net;
  });

  var isAllActive = !activeCat || activeCat === 'ALL';
  var allStyle = isAllActive
    ? 'background:#0f172a;color:#fff;border:1px solid #0f172a;box-shadow:0 1px 3px rgba(15,23,42,0.2)'
    : 'background:#f8fafc;color:#334155;border:1px solid #cbd5e1';

  var pillsHtml =
    '<button type="button" onclick="selectIncidentCategoryPill(\'ALL\')" style="display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;font-size:11.5px;font-weight:700;cursor:pointer;transition:all 0.15s;' + allStyle + '">' +
      '<span>ทั้งหมด (' + totalCount + ')</span>' +
      '<span style="font-family:monospace;opacity:0.9">฿' + totalNet.toLocaleString('th-TH', { maximumFractionDigits: 0 }) + '</span>' +
    '</button>';

  pillsHtml += INCIDENT_CATEGORY_ORDER.map(function(catKey) {
    var meta = INCIDENT_CATEGORY_META[catKey];
    var st = stats[catKey] || { count: 0, net: 0 };
    var isActive = activeCat === catKey;
    var btnStyle = isActive
      ? ('background:' + meta.color + ';color:#fff;border:1px solid ' + meta.color + ';box-shadow:0 2px 5px rgba(0,0,0,0.12)')
      : (st.count > 0
          ? ('background:' + meta.bg + ';color:' + meta.color + ';border:1px solid ' + meta.border)
          : 'background:#f8fafc;color:#94a3b8;border:1px solid #e2e8f0');

    return (
      '<button type="button" onclick="selectIncidentCategoryPill(\'' + catKey + '\')" style="display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;font-size:11.5px;font-weight:700;cursor:pointer;transition:all 0.15s;' + btnStyle + '">' +
        '<span>' + meta.shortLabel + ' (' + st.count + ')</span>' +
        (st.count > 0 ? '<span style="font-family:monospace;font-size:11px;opacity:' + (isActive ? '0.95' : '0.85') + '">฿' + st.net.toLocaleString('th-TH', { maximumFractionDigits: 0 }) + '</span>' : '') +
      '</button>'
    );
  }).join('');

  bar.innerHTML = pillsHtml;
}

async function loadIncidents() {
  var statusFilter = document.getElementById('incFilterStatus')?.value || 'ALL';
  var branchFilter = document.getElementById('incFilterBranch')?.value || 'ALL';
  var tbody = document.getElementById('incidentsTableBody');

  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:#94a3b8"><i class="fa-solid fa-spinner fa-spin" style="font-size:22px;margin-bottom:8px;display:block"></i>กำลังโหลดรายการเหตุการณ์ความเสียหาย...</td></tr>';
  }

  try {
    var data = await callApi('getIncidents', {
      status: statusFilter,
      branchId: branchFilter
    });

    if (data && data.success && Array.isArray(data.incidents)) {
      cachedIncidents = data.incidents;
      populateIncidentPeriodFilter(cachedIncidents);
      renderIncidentsTable(cachedIncidents);
    } else {
      cachedIncidents = [];
      populateIncidentPeriodFilter([]);
      renderIncidentsTable([]);
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:#ef4444">ไม่สามารถโหลดข้อมูลได้: ' + ((data && data.message) || 'เกิดข้อผิดพลาด') + '</td></tr>';
    }
  } catch (err) {
    console.error('loadIncidents error:', err);
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:#ef4444">เกิดข้อผิดพลาดในการเชื่อมต่อเซิร์ฟเวอร์: ' + (err.message || '') + '</td></tr>';
  }
}

function updateIncidentKpiCards(list) {
  var pendingCount = 0;
  var approvedCount = 0;
  var activeItemCount = 0;
  var shopDamageTotal = 0;
  var totalCompany = 0;
  var advanceTotal = 0;
  var loanTotal = 0;
  var totalNetStaff = 0;
  var deductedTotal = 0;
  var remainingTotal = 0;
  var scheduledTotal = 0;

  (Array.isArray(list) ? list : []).forEach(function(i) {
    if (i.status === 'PENDING') pendingCount++;
    if (i.status === 'APPROVED') approvedCount++;
    if (i.status === 'REJECTED') return;

    activeItemCount++;
    var totalAmt = Number(i.total_incident_amount) || 0;
    var compAmt = Number(i.company_absorbed_amount) || 0;
    var netAmt = Number(i.net_employee_amount) || 0;
    var meta = INCIDENT_CATEGORY_META[i.category];

    totalCompany += compAmt;
    totalNetStaff += netAmt;

    if (i.category === 'SALARY_ADVANCE') {
      advanceTotal += netAmt;
    } else if (i.category === 'STAFF_LOAN') {
      loanTotal += netAmt;
    } else if (!meta || meta.group === 'SHOP_DAMAGE') {
      shopDamageTotal += totalAmt;
    }

    if (i.status === 'APPROVED') {
      var dedAmt = Number(i.deductedAmount) || 0;
      var remAmt = Number(i.remainingAmount) || 0;
      deductedTotal += dedAmt;
      remainingTotal += remAmt;
      scheduledTotal += (dedAmt + remAmt);
    }
  });

  var advanceLoanTotal = advanceTotal + loanTotal;
  var dedPct = scheduledTotal > 0 ? Math.round((deductedTotal / scheduledTotal) * 100) : 0;

  var setText = function(id, val) {
    var el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  var fmtBaht = function(n, maxFrac) {
    return '฿' + n.toLocaleString('th-TH', typeof maxFrac === 'number' ? { maximumFractionDigits: maxFrac } : { minimumFractionDigits: 2 });
  };

  setText('incKpiPendingCount', pendingCount + ' รายการ');
  setText('incKpiApprovedCount', approvedCount + ' รายการ');
  setText('incKpiShopDamageTotal', fmtBaht(shopDamageTotal));
  setText('incKpiTotalCompany', fmtBaht(totalCompany));
  setText('incKpiAdvanceLoanTotal', fmtBaht(advanceLoanTotal));
  setText('incKpiAdvanceSub', fmtBaht(advanceTotal, 0));
  setText('incKpiLoanSub', fmtBaht(loanTotal, 0));
  setText('incKpiTotalNetStaff', fmtBaht(totalNetStaff));
  setText('incKpiActiveItemCount', activeItemCount + ' รายการ (ไม่รวมที่ปฏิเสธ)');
  setText('incKpiRemainingTotal', fmtBaht(remainingTotal));
  setText('incKpiDeductedTotal', fmtBaht(deductedTotal));
  setText('incKpiDeductedPct', dedPct + '%');
}

function renderIncidentsTable(list) {
  var tbody = document.getElementById('incidentsTableBody');
  if (!tbody) return;

  var filterRes = getFilteredIncidentsData(list);
  var filtered = filterRes.finalList;
  var periodFilter = filterRes.periodFilter;

  renderIncidentCategoryPills(filterRes.baseList, filterRes.catFilter);
  updateIncidentKpiCards(filtered);

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:30px;color:#94a3b8"><i class="fa-regular fa-folder-open" style="font-size:24px;display:block;margin-bottom:8px"></i>ไม่พบรายการตามเงื่อนไขที่เลือก</td></tr>';
    return;
  }

  var statusMap = {
    PENDING: { label: 'รอตรวจสอบ/อนุมัติ', bg: '#fef3c7', color: '#92400e', icon: 'fa-clock' },
    APPROVED: { label: 'อนุมัติหักเงินแล้ว', bg: '#dcfce7', color: '#166534', icon: 'fa-check' },
    REJECTED: { label: 'ปฏิเสธ / ยกเลิก', bg: '#fee2e2', color: '#991b1b', icon: 'fa-xmark' }
  };

  tbody.innerHTML = filtered.map(function(i) {
    var cat = INCIDENT_CATEGORY_META[i.category] || { label: i.category, color: '#475569', bg: '#f8fafc', border: '#e2e8f0' };
    var st = statusMap[i.status] || { label: i.status, bg: '#f1f5f9', color: '#475569', icon: 'fa-circle' };
    var empCount = i.involvedEmpCount || 1;
    var netAmt = Number(i.net_employee_amount) || 0;
    var compAmt = Number(i.company_absorbed_amount) || 0;
    var perPerson = Math.round((netAmt / empCount) * 100) / 100;
    var instCount = (i.schedules && i.schedules[0] && i.schedules[0].total_installments) || 1;

    var staffListHtml = '';
    if (Array.isArray(i.schedules) && i.schedules.length > 0) {
      var seenIds = new Set();
      var uniqueScheds = [];
      i.schedules.forEach(function(s) {
        if (!seenIds.has(s.emp_id)) {
          seenIds.add(s.emp_id);
          uniqueScheds.push(s);
        }
      });
      staffListHtml = uniqueScheds.map(function(s) {
        var empObj = (State.employees || []).find(function(e) { return (e.empId || e.emp_id) === s.emp_id; });
        var isRes = (s.emp_status === 'Resigned' || s.emp_status === 'RESIGNED') || 
                    (empObj && String(empObj.status || '').trim().toUpperCase() === 'RESIGNED');
        var name = s.full_name || (empObj && (empObj.fullName || empObj.name)) || s.emp_id;
        var nick = s.nickname || (empObj && empObj.nickname);
        var nickStr = nick ? ' (' + nick + ')' : '';
        var resBadge = isRes ? ' <span style="background:#fee2e2;color:#991b1b;font-size:9.5px;padding:1px 5px;border-radius:4px;font-weight:700;border:1px solid #fecaca;margin-left:3px">พ้นสภาพ</span>' : '';
        return '<span style="display:inline-block;' + (isRes ? 'background:#fff1f2;border:1px solid #fecaca;' : 'background:#f8fafc;border:1px solid #cbd5e1;') + 'padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;color:#1e293b;white-space:nowrap">[' + s.emp_id + '] ' + name + nickStr + resBadge + '</span>';
      }).join('');
    }
    if (!staffListHtml) {
      staffListHtml = (i.involvedEmployeesList || []).map(function(emp) {
        return '<span style="display:inline-block;background:#f8fafc;border:1px solid #cbd5e1;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600;color:#1e293b;white-space:nowrap">' + emp + '</span>';
      }).join('');
    }
    if (!staffListHtml) staffListHtml = '<span style="color:#64748b;font-size:11.5px">' + (i.involvedEmployeesText || '-') + '</span>';

    if (i.evidence_photo_url) {
      incidentPhotoRegistry['inc_' + i.id] = i.evidence_photo_url;
    }
    var hasPhoto = Boolean(i.evidence_photo_url || i.has_evidence_photo);

    var statusHtml = '';
    if (i.status === 'APPROVED') {
      var totalInst = Number(i.totalInstallmentCount) || instCount || 1;
      var dedInst = Number(i.deductedInstallmentCount) || 0;
      var dedAmt = Number(i.deductedAmount) || 0;
      var remAmt = Number(i.remainingAmount) || 0;
      var totalSched = Number(i.totalScheduleCount) || 0;
      var dedSched = Number(i.deductedScheduleCount) || 0;
      var pct = totalSched > 0 ? Math.round((dedSched / totalSched) * 100) : 0;

      if (totalSched === 0 || netAmt <= 0) {
        statusHtml =
          '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#dcfce7;color:#15803d">' +
            '<i class="fa-solid fa-circle-check"></i> อนุมัติแล้ว (ไม่มีหักเงิน)' +
          '</span>';
      } else if (i.deductionProgressStatus === 'COMPLETED') {
        statusHtml =
          '<div style="display:inline-flex;flex-direction:column;align-items:center;gap:4px;min-width:140px">' +
            '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:800;background:#dcfce7;color:#15803d">' +
              '<i class="fa-solid fa-circle-check"></i> หักครบแล้ว (' + dedInst + '/' + totalInst + ' งวด)' +
            '</span>' +
            '<div style="width:100%;height:5px;background:#dcfce7;border-radius:999px;overflow:hidden">' +
              '<div style="width:100%;height:100%;background:#16a34a;border-radius:999px"></div>' +
            '</div>' +
            '<div style="font-size:10.5px;font-weight:700;color:#15803d">หักแล้ว ฿' + dedAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</div>' +
          '</div>';
      } else if (i.deductionProgressStatus === 'IN_PROGRESS') {
        statusHtml =
          '<div style="display:inline-flex;flex-direction:column;align-items:center;gap:4px;min-width:152px">' +
            '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:800;background:#dbeafe;color:#1d4ed8">' +
              '<i class="fa-solid fa-spinner"></i> กำลังหัก (' + dedInst + '/' + totalInst + ' งวด)' +
            '</span>' +
            '<div style="width:100%;height:5px;background:#e2e8f0;border-radius:999px;overflow:hidden">' +
              '<div style="width:' + pct + '%;height:100%;background:#2563eb;border-radius:999px"></div>' +
            '</div>' +
            '<div style="font-size:10.5px;font-weight:600;color:#475569">หักแล้ว <strong style="color:#15803d">฿' + dedAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</strong> / ค้าง <strong style="color:#b91c1c">฿' + remAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</strong></div>' +
          '</div>';
      } else {
        statusHtml =
          '<div style="display:inline-flex;flex-direction:column;align-items:center;gap:4px;min-width:140px">' +
            '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:#f1f5f9;color:#475569">' +
              '<i class="fa-regular fa-clock"></i> รอหักงวดแรก (0/' + totalInst + ' งวด)' +
            '</span>' +
            '<div style="width:100%;height:5px;background:#e2e8f0;border-radius:999px;overflow:hidden">' +
              '<div style="width:0%;height:100%;background:#2563eb;border-radius:999px"></div>' +
            '</div>' +
            '<div style="font-size:10.5px;font-weight:600;color:#64748b">ค้างหัก ฿' + remAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</div>' +
          '</div>';
      }
    } else {
      statusHtml =
        '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;background:' + st.bg + ';color:' + st.color + '">' +
          '<i class="fa-solid ' + st.icon + '"></i> ' + st.label +
        '</span>';
    }

    var totalAmt = Number(i.total_incident_amount) || 0;
    var periodSliceAmt = 0;
    if (periodFilter && periodFilter !== 'ALL' && Array.isArray(i.schedules)) {
      periodSliceAmt = i.schedules.reduce(function(sum, s) {
        return sum + (s.target_period === periodFilter ? (Number(s.amount ?? s.deduction_amount) || 0) : 0);
      }, 0);
    }
    return (
      '<tr style="border-bottom:1px solid #e2e8f0;transition:background 0.2s">' +
        '<td style="padding:10px 12px;vertical-align:middle">' +
          '<div style="font-family:monospace;font-weight:800;color:#0f172a;font-size:12px;white-space:nowrap">' + esc(i.incident_code || '#' + i.id) + '</div>' +
          '<div style="font-size:11px;color:#64748b;margin-top:2px">' + esc(i.incident_date) + '</div>' +
          '<div style="font-size:10.5px;color:#94a3b8">' + esc(i.branch_name || i.branch_id) + '</div>' +
        '</td>' +
        '<td style="padding:10px 12px;vertical-align:middle">' +
          '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px">' +
            '<span style="font-size:10.5px;font-weight:700;color:' + cat.color + ';background:' + cat.bg + ';border:1px solid ' + cat.border + ';padding:1px 7px;border-radius:999px;white-space:nowrap">' + cat.label + '</span>' +
            '<span style="font-weight:700;color:#0f172a;font-size:13px">' + esc(i.title) + '</span>' +
          '</div>' +
          (i.description ? '<div style="font-size:11.5px;color:#64748b;margin-top:2px;line-height:1.4">' + esc(i.description) + '</div>' : '') +
          (hasPhoto ? '<button type="button" onclick="openIncidentPhotoLightbox(\'inc_' + i.id + '\', \'' + esc((i.incident_code || '').replace(/'/g, '')) + '\', ' + i.id + ')" style="background:#eff6ff;border:1px solid #bfdbfe;padding:2px 8px;border-radius:6px;cursor:pointer;font-size:11px;color:#0284c7;font-weight:700;display:inline-flex;align-items:center;gap:4px;margin-top:4px;white-space:nowrap"><i class="fa-solid fa-camera"></i> ดูรูปหลักฐาน</button>' : '') +
        '</td>' +
        '<td style="padding:10px 12px;vertical-align:middle;text-align:right;white-space:nowrap">' +
          '<div style="font-family:monospace;font-weight:800;color:#dc2626;font-size:13px">฿' + netAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</div>' +
          '<div style="display:flex;align-items:center;justify-content:flex-end;gap:4px;margin-top:3px">' +
            '<span style="font-weight:700;font-size:10.5px;color:#4338ca;background:#eef2ff;padding:1px 6px;border-radius:999px;border:1px solid #c7d2fe">' + instCount + ' งวด</span>' +
            (compAmt > 0 ? '<span style="font-size:10.5px;font-weight:700;color:#059669">บ.ช่วย ฿' + compAmt.toLocaleString('th-TH', { maximumFractionDigits: 0 }) + '</span>' : (totalAmt !== netAmt ? '<span style="font-size:10.5px;color:#64748b">รวม ฿' + totalAmt.toLocaleString('th-TH', { maximumFractionDigits: 0 }) + '</span>' : '')) +
          '</div>' +
          (periodSliceAmt > 0 ? '<div style="font-size:10.5px;color:#1d4ed8;font-weight:700;margin-top:2px">งวดนี้ ฿' + periodSliceAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</div>' : '') +
        '</td>' +
        '<td style="padding:10px 12px;vertical-align:middle">' +
          '<div style="font-size:11px;color:#64748b;margin-bottom:4px">' + empCount + ' ท่าน • คนละ <strong style="color:#0f172a;font-family:monospace">฿' + perPerson.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</strong></div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:4px">' + staffListHtml + '</div>' +
        '</td>' +
        '<td style="padding:10px 10px;vertical-align:middle;text-align:center;white-space:nowrap">' +
          statusHtml +
        '</td>' +
        '<td style="padding:10px 10px;vertical-align:middle;text-align:center">' +
          '<div style="display:inline-flex;flex-wrap:wrap;justify-content:center;gap:4px">' +
            (((i.category === 'SALARY_ADVANCE' || i.category === 'STAFF_LOAN') && canViewIncidents()) ? (
              '<button type="button" class="btn btn-xs" onclick="openIncidentDocument(' + i.id + ')" title="' + (i.category === 'SALARY_ADVANCE' ? 'พิมพ์ใบขอเบิกเงินล่วงหน้า (A4)' : 'พิมพ์สัญญากู้ยืมเงิน (A4)') + '" style="background:' + (i.category === 'SALARY_ADVANCE' ? '#ecfdf5;color:#059669;border:1px solid #a7f3d0' : '#eef2ff;color:#4f46e5;border:1px solid #c7d2fe') + ';font-weight:700">' +
                '<i class="fa-solid fa-print"></i> ' + (i.category === 'SALARY_ADVANCE' ? 'ใบเบิก' : 'สัญญากู้') +
              '</button>'
            ) : '') +
            '<button type="button" class="btn btn-xs ' + ((i.status === 'PENDING' && canApproveIncidents()) ? 'btn-primary' : 'btn-outline') + '" onclick="openReviewIncidentModal(' + i.id + ')" title="' + (canApproveIncidents() ? 'ตรวจสอบรายละเอียดและอนุมัติ' : 'ดูรายละเอียด') + '">' +
              '<i class="fa-solid fa-magnifying-glass"></i> ' + ((i.status === 'PENDING' && canApproveIncidents()) ? 'อนุมัติ' : 'ดูข้อมูล') +
            '</button>' +
            (((i.status === 'APPROVED') ? canApproveIncidents() : canEditIncidents()) ? (
              '<button type="button" class="btn btn-xs btn-slate" onclick="openCreateIncidentModal(' + i.id + ')" title="แก้ไขรายการ">' +
                '<i class="fa-solid fa-pen-to-square"></i>' +
              '</button>'
            ) : '') +
            (canApproveIncidents() ? (
              '<button type="button" class="btn btn-xs btn-danger" onclick="deleteIncidentAction(' + i.id + ')" title="ลบรายการ">' +
                '<i class="fa-solid fa-trash"></i>' +
              '</button>'
            ) : '') +
          '</div>' +
        '</td>' +
      '</tr>'
    );
  }).join('');
}

function exportIncidentsCsv() {
  if (!canExportIncidentsCsv()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire('สิทธิ์ไม่เพียงพอ', 'บัญชีของคุณไม่ได้รับสิทธิ์ส่งออกไฟล์ CSV', 'warning');
    }
    return;
  }
  var filterRes = getFilteredIncidentsData(cachedIncidents);
  var rows = filterRes.finalList;
  if (!rows || rows.length === 0) {
    if (typeof Swal !== 'undefined') {
      Swal.fire('ไม่มีข้อมูลสำหรับส่งออก', 'ไม่พบรายการตามเงื่อนไขที่เลือกในตาราง', 'info');
    }
    return;
  }

  var csvEscape = function(val) {
    var s = String(val === null || val === undefined ? '' : val);
    return '"' + s.replace(/"/g, '""') + '"';
  };

  var headers = [
    'รหัสรายการ', 'วันที่เกิดเหตุ', 'สาขา', 'ประเภท', 'หัวข้อเรื่อง', 'รายละเอียด',
    'ยอดความเสียหายรวม', 'บริษัทช่วยรับผิดชอบ', 'สุทธิพนักงานรับผิดชอบ',
    'จำนวนงวด', 'พนักงานผู้รับผิดชอบ', 'สถานะ', 'หักแล้ว', 'ค้างหักคงเหลือ', 'งวดที่หัก'
  ];

  var lines = [headers.map(csvEscape).join(',')];
  rows.forEach(function(i) {
    var meta = INCIDENT_CATEGORY_META[i.category];
    var catLabel = meta ? meta.shortLabel : (i.category || '');
    var instCount = (i.schedules && i.schedules[0] && i.schedules[0].total_installments) || 1;
    var periodSet = [];
    (i.schedules || []).forEach(function(s) {
      if (s.target_period && periodSet.indexOf(s.target_period) === -1) periodSet.push(s.target_period);
    });
    var statusLabel = i.status === 'APPROVED' ? 'อนุมัติแล้ว' : (i.status === 'REJECTED' ? 'ปฏิเสธ' : 'รออนุมัติ');
    lines.push([
      i.incident_code || '#' + i.id,
      i.incident_date || '',
      i.branch_name || i.branch_id || '',
      catLabel,
      i.title || '',
      i.description || '',
      (Number(i.total_incident_amount) || 0).toFixed(2),
      (Number(i.company_absorbed_amount) || 0).toFixed(2),
      (Number(i.net_employee_amount) || 0).toFixed(2),
      instCount,
      i.involvedEmployeesText || '',
      statusLabel,
      (Number(i.deductedAmount) || 0).toFixed(2),
      (Number(i.remainingAmount) || 0).toFixed(2),
      periodSet.join(' / ')
    ].map(csvEscape).join(','));
  });

  var csvContent = '\uFEFF' + lines.join('\r\n');
  var blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'ptn_incidents_' + new Date().toISOString().substring(0, 10) + '.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}
window.exportIncidentsCsv = exportIncidentsCsv;

// ==============================================================================
// 2. CREATE / EDIT INCIDENT MODAL (BY ADMIN / HR)
// ==============================================================================
function matchesAdminIncStaffSearch(emp, query) {
  if (!query) return true;
  var id = String(emp.empId || emp.emp_id || '').toLowerCase();
  var name = String(emp.fullName || emp.name || emp.full_name || '').toLowerCase();
  var nick = String(emp.nickname || '').toLowerCase();
  var dept = String(emp.department || '').toLowerCase();
  return id.indexOf(query) !== -1 || name.indexOf(query) !== -1 || nick.indexOf(query) !== -1 || dept.indexOf(query) !== -1;
}

function syncAdminIncSelectedTags() {
  var tagsEl = document.getElementById('adminIncStaffSelectedTags');
  if (!tagsEl) return;

  if (!adminIncSelectedEmpIds || adminIncSelectedEmpIds.size === 0) {
    tagsEl.style.display = 'none';
    tagsEl.innerHTML = '';
    return;
  }

  var employees = Array.isArray(State.employees) ? State.employees : [];
  var html = Array.from(adminIncSelectedEmpIds).map(function(empId) {
    var emp = employees.find(function(e) { return String(e.empId || e.emp_id || '') === empId; });
    var empName = emp ? (emp.fullName || emp.name || emp.full_name || empId) : empId;
    var nick = emp && emp.nickname ? ' (' + emp.nickname + ')' : '';
    var isRes = emp && String(emp.status || '').trim().toUpperCase() === 'RESIGNED';
    var pillStyle = isRes
      ? 'background:#fee2e2;color:#991b1b;border:1px solid #fecaca;'
      : 'background:#ffffff;color:#1e40af;border:1px solid #93c5fd;';
    var resTag = isRes ? ' <span style="font-size:10px;opacity:0.85">[พ้นสภาพ]</span>' : '';
    return (
      '<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:999px;font-size:11.5px;font-weight:700;' + pillStyle + '">' +
        '<span>[' + esc(empId) + '] ' + esc(empName + nick) + resTag + '</span>' +
        (adminIncIsApprovedLocked ? '' : (
          '<button type="button" data-emp-id="' + esc(empId) + '" onclick="removeAdminIncSelectedEmp(this.getAttribute(\'data-emp-id\'))" title="นำออก" style="border:none;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:12px;line-height:1;opacity:0.75">' +
            '<i class="fa-solid fa-xmark"></i>' +
          '</button>'
        )) +
      '</span>'
    );
  }).join('');

  tagsEl.innerHTML = html;
  tagsEl.style.display = 'flex';
}

function toggleAdminIncEmp(empId, isChecked) {
  var key = String(empId || '');
  if (!key) return;
  if (isChecked) {
    adminIncSelectedEmpIds.add(key);
  } else {
    adminIncSelectedEmpIds.delete(key);
  }
  syncAdminIncSelectedTags();
  updateAdminIncLiveSplit();
}
window.toggleAdminIncEmp = toggleAdminIncEmp;

function removeAdminIncSelectedEmp(empId) {
  var key = String(empId || '');
  adminIncSelectedEmpIds.delete(key);
  document.querySelectorAll('input[name="adminIncEmpCheckbox"]').forEach(function(cb) {
    if (String(cb.value) === key) cb.checked = false;
  });
  syncAdminIncSelectedTags();
  updateAdminIncLiveSplit();
}
window.removeAdminIncSelectedEmp = removeAdminIncSelectedEmp;

function onAdminIncStaffSearchInput() {
  var searchEl = document.getElementById('adminIncStaffSearch');
  var clearBtn = document.getElementById('adminIncStaffSearchClear');
  if (clearBtn) {
    clearBtn.style.display = (searchEl && searchEl.value) ? 'flex' : 'none';
  }
  renderAdminIncStaffChecklist();
}
window.onAdminIncStaffSearchInput = onAdminIncStaffSearchInput;

function clearAdminIncStaffSearch() {
  var searchEl = document.getElementById('adminIncStaffSearch');
  var clearBtn = document.getElementById('adminIncStaffSearchClear');
  if (searchEl) {
    searchEl.value = '';
    searchEl.focus();
  }
  if (clearBtn) clearBtn.style.display = 'none';
  renderAdminIncStaffChecklist();
}
window.clearAdminIncStaffSearch = clearAdminIncStaffSearch;

function renderAdminIncStaffChecklist(checkedIds) {
  var staffContainer = document.getElementById('adminIncStaffChecklist');
  if (!staffContainer || !Array.isArray(State.employees)) return;

  var showResigned = Boolean(document.getElementById('adminIncShowResignedStaff') && document.getElementById('adminIncShowResignedStaff').checked);
  var searchEl = document.getElementById('adminIncStaffSearch');
  var query = String((searchEl && searchEl.value) || '').trim().toLowerCase();
  var clearBtn = document.getElementById('adminIncStaffSearchClear');
  if (clearBtn) {
    clearBtn.style.display = (searchEl && searchEl.value) ? 'flex' : 'none';
  }

  if (checkedIds) {
    adminIncSelectedEmpIds = new Set(Array.from(checkedIds).map(function(id) { return String(id); }));
  }

  var sorted = State.employees.slice().sort(function(a, b) {
    return (a.fullName || a.name || '').localeCompare(b.fullName || b.name || '', 'th');
  });

  var hiddenResignedMatches = 0;
  var filtered = sorted.filter(function(emp) {
    if (!matchesAdminIncStaffSearch(emp, query)) return false;
    var empIdStr = String(emp.empId || emp.emp_id || '');
    var isRes = String(emp.status || '').trim().toUpperCase() === 'RESIGNED';
    if (showResigned || !isRes) return true;
    if (!query && adminIncSelectedEmpIds.has(empIdStr)) return true;
    hiddenResignedMatches++;
    return false;
  });

  if (filtered.length === 0) {
    var emptyHint = '';
    if (query && !showResigned && hiddenResignedMatches > 0) {
      emptyHint = '<div style="margin-top:4px;font-size:11px;color:#b45309">พบพนักงานที่พ้นสภาพ ' + hiddenResignedMatches + ' คน — ติ๊ก "แสดงพนักงานที่พ้นสภาพ" เพื่อค้นหา</div>';
    }
    staffContainer.innerHTML =
      '<div style="padding:14px 10px;text-align:center;color:#64748b;font-size:12px">' +
        '<div>' + (query ? 'ไม่พบพนักงานที่ตรงกับคำค้นหา "' + esc(searchEl.value.trim()) + '"' : 'ไม่มีรายชื่อพนักงาน') + '</div>' +
        emptyHint +
      '</div>';
    syncAdminIncSelectedTags();
    return;
  }

  staffContainer.innerHTML = filtered.map(function(emp) {
    var empIdStr = String(emp.empId || emp.emp_id || '');
    var empName = emp.fullName || emp.name || emp.full_name || empIdStr;
    var nick = emp.nickname ? ' (' + emp.nickname + ')' : '';
    var isRes = String(emp.status || '').trim().toUpperCase() === 'RESIGNED';
    var resBadge = isRes ? ' <span style="background:#fee2e2;color:#991b1b;font-size:10px;padding:1px 6px;border-radius:4px;font-weight:700;border:1px solid #fecaca;margin-left:2px">พ้นสภาพ</span>' : '';
    var isChecked = adminIncSelectedEmpIds.has(empIdStr);
    return (
      '<label style="display:flex;align-items:center;gap:8px;padding:6px 10px;' + (isRes ? 'background:#fff1f2;' : 'background:#f8fafc;') + 'border:1px solid #e2e8f0;border-radius:8px;cursor:' + (adminIncIsApprovedLocked ? 'not-allowed' : 'pointer') + ';font-size:12px;font-weight:600' + (adminIncIsApprovedLocked ? ';opacity:0.78' : '') + '">' +
        '<input type="checkbox" name="adminIncEmpCheckbox" value="' + esc(empIdStr) + '" onchange="toggleAdminIncEmp(this.value, this.checked)"' + (isChecked ? ' checked' : '') + (adminIncIsApprovedLocked ? ' disabled' : '') + ' style="width:16px;height:16px">' +
        '<span>[' + esc(empIdStr) + '] ' + esc(empName + nick) + resBadge + ' - <span style="color:#64748b">' + esc(emp.department || '-') + '</span></span>' +
      '</label>'
    );
  }).join('');

  syncAdminIncSelectedTags();
}
window.renderAdminIncStaffChecklist = renderAdminIncStaffChecklist;

function setAdminIncApprovedLockState(isLocked) {
  adminIncIsApprovedLocked = Boolean(isLocked);
  var banner = document.getElementById('adminIncApprovedLockBanner');
  if (banner) banner.style.display = adminIncIsApprovedLocked ? 'flex' : 'none';

  ['adminIncTotalAmount', 'adminIncCompanyAbsorbed', 'adminIncStaffSearch'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) {
      el.disabled = adminIncIsApprovedLocked;
      el.style.background = adminIncIsApprovedLocked ? '#f1f5f9' : '#fff';
    }
  });
  var showResEl = document.getElementById('adminIncShowResignedStaff');
  if (showResEl) showResEl.disabled = adminIncIsApprovedLocked;
  var clearSearchEl = document.getElementById('adminIncStaffSearchClear');
  if (clearSearchEl) clearSearchEl.disabled = adminIncIsApprovedLocked;
}

function syncAdminIncPhotoPreview(url, isLoadingExisting) {
  var wrap = document.getElementById('adminIncPhotoPreviewWrap');
  var img = document.getElementById('adminIncPhotoPreviewImg');
  var loadingNote = document.getElementById('adminIncPhotoLoadingNote');
  if (!wrap || !img) return;

  var cleanUrl = String(url || '').trim();
  if (cleanUrl) {
    img.src = cleanUrl;
    img.style.display = 'block';
    if (loadingNote) loadingNote.style.display = 'none';
    wrap.style.display = 'flex';
  } else if (isLoadingExisting && !adminIncClearPhotoFlag) {
    img.src = '';
    img.style.display = 'none';
    if (loadingNote) loadingNote.style.display = 'block';
    wrap.style.display = 'flex';
  } else {
    img.src = '';
    img.style.display = 'none';
    if (loadingNote) loadingNote.style.display = 'none';
    wrap.style.display = 'none';
  }
}

function onAdminIncPhotoUrlInput() {
  var url = String(document.getElementById('adminIncPhotoUrl')?.value || '').trim();
  if (url) {
    adminIncClearPhotoFlag = false;
    syncAdminIncPhotoPreview(url, false);
  } else {
    syncAdminIncPhotoPreview('', false);
  }
}
window.onAdminIncPhotoUrlInput = onAdminIncPhotoUrlInput;

function clearAdminIncPhoto() {
  adminIncClearPhotoFlag = true;
  var urlEl = document.getElementById('adminIncPhotoUrl');
  if (urlEl) urlEl.value = '';
  var fileEl = document.getElementById('adminIncPhotoFileInput');
  if (fileEl) fileEl.value = '';
  syncAdminIncPhotoPreview('', false);
}
window.clearAdminIncPhoto = clearAdminIncPhoto;

function openCreateIncidentModal(existingId) {
  existingId = existingId || null;
  var existing = existingId ? cachedIncidents.find(function(i) { return i.id === existingId; }) : null;
  var needApprovePerm = Boolean(existing && existing.status === 'APPROVED');
  if (needApprovePerm ? !canApproveIncidents() : !canEditIncidents()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire('สิทธิ์ไม่เพียงพอ', needApprovePerm ? 'เฉพาะผู้มีสิทธิ์อนุมัติเท่านั้นที่แก้ไขรายการที่อนุมัติแล้วได้' : 'บัญชีของคุณไม่ได้รับสิทธิ์บันทึกหรือแก้ไขรายการค่าเสียหาย', 'warning');
    }
    return;
  }

  activeCreatingIncidentId = existingId;
  adminIncClearPhotoFlag = false;
  var fileEl = document.getElementById('adminIncPhotoFileInput');
  if (fileEl) fileEl.value = '';

  var modal = document.getElementById('modalCreateIncident');
  var titleEl = document.getElementById('modalCreateIncidentTitle');
  if (titleEl) titleEl.textContent = existingId ? 'แก้ไขรายการความเสียหาย' : 'บันทึกเหตุการณ์ความเสียหายใหม่';

  var searchEl = document.getElementById('adminIncStaffSearch');
  if (searchEl) searchEl.value = '';
  var clearBtn = document.getElementById('adminIncStaffSearchClear');
  if (clearBtn) clearBtn.style.display = 'none';

  // Populate branch select
  var branchSelect = document.getElementById('adminIncBranch');
  if (branchSelect && Array.isArray(State.branches) && State.branches.length > 0) {
    branchSelect.innerHTML = State.branches.map(function(b) {
      return '<option value="' + (b.branch_id || b.branchId) + '">' + (b.branch_name || b.name || b.branch_id) + '</option>';
    }).join('');
  }

  // Populate staff checklist
  var involvedIds = new Set();
  if (existing) {
    involvedIds = new Set((existing.schedules || []).map(function(s) { return String(s.emp_id); }));
    var hasResignedInvolved = (existing.schedules || []).some(function(s) {
      var empObj = (State.employees || []).find(function(e) { return (e.empId || e.emp_id) === s.emp_id; });
      return (s.emp_status === 'Resigned' || s.emp_status === 'RESIGNED') || (empObj && String(empObj.status || '').trim().toUpperCase() === 'RESIGNED');
    });
    var checkRes = document.getElementById('adminIncShowResignedStaff');
    if (checkRes) checkRes.checked = Boolean(hasResignedInvolved);
  } else {
    var checkRes = document.getElementById('adminIncShowResignedStaff');
    if (checkRes) checkRes.checked = false;
  }

  setAdminIncApprovedLockState(Boolean(existing && existing.status === 'APPROVED'));
  renderAdminIncStaffChecklist(involvedIds);

  // Fill default values or existing values
  if (existing) {
    document.getElementById('adminIncDate').value = existing.incident_date;
    document.getElementById('adminIncBranch').value = existing.branch_id;
    document.getElementById('adminIncCategory').value = existing.category;
    document.getElementById('adminIncTitle').value = existing.title;
    document.getElementById('adminIncTotalAmount').value = existing.total_incident_amount;
    document.getElementById('adminIncCompanyAbsorbed').value = existing.company_absorbed_amount || 0;
    document.getElementById('adminIncDescription').value = existing.description || '';
    var cachedPhoto = existing.evidence_photo_url || incidentPhotoRegistry['inc_' + existing.id] || '';
    document.getElementById('adminIncPhotoUrl').value = cachedPhoto;
    if (cachedPhoto) {
      syncAdminIncPhotoPreview(cachedPhoto, false);
    } else if (existing.has_evidence_photo) {
      syncAdminIncPhotoPreview('', true);
      callApi('getIncidentPhoto', { id: existing.id }).then(function(r) {
        if (r && r.success && r.evidence_photo_url) {
          existing.evidence_photo_url = r.evidence_photo_url;
          incidentPhotoRegistry['inc_' + existing.id] = r.evidence_photo_url;
          if (activeCreatingIncidentId === existing.id && !adminIncClearPhotoFlag) {
            var photoInput = document.getElementById('adminIncPhotoUrl');
            if (photoInput && !photoInput.value) photoInput.value = r.evidence_photo_url;
            syncAdminIncPhotoPreview(photoInput ? photoInput.value : r.evidence_photo_url, false);
          }
        } else if (activeCreatingIncidentId === existing.id) {
          syncAdminIncPhotoPreview('', false);
        }
      }).catch(function() {
        if (activeCreatingIncidentId === existing.id) syncAdminIncPhotoPreview('', false);
      });
    } else {
      syncAdminIncPhotoPreview('', false);
    }
  } else {
    document.getElementById('adminIncDate').value = new Date().toISOString().substring(0, 10);
    document.getElementById('adminIncCategory').value = 'CASH_SHORT';
    document.getElementById('adminIncTitle').value = '';
    document.getElementById('adminIncTotalAmount').value = '';
    document.getElementById('adminIncCompanyAbsorbed').value = '0';
    document.getElementById('adminIncDescription').value = '';
    document.getElementById('adminIncPhotoUrl').value = '';
    syncAdminIncPhotoPreview('', false);
  }

  updateAdminIncLiveSplit();

  if (typeof openModal === 'function') {
    openModal('modalCreateIncident');
  } else {
    modal?.classList.add('active');
  }
}

function updateAdminIncLiveSplit() {
  var totalAmt = Math.max(0, parseFloat(document.getElementById('adminIncTotalAmount')?.value) || 0);
  var companyAmt = Math.max(0, parseFloat(document.getElementById('adminIncCompanyAbsorbed')?.value) || 0);
  var netAmt = Math.max(0, totalAmt - companyAmt);

  var netDisplay = document.getElementById('adminIncNetStaffDisplay');
  if (netDisplay) netDisplay.textContent = '฿' + netAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 });

  var count = adminIncSelectedEmpIds ? adminIncSelectedEmpIds.size : 0;

  var countBadge = document.getElementById('adminIncStaffSelectedCount');
  if (countBadge) countBadge.textContent = 'เลือก ' + count + ' คน';

  var perPersonDisplay = document.getElementById('adminIncPerPersonDisplay');
  if (perPersonDisplay) {
    if (count > 0 && netAmt > 0) {
      var perPerson = Math.round((netAmt / count) * 100) / 100;
      perPersonDisplay.textContent = 'คนละ ฿' + perPerson.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + ' (หาร ' + count + ' คน)';
    } else {
      perPersonDisplay.textContent = count === 0 ? 'กรุณาเลือกพนักงานผู้รับผิดชอบ' : '฿0.00';
    }
  }
}

async function handleAdminIncPhotoUpload(event) {
  var file = event.target.files?.[0];
  if (!file) return;

  var reader = new FileReader();
  reader.onload = function(e) {
    var img = new Image();
    img.onload = function() {
      var maxDim = 1200;
      var w = img.width;
      var h = img.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }
      var canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      var compressed = canvas.toDataURL('image/jpeg', 0.78);
      adminIncClearPhotoFlag = false;
      document.getElementById('adminIncPhotoUrl').value = compressed;
      syncAdminIncPhotoPreview(compressed, false);
      Swal.fire({ icon: 'success', title: 'อัปโหลดและย่อขนาดรูปสำเร็จ', timer: 1000, showConfirmButton: false });
    };
    img.onerror = function() {
      adminIncClearPhotoFlag = false;
      document.getElementById('adminIncPhotoUrl').value = e.target.result;
      syncAdminIncPhotoPreview(e.target.result, false);
      Swal.fire({ icon: 'success', title: 'อัปโหลดรูปสำเร็จ', timer: 1000, showConfirmButton: false });
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function submitAdminIncidentForm(event) {
  event.preventDefault();

  var date = document.getElementById('adminIncDate')?.value;
  var branch = document.getElementById('adminIncBranch')?.value;
  var category = document.getElementById('adminIncCategory')?.value;
  var title = document.getElementById('adminIncTitle')?.value.trim();
  var totalAmount = parseFloat(document.getElementById('adminIncTotalAmount')?.value) || 0;
  var companyAbsorbed = parseFloat(document.getElementById('adminIncCompanyAbsorbed')?.value) || 0;
  var description = document.getElementById('adminIncDescription')?.value.trim();
  var photoUrl = document.getElementById('adminIncPhotoUrl')?.value.trim();

  var involvedEmpIds = Array.from(adminIncSelectedEmpIds || []);

  if (!date || !title) {
    Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุวันที่และหัวข้อเรื่อง', 'warning');
    return;
  }
  if (!adminIncIsApprovedLocked) {
    if (totalAmount <= 0) {
      Swal.fire('ข้อมูลไม่ครบ', 'กรุณาระบุยอดความเสียหายที่มากกว่า 0', 'warning');
      return;
    }
    if (involvedEmpIds.length === 0) {
      Swal.fire('ข้อมูลไม่ครบ', 'กรุณาเลือกพนักงานผู้รับผิดชอบอย่างน้อย 1 คน', 'warning');
      return;
    }
  }

  try {
    var data = await callApi('saveIncident', {
      id: activeCreatingIncidentId,
      incidentDate: date,
      branchId: branch,
      category: category,
      title: title,
      description: description,
      totalIncidentAmount: totalAmount,
      companyAbsorbedAmount: companyAbsorbed,
      involvedEmpIds: involvedEmpIds,
      evidencePhotoUrl: photoUrl,
      clearPhoto: adminIncClearPhotoFlag,
      username: getIncidentActiveUser()
    });

    if (data && data.success) {
      if (activeCreatingIncidentId) {
        if (adminIncClearPhotoFlag) {
          delete incidentPhotoRegistry['inc_' + activeCreatingIncidentId];
        } else if (photoUrl) {
          incidentPhotoRegistry['inc_' + activeCreatingIncidentId] = photoUrl;
        }
      }
      Swal.fire('บันทึกสำเร็จ', data.message || 'บันทึกข้อมูลเรียบร้อยแล้ว', 'success');
      closeModal('modalCreateIncident');
      loadIncidents();
    } else {
      Swal.fire('บันทึกไม่สำเร็จ', (data && data.message) || 'เกิดข้อผิดพลาด', 'error');
    }
  } catch (err) {
    console.error('submitAdminIncidentForm error:', err);
    Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
  }
}

// ==============================================================================
// 3. REVIEW & APPROVE INCIDENT MODAL (INSTALLMENT & START PERIOD)
// ==============================================================================
function getThaiNextPeriodsList(startPeriodStr, count) {
  var months = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
  var month = 0;
  var yearBE = 2569;

  if (startPeriodStr) {
    for (var i = 0; i < months.length; i++) {
      if (startPeriodStr.includes(months[i])) {
        month = i;
        break;
      }
    }
    var num = startPeriodStr.match(/\d{4}/);
    if (num) yearBE = parseInt(num[0], 10);
  } else {
    var d = new Date();
    month = d.getMonth();
    yearBE = d.getFullYear() + 543;
  }

  var list = [];
  for (var c = 0; c < count; c++) {
    list.push(months[month] + ' ' + yearBE);
    month++;
    if (month >= 12) {
      month = 0;
      yearBE++;
    }
  }
  return list;
}

function openReviewIncidentModal(id) {
  if (!canViewIncidents()) {
    if (typeof Swal !== 'undefined') {
      Swal.fire('สิทธิ์ไม่เพียงพอ', 'บัญชีของคุณไม่ได้รับสิทธิ์ดูรายละเอียดค่าเสียหาย', 'warning');
    }
    return;
  }
  activeReviewingIncidentId = id;
  var inc = cachedIncidents.find(function(i) { return i.id === id; });
  if (!inc) return;

  // Set Details
  document.getElementById('revIncCode').textContent = inc.incident_code || '#' + inc.id;
  document.getElementById('revIncDate').textContent = inc.incident_date;
  document.getElementById('revIncBranch').textContent = inc.branch_name || inc.branch_id;
  document.getElementById('revIncTitle').textContent = inc.title;
  document.getElementById('revIncTotalAmount').textContent = '฿' + (Number(inc.total_incident_amount) || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 });
  document.getElementById('revIncReporter').textContent = inc.reporter_username || 'HR';

  var descEl = document.getElementById('revIncDescription');
  if (descEl) descEl.textContent = inc.description || 'ไม่มีรายละเอียดเพิ่มเติม';

  // Photo
  var photoWrap = document.getElementById('revIncPhotoWrapper');
  var photoImg = document.getElementById('revIncPhotoImg');
  var photoLink = document.getElementById('revIncPhotoLink');
  if (photoWrap && photoImg) {
    var cachedRevPhoto = inc.evidence_photo_url || incidentPhotoRegistry['rev_' + inc.id] || incidentPhotoRegistry['inc_' + inc.id] || '';
    if (cachedRevPhoto || inc.has_evidence_photo) {
      photoImg.style.cursor = 'pointer';
      if (photoLink) {
        photoLink.href = 'javascript:void(0)';
        photoLink.removeAttribute('target');
        photoLink.onclick = function(e) {
          e.preventDefault();
          openIncidentPhotoLightbox('rev_' + inc.id, inc.incident_code || inc.title, inc.id);
        };
      }
      if (cachedRevPhoto) {
        incidentPhotoRegistry['rev_' + inc.id] = cachedRevPhoto;
        photoImg.src = cachedRevPhoto;
      } else {
        photoImg.src = '';
        callApi('getIncidentPhoto', { id: inc.id }).then(function(r) {
          if (r && r.success && r.evidence_photo_url) {
            inc.evidence_photo_url = r.evidence_photo_url;
            incidentPhotoRegistry['rev_' + inc.id] = r.evidence_photo_url;
            incidentPhotoRegistry['inc_' + inc.id] = r.evidence_photo_url;
            if (activeReviewingIncidentId === inc.id) {
              photoImg.src = r.evidence_photo_url;
            }
          }
        }).catch(function() {});
      }
      photoWrap.style.display = 'block';
    } else {
      photoWrap.style.display = 'none';
    }
  }

  // Populate Start Period Select
  var periodSelect = document.getElementById('revIncStartPeriod');
  if (periodSelect) {
    var activePeriod = (inc.schedules && inc.schedules[0] && inc.schedules[0].target_period) || State.period || getThaiDefaultPeriodClient();
    var periods = getThaiNextPeriodsList(State.period || getThaiDefaultPeriodClient(), 12);
    if (activePeriod && periods.indexOf(activePeriod) === -1) {
      periods.unshift(activePeriod);
    }
    periodSelect.innerHTML = periods.map(function(p) {
      return '<option value="' + p + '">' + p + '</option>';
    }).join('');
    periodSelect.value = activePeriod;
  }

  // Pre-fill editable fields
  document.getElementById('revIncCompanyAbsorbed').value = inc.company_absorbed_amount || 0;
  
  // Installments count
  var existingInstallments = (inc.schedules && inc.schedules[0] && inc.schedules[0].total_installments) || 1;
  document.getElementById('revIncInstallments').value = String(existingInstallments);

  updateReviewSchedulePreview();

  // Show/hide approve & reject buttons according to status & permissions
  var canApp = canApproveIncidents();
  var revCompEl = document.getElementById('revIncCompanyAbsorbed');
  var revInstEl = document.getElementById('revIncInstallments');
  var revStartEl = document.getElementById('revIncStartPeriod');
  var lockPlanInputs = !canApp || inc.status === 'APPROVED';
  if (revCompEl) revCompEl.disabled = lockPlanInputs;
  if (revInstEl) revInstEl.disabled = lockPlanInputs;
  if (revStartEl) revStartEl.disabled = lockPlanInputs;
  document.querySelectorAll('.rev-inst-preset-btn').forEach(function(b) {
    b.disabled = lockPlanInputs;
    b.style.opacity = lockPlanInputs ? '0.5' : '1';
    b.style.cursor = lockPlanInputs ? 'not-allowed' : 'pointer';
  });

  var btnApprove = document.getElementById('btnRevApprove');
  var btnReject = document.getElementById('btnRevReject');
  if (!canApp) {
    if (btnApprove) btnApprove.style.display = 'none';
    if (btnReject) btnReject.style.display = 'none';
  } else if (inc.status === 'APPROVED') {
    if (btnApprove) btnApprove.style.display = 'none';
    if (btnReject) btnReject.style.display = 'inline-block';
  } else if (inc.status === 'REJECTED') {
    if (btnApprove) btnApprove.style.display = 'inline-block';
    if (btnReject) btnReject.style.display = 'none';
  } else {
    if (btnApprove) btnApprove.style.display = 'inline-block';
    if (btnReject) btnReject.style.display = 'inline-block';
  }

  if (typeof openModal === 'function') {
    openModal('modalReviewIncident');
  } else {
    document.getElementById('modalReviewIncident')?.classList.add('active');
  }
}

function setReviewInstallmentsCount(n) {
  var inp = document.getElementById('revIncInstallments');
  if (!inp || inp.disabled) return;
  inp.value = String(Math.min(60, Math.max(1, parseInt(n, 10) || 1)));
  updateReviewSchedulePreview();
}

function updateReviewSchedulePreview() {
  var inc = cachedIncidents.find(function(i) { return i.id === activeReviewingIncidentId; });
  if (!inc) return;

  var totalDamage = Number(inc.total_incident_amount) || 0;
  var companyAbsorbed = Math.max(0, parseFloat(document.getElementById('revIncCompanyAbsorbed')?.value) || 0);
  var netStaffTotal = Math.max(0, totalDamage - companyAbsorbed);
  var rawInstVal = parseInt(document.getElementById('revIncInstallments')?.value, 10);
  var installments = (isNaN(rawInstVal) || rawInstVal < 1) ? 1 : Math.min(60, rawInstVal);
  var startPeriod = document.getElementById('revIncStartPeriod')?.value;

  var netDisplay = document.getElementById('revIncNetStaffAmount');
  if (netDisplay) netDisplay.textContent = '฿' + netStaffTotal.toLocaleString('th-TH', { minimumFractionDigits: 2 });

  var involvedList = inc.involvedEmployeesList || [];
  var empCount = involvedList.length || inc.involvedEmpCount || 1;
  var perPersonTotal = Math.round((netStaffTotal / empCount) * 100) / 100;
  var perPersonPerInstallment = Math.round((perPersonTotal / installments) * 100) / 100;

  var summaryText = document.getElementById('revIncScheduleSummaryText');
  if (summaryText) {
    summaryText.innerHTML =
      'พนักงานผู้รับผิดชอบ <strong>' + empCount + ' ท่าน</strong> (คนละ <strong>฿' + perPersonTotal.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</strong>) ' +
      '• แบ่งผ่อนชำระ <strong>' + installments + ' งวด</strong> ตกคนละประมาณ <strong>฿' + perPersonPerInstallment.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + ' / งวด</strong>';
  }

  var tableContainer = document.getElementById('revIncSchedulePreviewTable');
  if (tableContainer) {
    if (inc.status === 'APPROVED' && inc.schedules && inc.schedules.length > 0) {
      var groupedInst = {};
      var instOrder = [];
      inc.schedules.forEach(function(s) {
        var k = String(s.installment_no || 1);
        if (!groupedInst[k]) {
          groupedInst[k] = {
            installment_no: s.installment_no || 1,
            total_installments: s.total_installments || inc.totalInstallmentCount || 1,
            target_period: s.target_period,
            rows: []
          };
          instOrder.push(k);
        }
        groupedInst[k].rows.push(s);
      });
      instOrder.sort(function(a, b) { return Number(a) - Number(b); });

      tableContainer.innerHTML =
        '<table style="width:100%;border-collapse:collapse;font-size:11.5px">' +
          '<thead>' +
            '<tr style="background:#f1f5f9;color:#475569;text-align:left">' +
              '<th style="padding:6px 10px">งวดที่</th>' +
              '<th style="padding:6px 10px">งวดเงินเดือนเป้าหมาย</th>' +
              '<th style="padding:6px 10px;text-align:right">ยอดหักต่อคน</th>' +
              '<th style="padding:6px 10px;text-align:right">ยอดหักรวม (' + empCount + ' คน)</th>' +
              '<th style="padding:6px 10px;text-align:center">สถานะการหัก</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' +
            instOrder.map(function(k) {
              var g = groupedInst[k];
              var totalGroupAmt = g.rows.reduce(function(sum, r) { return sum + (Number(r.amount ?? r.deduction_amount) || 0); }, 0);
              var perEmpAmt = g.rows.length > 0 ? (totalGroupAmt / g.rows.length) : 0;
              var allDeducted = g.rows.length > 0 && g.rows.every(function(r) { return !!r.is_deducted; });
              var badgeHtml = allDeducted
                ? '<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:700;background:#dcfce7;color:#15803d">✅ หักแล้ว (ปิดงวด)</span>'
                : '<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:700;background:#fef3c7;color:#b45309">⏳ รอหัก</span>';

              return (
                '<tr style="border-bottom:1px solid #e2e8f0">' +
                  '<td style="padding:6px 10px;font-weight:700">' + g.installment_no + ' / ' + g.total_installments + '</td>' +
                  '<td style="padding:6px 10px;font-weight:600;color:#1e3a8a"><i class="fa-solid fa-calendar-days" style="margin-right:4px"></i> ' + esc(g.target_period) + '</td>' +
                  '<td style="padding:6px 10px;text-align:right;font-family:monospace;font-weight:700;color:#dc2626">฿' + perEmpAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</td>' +
                  '<td style="padding:6px 10px;text-align:right;font-family:monospace;font-weight:800;color:#b91c1c">฿' + totalGroupAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</td>' +
                  '<td style="padding:6px 10px;text-align:center;white-space:nowrap">' + badgeHtml + '</td>' +
                '</tr>'
              );
            }).join('') +
          '</tbody>' +
        '</table>';
      return;
    }

    // Generate period lines preview (matching backend satang rounding per installment)
    var futurePeriods = getThaiNextPeriodsList(startPeriod, installments);
    var basePerEmpInst = Math.floor((perPersonTotal / installments) * 100) / 100;
    var remPerEmp = perPersonTotal;
    tableContainer.innerHTML =
      '<table style="width:100%;border-collapse:collapse;font-size:11.5px">' +
        '<thead>' +
          '<tr style="background:#f1f5f9;color:#475569;text-align:left">' +
            '<th style="padding:6px 10px">งวดที่</th>' +
            '<th style="padding:6px 10px">งวดเงินเดือนเป้าหมาย</th>' +
            '<th style="padding:6px 10px;text-align:right">ยอดหักต่อคน</th>' +
            '<th style="padding:6px 10px;text-align:right">ยอดหักรวม (' + empCount + ' คน)</th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' +
          futurePeriods.map(function(p, idx) {
            var amtPerPerson = (idx === installments - 1) ? (Math.round(remPerEmp * 100) / 100) : basePerEmpInst;
            remPerEmp = Math.round((remPerEmp - amtPerPerson) * 100) / 100;
            var totalRowAmt = Math.round(amtPerPerson * empCount * 100) / 100;
            return (
              '<tr style="border-bottom:1px solid #e2e8f0">' +
                '<td style="padding:6px 10px;font-weight:700">' + (idx + 1) + ' / ' + installments + '</td>' +
                '<td style="padding:6px 10px;font-weight:600;color:#1e3a8a"><i class="fa-solid fa-calendar-days" style="margin-right:4px"></i> ' + p + '</td>' +
                '<td style="padding:6px 10px;text-align:right;font-family:monospace;font-weight:700;color:#dc2626">฿' + amtPerPerson.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</td>' +
                '<td style="padding:6px 10px;text-align:right;font-family:monospace;font-weight:800;color:#b91c1c">฿' + totalRowAmt.toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</td>' +
              '</tr>'
            );
          }).join('') +
        '</tbody>' +
      '</table>';
  }
}

async function approveIncidentAction() {
  if (!activeReviewingIncidentId) return;
  if (!canApproveIncidents()) {
    Swal.fire('สิทธิ์ไม่เพียงพอ', 'บัญชีของคุณไม่ได้รับสิทธิ์อนุมัติรายการหักเงิน', 'warning');
    return;
  }

  var inc = cachedIncidents.find(function(i) { return i.id === activeReviewingIncidentId; });
  var companyAbsorbed = Math.max(0, parseFloat(document.getElementById('revIncCompanyAbsorbed')?.value) || 0);
  var rawInst = parseInt(document.getElementById('revIncInstallments')?.value, 10);
  if (!rawInst || rawInst < 1 || rawInst > 60) {
    Swal.fire('จำนวนงวดไม่ถูกต้อง', 'กรุณาระบุจำนวนงวดผ่อนชำระระหว่าง 1 ถึง 60 งวด', 'warning');
    return;
  }
  var installments = rawInst;
  var startPeriod = document.getElementById('revIncStartPeriod')?.value;

  var confirmRes = await Swal.fire({
    title: 'ยืนยันอนุมัติรายการหักเงิน?',
    html:
      '<div style="text-align:left;font-size:12px;line-height:1.6;background:#f8fafc;padding:12px;border-radius:10px;border:1px solid #e2e8f0">' +
        '<div><strong>รายการ:</strong> ' + (inc ? inc.title : '') + '</div>' +
        '<div><strong>บ. ช่วยรับผิดชอบ:</strong> ฿' + companyAbsorbed.toLocaleString() + '</div>' +
        '<div><strong>แบ่งผ่อนชำระ:</strong> ' + installments + ' งวด</div>' +
        '<div><strong>เริ่มหักงวดแรก:</strong> <span style="color:#1d4ed8;font-weight:700">' + startPeriod + '</span></div>' +
        '<div style="color:#059669;margin-top:6px"><i class="fa-solid fa-bell"></i> ระบบจะส่ง Web Push แจ้งเตือนไปยังพนักงาน และนำยอดไปรวมใน <strong>"หักอื่นๆ"</strong> ประจำงวดอัตโนมัติ</div>' +
      '</div>',
    icon: 'question',
    showCancelButton: true,
    confirmButtonText: '✅ อนุมัติและบันทึกตารางงวด',
    cancelButtonText: 'ยกเลิก',
    confirmButtonColor: '#059669'
  });

  if (!confirmRes.isConfirmed) return;

  try {
    var data = await callApi('approveIncident', {
      id: activeReviewingIncidentId,
      companyAbsorbedAmount: companyAbsorbed,
      installments: installments,
      startPeriod: startPeriod,
      username: getIncidentActiveUser()
    });

    if (data && data.success) {
      await Swal.fire('อนุมัติเรียบร้อยแล้ว', data.message || 'บันทึกตารางการหักเงินเรียบร้อยแล้ว', 'success');
      closeModal('modalReviewIncident');
      loadIncidents();
      // Reload payroll table if startPeriod matches current period
      if (startPeriod === State.period && typeof loadAppData === 'function') {
        loadAppData();
      }
    } else {
      Swal.fire('เกิดข้อผิดพลาด', (data && data.message) || 'ไม่สามารถอนุมัติได้', 'error');
    }
  } catch (err) {
    console.error('approveIncidentAction error:', err);
    Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
  }
}

async function rejectIncidentAction() {
  if (!activeReviewingIncidentId) return;
  if (!canApproveIncidents()) {
    Swal.fire('สิทธิ์ไม่เพียงพอ', 'บัญชีของคุณไม่ได้รับสิทธิ์ปฏิเสธรายการหักเงิน', 'warning');
    return;
  }

  var confirmRes = await Swal.fire({
    title: 'ยืนยันปฏิเสธ / ยกเลิกรายการนี้?',
    text: 'ยอดหักเงินที่กำหนดไว้ในตารางจะถูกยกเลิกทั้งหมด',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: 'ปฏิเสธรายการ',
    cancelButtonText: 'ยกเลิก',
    confirmButtonColor: '#dc2626'
  });

  if (!confirmRes.isConfirmed) return;

  try {
    var data = await callApi('rejectIncident', {
      id: activeReviewingIncidentId,
      username: getIncidentActiveUser()
    });

    if (data && data.success) {
      Swal.fire('ปฏิเสธรายการเรียบร้อย', data.message || 'ยกเลิกรายการเรียบร้อยแล้ว', 'success');
      closeModal('modalReviewIncident');
      loadIncidents();
      if (typeof loadAppData === 'function') loadAppData();
    } else {
      Swal.fire('เกิดข้อผิดพลาด', (data && data.message) || 'ไม่สามารถทำรายการได้', 'error');
    }
  } catch (err) {
    console.error('rejectIncidentAction error:', err);
    Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
  }
}

async function deleteIncidentAction(id) {
  if (!canApproveIncidents()) {
    Swal.fire('สิทธิ์ไม่เพียงพอ', 'บัญชีของคุณไม่ได้รับสิทธิ์ลบรายการความเสียหาย', 'warning');
    return;
  }
  var confirmRes = await Swal.fire({
    title: 'ยืนยันลบรายการความเสียหายนี้?',
    text: 'ข้อมูลเหตุการณ์และตารางการหักเงินทั้งหมดจะถูกลบถาวร',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonText: 'ลบถาวร',
    cancelButtonText: 'ยกเลิก',
    confirmButtonColor: '#dc2626'
  });

  if (!confirmRes.isConfirmed) return;

  try {
    var data = await callApi('deleteIncident', {
      id: id,
      username: getIncidentActiveUser()
    });

    if (data && data.success) {
      Swal.fire('ลบรายการสำเร็จ', data.message || 'ลบข้อมูลเรียบร้อยแล้ว', 'success');
      loadIncidents();
      if (typeof loadAppData === 'function') loadAppData();
    } else {
      Swal.fire('ลบไม่สำเร็จ', (data && data.message) || 'เกิดข้อผิดพลาด', 'error');
    }
  } catch (err) {
    console.error('deleteIncidentAction error:', err);
    Swal.fire('เกิดข้อผิดพลาด', err.message, 'error');
  }
}

// ==============================================================================
// 4. EMPLOYEE INCIDENT BREAKDOWN POPUP (FROM PAYSLIP / INSPECTOR)
// ==============================================================================
async function viewEmployeeIncidentBreakdown(empId, period) {
  var modal = document.getElementById('modalEmployeeIncidentBreakdown');
  var titleEl = document.getElementById('empIncBreakdownTitle');
  var contentEl = document.getElementById('empIncBreakdownContent');
  var sumEl = document.getElementById('empIncBreakdownTotalSum');

  var emp = (State.employees || []).find(function(e) { return e.empId === empId; }) || { empId: empId, fullName: empId };
  var targetPeriod = period || State.period;

  if (titleEl) {
    titleEl.innerHTML = 'รายการหักค่าเสียหาย: <strong>[' + emp.empId + '] ' + (emp.fullName || emp.name || emp.full_name) + '</strong> • งวด: <strong>' + targetPeriod + '</strong>';
  }
  if (contentEl) {
    contentEl.innerHTML = '<div style="text-align:center;padding:24px;color:#94a3b8"><i class="fa-solid fa-spinner fa-spin" style="font-size:20px;margin-bottom:8px;display:block"></i>กำลังโหลดรายการแจกแจง...</div>';
  }

  if (typeof openModal === 'function') {
    openModal('modalEmployeeIncidentBreakdown');
  } else {
    modal?.classList.add('active');
  }

  try {
    var data = await callApi('getEmployeeIncidentBreakdown', {
      empId: empId,
      period: targetPeriod
    });

    if (data && data.success && Array.isArray(data.items) && data.items.length > 0) {
      var catMap = {
        SALARY_ADVANCE: '💳 เบิกเงินเดือนล่วงหน้า',
        STAFF_LOAN: '🏦 เงินกู้ยืมพนักงาน',
        CASH_SHORT: '💵 เงินสดขาด',
        GOODS_DAMAGE: '📦 สินค้าเสียหาย',
        STOCK_LOSS: '🔍 สต็อกหาย',
        PROPERTY_DAMAGE: '🏢 ทรัพย์สินร้าน',
        OTHER: '📝 อื่นๆ'
      };

      contentEl.innerHTML =
        '<div style="display:flex;flex-direction:column;gap:10px">' +
          data.items.map(function(it, idx) {
            var cat = catMap[it.category] || it.category;
            var instText = it.total_installments > 1 ? ('งวดที่ ' + it.installment_no + ' จาก ' + it.total_installments + ' งวด') : 'หักงวดเดียว';
            var incIdForPhoto = it.incident_id || it.id;
            if (it.evidence_photo_url) {
              incidentPhotoRegistry['inc_' + incIdForPhoto] = it.evidence_photo_url;
            }
            var hasPhoto = Boolean(it.evidence_photo_url || it.has_evidence_photo);
            return (
              '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:6px">' +
                '<div style="display:flex;align-items:center;justify-content:space-between">' +
                  '<span style="font-family:monospace;font-weight:700;font-size:12px;color:#0f172a">' + (it.incident_code || '#' + (it.incident_id || idx + 1)) + '</span>' +
                  '<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700">' + instText + '</span>' +
                '</div>' +
                '<div style="font-weight:700;color:#0f172a;font-size:13px">' + it.title + '</div>' +
                '<div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;color:#64748b">' +
                  '<span>📅 เกิดเหตุวันที่ ' + it.incident_date + ' • ' + cat + ' • ' + (it.branch_name || it.branch_id) + '</span>' +
                  '<span style="font-family:monospace;font-weight:800;font-size:14px;color:#dc2626">฿' + (Number(it.amount) || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 }) + '</span>' +
                '</div>' +
                (it.description ? '<div style="font-size:11.5px;color:#475569;background:#fff;padding:8px 10px;border-radius:8px;border:1px solid #e2e8f0">' + it.description + '</div>' : '') +
                (hasPhoto ? (
                  '<div style="margin-top:4px;padding-top:6px;border-top:1px dashed #cbd5e1;display:flex;align-items:center;gap:10px">' +
                    (it.evidence_photo_url ? '<img src="' + it.evidence_photo_url + '" onclick="openIncidentPhotoLightbox(\'inc_' + incIdForPhoto + '\', \'' + (it.incident_code || '').replace(/'/g, '') + '\', ' + incIdForPhoto + ')" style="width:48px;height:48px;object-fit:cover;border-radius:8px;border:1px solid #cbd5e1;cursor:pointer" title="คลิกเพื่อดูรูปขนาดใหญ่" />' : '') +
                    '<button type="button" onclick="openIncidentPhotoLightbox(\'inc_' + incIdForPhoto + '\', \'' + (it.incident_code || '').replace(/'/g, '') + '\', ' + incIdForPhoto + ')" style="background:#eff6ff;border:1px solid #bfdbfe;color:#0284c7;padding:6px 12px;border-radius:8px;font-size:11.5px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:5px">' +
                      '<i class="fa-solid fa-camera"></i> ดูรูปภาพหลักฐานความเสียหาย' +
                    '</button>' +
                  '</div>'
                ) : '') +
              '</div>'
            );
          }).join('') +
        '</div>';

      if (sumEl) sumEl.textContent = '฿' + (Number(data.totalAmount) || 0).toLocaleString('th-TH', { minimumFractionDigits: 2 });
    } else {
      contentEl.innerHTML =
        '<div style="text-align:center;padding:30px 20px;color:#64748b;font-size:12.5px">' +
          '<i class="fa-regular fa-circle-check" style="font-size:32px;color:#059669;display:block;margin-bottom:8px"></i>' +
          'ไม่มีรายการหักเงินค่าเสียหายในงวด <strong>' + targetPeriod + '</strong><br>' +
          '<span style="font-size:11px;color:#94a3b8">(ยอดหักอื่นๆ ในสลิปอาจมาจากการกรอกตัวเลขแบบ Manual ในหน้าบันทึกข้อมูลประจำงวด)</span>' +
        '</div>';
      if (sumEl) sumEl.textContent = '฿0.00';
    }
  } catch (err) {
    console.error('viewEmployeeIncidentBreakdown error:', err);
    if (contentEl) contentEl.innerHTML = '<div style="text-align:center;padding:20px;color:#dc2626">เกิดข้อผิดพลาดในการโหลดข้อมูล</div>';
  }
}

function openIncidentDocument(incId) {
  var inc = (cachedIncidents || []).find(function(x) { return Number(x.id) === Number(incId); });
  if (!inc) return;
  var scheds = Array.isArray(inc.schedules) ? inc.schedules : [];
  var firstSched = scheds[0] || {};
  var empId = firstSched.emp_id || '';
  var empCount = inc.involvedEmpCount || 1;
  var netAmt = Number(inc.net_employee_amount) || Number(inc.total_incident_amount) || 0;
  var perPerson = Math.round((netAmt / empCount) * 100) / 100;
  var installments = Number(firstSched.total_installments) || 1;
  var startPeriod = firstSched.target_period || (State && State.period) || '';

  var prefill = {
    empId: empId,
    refCode: inc.incident_code || '',
    date: inc.incident_date || new Date().toISOString().substring(0, 10),
    amount: perPerson,
    installments: installments,
    startPeriod: startPeriod,
    reason: inc.title + (inc.description ? ' (' + inc.description + ')' : ''),
    schedules: scheds.filter(function(s) { return !empId || s.emp_id === empId; })
  };

  if (inc.category === 'SALARY_ADVANCE' && typeof openSalaryAdvanceDocModal === 'function') {
    openSalaryAdvanceDocModal(empId, prefill);
  } else if (inc.category === 'STAFF_LOAN' && typeof openStaffLoanDocModal === 'function') {
    openStaffLoanDocModal(empId, prefill);
  }
}
