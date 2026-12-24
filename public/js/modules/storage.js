/**
 * ==============================================================================
 * Storage Management Dashboard Module (Cloudflare R2 + D1 4-Table Audit)
 * ==============================================================================
 */

function formatStorageBytes(bytes) {
  var b = Number(bytes) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
  return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function loadStorageDashboard() {
  var kpiGrid = document.getElementById('storageKpiGrid');
  var folderBox = document.getElementById('storageFolderList');
  var tableBody = document.getElementById('storageTablesBody');
  var orphanBox = document.getElementById('storageOrphanBox');

  if (kpiGrid) {
    kpiGrid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:24px;color:#64748b"><i class="fa-solid fa-spinner fa-spin"></i> กำลังตรวจสอบพื้นที่เก็บข้อมูล Cloudflare R2 และฐานข้อมูล D1...</div>';
  }

  callApi('getStorageOverview', {})
    .then(function(r) {
      if (!r || !r.success) {
        if (kpiGrid) kpiGrid.innerHTML = '<div style="grid-column:1/-1;padding:18px;color:#b91c1c;background:#fef2f2;border-radius:10px">' + esc((r && r.message) || 'ไม่สามารถโหลดข้อมูลพื้นที่เก็บข้อมูลได้') + '</div>';
        return;
      }

      var r2 = r.r2 || { totalObjects: 0, totalBytes: 0, orphanCount: 0, orphanBytes: 0, orphanSample: [], folders: [] };
      var tables = r.tables || [];
      var totalBase64 = Number(r.totalBase64Count) || 0;
      var rb = r.retentionBreakdown || {};

      // 1. KPI Cards
      if (kpiGrid) {
        kpiGrid.innerHTML =
          '<div class="card" style="padding:16px;border-left:4px solid ' + (r.hasR2Binding ? '#16a34a' : '#f59e0b') + '">' +
            '<div style="font-size:12px;color:#64748b;font-weight:600">สถานะ Cloudflare R2</div>' +
            '<div style="font-size:20px;font-weight:800;margin-top:4px;color:' + (r.hasR2Binding ? '#15803d' : '#b45309') + '">' + (r.hasR2Binding ? 'เชื่อมต่อแล้ว' : 'ยังไม่ผูก R2') + '</div>' +
            '<div style="font-size:11px;color:#64748b;margin-top:2px">Bucket: ptn-photos</div>' +
          '</div>' +
          '<div class="card" style="padding:16px;border-left:4px solid #2563eb">' +
            '<div style="font-size:12px;color:#64748b;font-weight:600">พื้นที่ R2 ที่ใช้จริง</div>' +
            '<div style="font-size:22px;font-weight:800;margin-top:4px;color:#1d4ed8">' + formatStorageBytes(r2.totalBytes) + '</div>' +
            '<div style="font-size:11px;color:#64748b;margin-top:2px">' + Number(r2.totalObjects || 0).toLocaleString() + ' ไฟล์' + (r2.truncated ? ' (สแกนสูงสุด 10,000 ไฟล์)' : '') + '</div>' +
          '</div>' +
          '<div class="card" style="padding:16px;border-left:4px solid ' + (totalBase64 > 0 ? '#d97706' : '#10b981') + '">' +
            '<div style="font-size:12px;color:#64748b;font-weight:600">รูป Base64 ค้างใน D1</div>' +
            '<div style="font-size:22px;font-weight:800;margin-top:4px;color:' + (totalBase64 > 0 ? '#b45309' : '#059669') + '">' + totalBase64.toLocaleString() + ' รายการ</div>' +
            '<div style="font-size:11px;color:#64748b;margin-top:2px">time_logs เก่า &gt;3 ด.: ' + Number(rb.m3 || 0).toLocaleString() + '</div>' +
          '</div>' +
          '<div class="card" style="padding:16px;border-left:4px solid ' + (r2.orphanCount > 0 ? '#dc2626' : '#10b981') + '">' +
            '<div style="font-size:12px;color:#64748b;font-weight:600">ไฟล์ขยะใน R2 (Orphan)</div>' +
            '<div style="font-size:22px;font-weight:800;margin-top:4px;color:' + (r2.orphanCount > 0 ? '#b91c1c' : '#059669') + '">' + Number(r2.orphanCount || 0).toLocaleString() + ' ไฟล์</div>' +
            '<div style="font-size:11px;color:#64748b;margin-top:2px">ประหยัดคืนได้ ' + formatStorageBytes(r2.orphanBytes) + '</div>' +
          '</div>';
      }

      // 2. Folder Usage Bars
      if (folderBox) {
        var totalB = Math.max(1, Number(r2.totalBytes) || 0);
        var folders = r2.folders || [];
        var barColors = {
          time_logs: '#2563eb',
          employees: '#7c3aed',
          leaves: '#0891b2',
          incidents: '#ea580c',
          other: '#64748b'
        };
        folderBox.innerHTML = folders.map(function(f) {
          var pct = r2.totalBytes > 0 ? Math.min(100, (f.bytes / totalB) * 100) : 0;
          var color = barColors[f.key] || '#475569';
          return '<div style="margin-bottom:12px">' +
            '<div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px">' +
              '<span style="font-weight:700;color:#1e293b">' + esc(f.label) + '</span>' +
              '<span style="color:#475569">' + Number(f.count || 0).toLocaleString() + ' ไฟล์ • <b>' + formatStorageBytes(f.bytes) + '</b> (' + pct.toFixed(1) + '%)</span>' +
            '</div>' +
            '<div style="height:9px;background:#e2e8f0;border-radius:999px;overflow:hidden">' +
              '<div style="height:100%;width:' + pct.toFixed(1) + '%;background:' + color + ';border-radius:999px;transition:width 0.3s"></div>' +
            '</div>' +
          '</div>';
        }).join('');
      }

      // 3. D1 4-Table Breakdown
      if (tableBody) {
        tableBody.innerHTML = tables.map(function(t) {
          return '<tr>' +
            '<td style="font-weight:700;color:#0f172a">' + esc(t.label) + '</td>' +
            '<td class="text-center font-bold">' + Number(t.total || 0).toLocaleString() + '</td>' +
            '<td class="text-center" style="color:#059669;font-weight:700">' + Number(t.r2Count || 0).toLocaleString() + '</td>' +
            '<td class="text-center" style="color:' + (t.base64Count > 0 ? '#d97706' : '#64748b') + ';font-weight:700">' + Number(t.base64Count || 0).toLocaleString() + '</td>' +
          '</tr>';
        }).join('');
      }

      // 4. Orphan Preview
      if (orphanBox) {
        var samples = r2.orphanSample || [];
        if (r2.orphanCount <= 0) {
          orphanBox.innerHTML = '<div style="padding:14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;color:#166534;font-size:12.5px;font-weight:600"><i class="fa-solid fa-circle-check"></i> ไม่พบไฟล์ขยะ (Orphan) ใน Cloudflare R2 ทุกไฟล์ถูกอ้างอิงในฐานข้อมูลครบถ้วน</div>';
        } else {
          orphanBox.innerHTML =
            '<div style="padding:14px;background:#fef2f2;border:1px solid #fecaca;border-radius:10px">' +
              '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px">' +
                '<div style="color:#991b1b;font-weight:700;font-size:13px"><i class="fa-solid fa-triangle-exclamation"></i> พบไฟล์ขยะที่ไม่มีใน D1 จำนวน ' + Number(r2.orphanCount).toLocaleString() + ' ไฟล์ (' + formatStorageBytes(r2.orphanBytes) + ')</div>' +
                '<button type="button" class="btn btn-sm" onclick="triggerCleanupOrphanR2Files()" style="background:#dc2626;color:#fff;border:none;font-weight:700;padding:6px 12px;border-radius:8px;cursor:pointer"><i class="fa-solid fa-trash-can"></i> ลบไฟล์ขยะคืนพื้นที่</button>' +
              '</div>' +
              '<div style="max-height:170px;overflow:auto;background:#fff;border:1px solid #fecaca;border-radius:8px;padding:8px 10px;font-size:11.5px;font-family:monospace;color:#475569">' +
                samples.map(function(o) {
                  return '<div style="display:flex;justify-content:space-between;padding:2px 0;border-bottom:1px dashed #f1f5f9"><span>' + esc(o.key) + '</span><span>' + formatStorageBytes(o.size) + '</span></div>';
                }).join('') +
              '</div>' +
            '</div>';
        }
      }
    })
    .catch(function(err) {
      if (kpiGrid) kpiGrid.innerHTML = '<div style="grid-column:1/-1;padding:18px;color:#b91c1c;background:#fef2f2;border-radius:10px">โหลดข้อมูลไม่สำเร็จ: ' + esc(err.message || err) + '</div>';
    });
}

function triggerCleanupOrphanR2Files() {
  if (!isSuperAdmin() && !hasPermission('manage_company')) {
    showToast('สิทธิ์ไม่เพียงพอ: สงวนสิทธิ์เฉพาะ Super Admin หรือผู้จัดการระบบ', 'error');
    return;
  }

  var runCleanup = function() {
    showToast('กำลังลบไฟล์ขยะใน Cloudflare R2...', 'info');
    callApi('cleanupOrphanR2Files', { limit: 200 })
      .then(function(r) {
        if (r && r.success) {
          showToast(r.message || 'ลบไฟล์ขยะเรียบร้อยแล้ว', 'success');
          loadStorageDashboard();
        } else {
          showToast((r && r.message) || 'ลบไฟล์ขยะไม่สำเร็จ', 'error');
        }
      })
      .catch(function(err) {
        showToast('เกิดข้อผิดพลาด: ' + (err.message || err), 'error');
      });
  };

  if (typeof Swal !== 'undefined') {
    Swal.fire({
      title: 'ยืนยันลบไฟล์ขยะใน R2?',
      text: 'ระบบจะลบเฉพาะไฟล์ที่ไม่มีรายการใดในฐานข้อมูล D1 (time_logs, employees, leave_requests, incident_deductions) อ้างอิงแล้วเท่านั้น (สูงสุด 200 ไฟล์ต่อรอบ)',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#dc2626',
      cancelButtonColor: '#64748b',
      confirmButtonText: 'ลบไฟล์ขยะทันที',
      cancelButtonText: 'ยกเลิก'
    }).then(function(res) {
      if (res.isConfirmed) runCleanup();
    });
  } else if (confirm('ยืนยันลบไฟล์ขยะ (Orphan) ที่ไม่มีในฐานข้อมูล D1?')) {
    runCleanup();
  }
}
