// ════════════════════════════════════════════════════════════════════════════
// USMC Admin Panel — app.js  (full rebuild)
// ════════════════════════════════════════════════════════════════════════════
const FIREBASE_URL = "https://chat-ff4a1-default-rtdb.europe-west1.firebasedatabase.app";
const PRESENCE_TTL_SECONDS = 90;

// ── State ────────────────────────────────────────────────────────────────────
let onlineNodes = [], checkingNodes = [], idleNodes = [], offlineNodes = [];
let globalLiveAccounts = [];
let currentLiveFilter = localStorage.getItem('usmc_live_filter') || 'All';
let selectedKeys = new Set();
let timeInterval = localStorage.getItem('usmc_time_interval') || 'month';
let bannedIPs = {};
let currentIP = null;

// Chart instances
let activityChart = null, typesChart = null, speedChart = null,
    progressChart = null, modalSpeedChart = null;

// History for trends
let prevOnline = 0, prevChecked = 0, prevHits = 0;
// Speed samples per node
const nodeSpeedSamples = {}; // ip -> [{ts, checked}]

// DOM refs
const globalStats = document.getElementById('global-stats');
const modalOverlay = document.getElementById('details-modal');

// ── Color palette ─────────────────────────────────────────────────────────────
const C = {
    hits: '#22c55e',
    hypixel: '#d97706',
    xgpu: '#a855f7',
    xgp: '#3b82f6',
    validMail: '#eab308',
    twofa: '#6b7280',
    other: '#4b5563',
    series: ['#6366f1', '#22c55e', '#d97706', '#a855f7', '#3b82f6', '#ef4444']
};

// ── Live Clock ────────────────────────────────────────────────────────────────
function updateClock() {
    const el = document.getElementById('header-time');
    if (el) el.textContent = new Date().toLocaleTimeString();
}
setInterval(updateClock, 1000);
updateClock();

// ── Navigation ────────────────────────────────────────────────────────────────
function switchSection(targetId) {
    if (!targetId) return;
    document.querySelectorAll('.nav-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.section === targetId));
    document.querySelectorAll('.content-section').forEach(sec =>
        sec.classList.toggle('active', sec.id === targetId));
    localStorage.setItem('usmc_active_section', targetId);
}
document.querySelectorAll('.nav-btn').forEach(btn =>
    btn.addEventListener('click', () => switchSection(btn.dataset.section)));

// ── Modal ─────────────────────────────────────────────────────────────────────
document.getElementById('modal-close').addEventListener('click', () => modalOverlay.classList.remove('open'));
document.addEventListener('keydown', e => { if (e.key === 'Escape') modalOverlay.classList.remove('open'); });
document.querySelectorAll('.modal-tab').forEach(tab => {
    tab.addEventListener('click', e => {
        document.querySelectorAll('.modal-tab, .tab-content').forEach(el => el.classList.remove('active'));
        e.target.classList.add('active');
        document.getElementById('tab-' + e.target.dataset.tab).classList.add('active');
    });
});

// ── Live filter tabs ──────────────────────────────────────────────────────────
function initLiveTabs() {
    document.querySelectorAll('.live-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.filter === currentLiveFilter);
        tab.addEventListener('click', e => {
            document.querySelectorAll('.live-tab').forEach(t => t.classList.remove('active'));
            e.target.classList.add('active');
            currentLiveFilter = e.target.dataset.filter;
            localStorage.setItem('usmc_live_filter', currentLiveFilter);
            selectedKeys.clear();
            renderLiveAccounts();
        });
    });
}
initLiveTabs();

// ── Utility ────────────────────────────────────────────────────────────────────
function formatUptime(started) {
    const s = Math.floor(Date.now() / 1000) - started;
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
function timeAgo(ts) {
    const s = Math.floor(Date.now() / 1000) - ts;
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
}
function getCardStyle(type) {
    if (!type) return { border: '#333', color: '#888' };
    const t = type.toLowerCase();
    if (t.includes('hypixel') || t.includes('unbanned')) return { border: C.hypixel, color: C.hypixel };
    if (t.includes('ultimate')) return { border: C.xgpu, color: C.xgpu };
    if (t.includes('game pass')) return { border: C.xgp, color: C.xgp };
    if (t.includes('minecraft') || t.includes('hit') || t.includes('normal')) return { border: C.hits, color: C.hits };
    if (t.includes('valid')) return { border: C.validMail, color: C.validMail };
    if (t.includes('2fa') || t.includes('mfa') || t.includes('sfa')) return { border: C.twofa, color: C.twofa };
    return { border: C.hits, color: C.hits };
}
function classifyType(t) {
    if (!t) return 'other';
    const l = t.toLowerCase();
    if (l.includes('hypixel') || l.includes('unbanned')) return 'hypixel';
    if (l.includes('ultimate')) return 'xgpu';
    if (l.includes('game pass')) return 'xgp';
    if (l.includes('valid')) return 'validMail';
    if (l.includes('2fa') || l.includes('mfa') || l.includes('sfa')) return 'twofa';
    if (l.includes('minecraft') || l.includes('hit') || l.includes('normal')) return 'hits';
    return 'other';
}
function trendArrow(curr, prev) {
    if (curr > prev) return `<span style="color:#22c55e;">&#9650; +${curr - prev}</span>`;
    if (curr < prev) return `<span style="color:#ef4444;">&#9660; ${curr - prev}</span>`;
    return `<span style="color:#555;">—</span>`;
}

// ── KPI Card Trends ──────────────────────────────────────────────────────────
function updateTrends(online, checked, hits) {
    document.getElementById('trend-online').innerHTML = trendArrow(online, prevOnline);
    document.getElementById('trend-checked').innerHTML = trendArrow(checked, prevChecked);
    document.getElementById('trend-hits').innerHTML = trendArrow(hits, prevHits);
    prevOnline = online; prevChecked = checked; prevHits = hits;
}

// ── Hit Rate (hits / min over last 10 min) ────────────────────────────────────
function calcHitRate() {
    const now = Math.floor(Date.now() / 1000);
    const window10m = 600;
    const recent = globalLiveAccounts.filter(a => now - a.timestamp < window10m);
    const rate = (recent.length / 10).toFixed(1);
    document.getElementById('dash-rate').textContent = rate;
    return parseFloat(rate);
}

// ── Recent Hits Table ─────────────────────────────────────────────────────────
function renderRecentHitsTable() {
    const tbody = document.getElementById('recent-hits-body');
    document.getElementById('recent-count').textContent = `${globalLiveAccounts.length} total`;
    const recent = globalLiveAccounts.slice(0, 20);
    if (recent.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="padding:20px 10px;color:var(--text-secondary);text-align:center;">No hits yet</td></tr>';
        return;
    }
    tbody.innerHTML = recent.map(acc => {
        const cs = getCardStyle(acc.type);
        const email = (acc.email || '').length > 28 ? acc.email.slice(0, 25) + '…' : (acc.email || '');
        const node = (acc.ip || '—');
        return `<tr style="border-bottom:1px solid #2a2a2a;" class="table-row-hover">
            <td style="padding:8px 10px;">
                <span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;color:${cs.color};background:${cs.color}18;white-space:nowrap;">${acc.type || 'Hit'}</span>
            </td>
            <td style="padding:8px 10px;font-family:monospace;font-size:12px;color:#ccc;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${email}</td>
            <td style="padding:8px 10px;font-size:12px;color:var(--text-secondary);">${node}</td>
            <td style="padding:8px 10px;font-size:11px;color:var(--text-secondary);text-align:right;white-space:nowrap;">${timeAgo(acc.timestamp)}</td>
        </tr>`;
    }).join('');
}

// ── Type Breakdown Mini Bars ──────────────────────────────────────────────────
function renderTypeBars(counts) {
    const container = document.getElementById('type-bars-container');
    const items = [
        { label: 'Normal Hits', key: 'hits', color: C.hits },
        { label: 'Hypixel', key: 'hypixel', color: C.hypixel },
        { label: 'XGP Ultimate', key: 'xgpu', color: C.xgpu },
        { label: 'XGP PC', key: 'xgp', color: C.xgp },
        { label: 'Valid Mail', key: 'validMail', color: C.validMail },
        { label: '2FA', key: 'twofa', color: C.twofa },
        { label: 'Other', key: 'other', color: C.other },
    ];
    const total = Object.values(counts).reduce((s, v) => s + v, 0) || 1;
    container.innerHTML = items.map(item => {
        const val = counts[item.key] || 0;
        const pct = Math.round((val / total) * 100);
        return `<div>
            <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px;">
                <span style="color:${item.color};font-weight:500;">${item.label}</span>
                <span style="color:var(--text-secondary);">${val} <span style="color:#555;">(${pct}%)</span></span>
            </div>
            <div style="background:#222;border-radius:4px;height:5px;overflow:hidden;">
                <div style="height:100%;background:${item.color};width:${pct}%;border-radius:4px;transition:width 0.6s;"></div>
            </div>
        </div>`;
    }).join('');
}

// ── Speed Tracking ────────────────────────────────────────────────────────────
function sampleSpeeds() {
    const now = Math.floor(Date.now() / 1000);
    [...onlineNodes, ...checkingNodes].forEach(node => {
        if (!node.ip || !node.isChecking) return;
        if (!nodeSpeedSamples[node.ip]) nodeSpeedSamples[node.ip] = [];
        const arr = nodeSpeedSamples[node.ip];
        arr.push({ ts: now, checked: node.checked || 0 });
        if (arr.length > 12) arr.shift(); // keep 12 samples (1 min at 5s interval)
    });
}
function calcNodeSpeed(ip) {
    const arr = nodeSpeedSamples[ip];
    if (!arr || arr.length < 2) return 0;
    const first = arr[0], last = arr[arr.length - 1];
    const dt = last.ts - first.ts;
    if (dt <= 0) return 0;
    return Math.round(((last.checked - first.checked) / dt) * 60); // per min
}

// ════════════════════════════════════════════════════════════════════════════
// CHART BUILDERS
// ════════════════════════════════════════════════════════════════════════════

const CHART_DEFAULTS = {
    tooltip: {
        backgroundColor: '#111214',
        titleColor: '#dbdee1',
        bodyColor: '#dbdee1',
        padding: 12,
        cornerRadius: 8,
        boxPadding: 6,
        usePointStyle: true,
        borderColor: '#1e1f22',
        borderWidth: 1,
        titleFont: { family: 'Inter', size: 13, weight: '600' },
        bodyFont: { family: 'Inter', size: 13, weight: '500' }
    },
    legend: {
        labels: { color: '#949ba4', font: { family: 'Inter', size: 11 }, usePointStyle: true, boxWidth: 6, boxHeight: 6 }
    }
};

function buildActivityChart(labels, datasets) {
    const vertLine = {
        id: 'vertLine',
        afterDraw(chart) {
            if (chart.tooltip?._active?.length) {
                const ctx = chart.ctx, ap = chart.tooltip._active[0];
                ctx.save();
                ctx.beginPath();
                ctx.moveTo(ap.element.x, chart.scales.y.top);
                ctx.lineTo(ap.element.x, chart.scales.y.bottom);
                ctx.lineWidth = 1; ctx.strokeStyle = '#4f545c';
                ctx.setLineDash([4, 4]);
                ctx.stroke(); ctx.restore();
            }
        }
    };
    const ctx = document.getElementById('activityChart').getContext('2d');
    activityChart = new Chart(ctx, {
        type: 'line',
        data: { labels, datasets },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: true, position: 'top', align: 'end', labels: CHART_DEFAULTS.legend.labels },
                tooltip: {
                    ...CHART_DEFAULTS.tooltip,
                    callbacks: {
                        title: ctx => { let t = 0; ctx.forEach(c => t += c.parsed.y); return `${ctx[0].label}   ${t} total`; },
                        label: ctx => `  ${ctx.dataset.label}  ${ctx.parsed.y}`
                    }
                }
            },
            scales: {
                x: { grid: { display: false, drawBorder: false }, ticks: { color: '#666', font: { family: 'Inter', size: 11 }, padding: 8 }, border: { display: false } },
                y: { grid: { color: '#1e1e1e', drawBorder: false }, ticks: { color: '#555', font: { family: 'Inter', size: 11 }, padding: 12, stepSize: 1 }, border: { display: false }, beginAtZero: true }
            }
        },
        plugins: [vertLine]
    });
}

function buildTypesChart(data) {
    const ctx = document.getElementById('typesChart').getContext('2d');
    typesChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: ['Normal Hits', 'Hypixel', 'XGP Ultimate', 'XGP PC', 'Valid Mail', '2FA', 'Other'],
            datasets: [{ data, backgroundColor: [C.hits, C.hypixel, C.xgpu, C.xgp, C.validMail, C.twofa, C.other], borderWidth: 0, hoverOffset: 10 }]
        },
        options: {
            cutout: '72%', responsive: true, maintainAspectRatio: false,
            plugins: {
                legend: { position: 'bottom', labels: { ...CHART_DEFAULTS.legend.labels, padding: 10 } },
                tooltip: { ...CHART_DEFAULTS.tooltip }
            }
        }
    });
}

function buildSpeedChart(labels, data) {
    const ctx = document.getElementById('speedChart').getContext('2d');
    speedChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [{
                label: 'Acct/min',
                data,
                backgroundColor: data.map((_, i) => C.series[i % C.series.length] + 'cc'),
                borderColor: data.map((_, i) => C.series[i % C.series.length]),
                borderWidth: 1, borderRadius: 6
            }]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { display: false }, tooltip: { ...CHART_DEFAULTS.tooltip } },
            scales: {
                x: { grid: { display: false, drawBorder: false }, ticks: { color: '#666', font: { family: 'Inter', size: 11 } }, border: { display: false } },
                y: { grid: { color: '#1e1e1e', drawBorder: false }, ticks: { color: '#555', font: { family: 'Inter', size: 11 } }, border: { display: false }, beginAtZero: true }
            }
        }
    });
}

function buildProgressChart(labels, series) {
    const ctx = document.getElementById('progressChart').getContext('2d');
    progressChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [
                { label: 'Checked', data: series.checked, borderColor: '#6366f1', backgroundColor: '#6366f120', borderWidth: 2, tension: 0.4, pointRadius: 0, fill: true },
                { label: 'Total', data: series.total, borderColor: '#333', backgroundColor: 'transparent', borderWidth: 1.5, tension: 0.4, pointRadius: 0, borderDash: [4, 4] }
            ]
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { display: true, position: 'top', labels: CHART_DEFAULTS.legend.labels }, tooltip: { ...CHART_DEFAULTS.tooltip } },
            scales: {
                x: { grid: { display: false, drawBorder: false }, ticks: { color: '#555', font: { family: 'Inter', size: 10 } }, border: { display: false } },
                y: { grid: { color: '#1e1e1e', drawBorder: false }, ticks: { color: '#555', font: { family: 'Inter', size: 10 } }, border: { display: false }, beginAtZero: true }
            }
        }
    });
}

// ── Update All Charts ─────────────────────────────────────────────────────────
function updateCharts() {
    const now = Math.floor(Date.now() / 1000);

    // Time buckets
    let buckets = 8, spb = 86400 * 30 / 8, lbl = 'd';
    if (timeInterval === 'hour') { spb = 3600 / 8; lbl = 'm'; }
    if (timeInterval === 'today') { spb = 86400 / 8; lbl = 'h'; }
    if (timeInterval === 'week') { spb = 86400 * 7 / 8; lbl = 'd'; }

    const labels = [];
    for (let i = buckets - 1; i >= 0; i--) {
        if (i === 0) { labels.push('Now'); continue; }
        const v = timeInterval === 'hour' ? Math.round((i * spb) / 60) :
            timeInterval === 'today' ? Math.round((i * spb) / 3600) :
                Math.round((i * spb) / 86400);
        labels.push(`${v}${lbl}`);
    }

    const hHits = Array(buckets).fill(0), hHyp = Array(buckets).fill(0),
        hXGPU = Array(buckets).fill(0), hXGP = Array(buckets).fill(0);

    const counts = { hits: 0, hypixel: 0, xgpu: 0, xgp: 0, validMail: 0, twofa: 0, other: 0 };

    globalLiveAccounts.forEach(acc => {
        const cat = classifyType(acc.type);
        counts[cat]++;
        const bi = Math.floor((now - acc.timestamp) / spb);
        if (bi >= 0 && bi < buckets) {
            const idx = buckets - 1 - bi;
            if (cat === 'hits') hHits[idx]++;
            if (cat === 'hypixel') hHyp[idx]++;
            if (cat === 'xgpu') hXGPU[idx]++;
            if (cat === 'xgp') hXGP[idx]++;
        }
    });

    const total = Object.values(counts).reduce((s, v) => s + v, 0);
    document.getElementById('doughnut-total').textContent = total;
    document.getElementById('dash-hits').textContent = total;
    document.getElementById('dash-db-count').textContent = globalLiveAccounts.length;

    const dsConfig = [
        { label: 'Normal Hits', d: hHits, c: C.hits },
        { label: 'Hypixel', d: hHyp, c: C.hypixel },
        { label: 'XGPU', d: hXGPU, c: C.xgpu },
        { label: 'XGP', d: hXGP, c: C.xgp }
    ];

    // Activity Line Chart
    if (!activityChart) {
        buildActivityChart(labels, dsConfig.map((d, i) => ({
            label: d.label, data: d.d,
            borderColor: d.c, backgroundColor: d.c, borderWidth: 2,
            tension: 0.4, pointRadius: 0, pointHoverRadius: 5,
            hidden: i > 0
        })));
    } else {
        activityChart.data.labels = labels;
        activityChart.data.datasets.forEach((ds, i) => ds.data = dsConfig[i].d);
        activityChart.update('none');
    }

    // Doughnut
    const dData = [counts.hits, counts.hypixel, counts.xgpu, counts.xgp, counts.validMail, counts.twofa, counts.other];
    if (!typesChart) {
        buildTypesChart(dData);
    } else {
        typesChart.data.datasets[0].data = dData;
        typesChart.update('none');
    }

    // Type breakdown bars
    renderTypeBars(counts);

    // Hit rate
    calcHitRate();

    // Recent hits table
    renderRecentHitsTable();
}

// ── Speed Chart Update ────────────────────────────────────────────────────────
function updateSpeedChart() {
    const active = checkingNodes.filter(n => n.ip);
    const labels = active.map(n => n.ip.split('.').slice(-2).join('.')); // abbreviate IP
    const data = active.map(n => calcNodeSpeed(n.ip));

    if (!speedChart) {
        buildSpeedChart(labels, data);
    } else {
        speedChart.data.labels = labels;
        speedChart.data.datasets[0].data = data;
        speedChart.data.datasets[0].backgroundColor = data.map((_, i) => C.series[i % C.series.length] + 'cc');
        speedChart.data.datasets[0].borderColor = data.map((_, i) => C.series[i % C.series.length]);
        speedChart.update('none');
    }
}

// ── Progress Chart Update ─────────────────────────────────────────────────────
let progressHistory = [];
function updateProgressChart() {
    const now = Math.floor(Date.now() / 1000);
    let totChecked = 0, totTotal = 0;
    checkingNodes.forEach(n => { totChecked += n.checked || 0; totTotal += n.total || 0; });

    progressHistory.push({ ts: now, checked: totChecked, total: totTotal });
    if (progressHistory.length > 20) progressHistory.shift();

    const pct = totTotal > 0 ? Math.round((totChecked / totTotal) * 100) : 0;
    document.getElementById('progress-pct').textContent = `${pct}%`;
    document.getElementById('global-progress-bar').style.width = `${pct}%`;

    const labels = progressHistory.map((p, i) => i === progressHistory.length - 1 ? 'Now' : `${progressHistory.length - 1 - i}x`);
    const series = {
        checked: progressHistory.map(p => p.checked),
        total: progressHistory.map(p => p.total)
    };
    if (!progressChart) {
        buildProgressChart(labels, series);
    } else {
        progressChart.data.labels = labels;
        progressChart.data.datasets[0].data = series.checked;
        progressChart.data.datasets[1].data = series.total;
        progressChart.update('none');
    }
}

// ════════════════════════════════════════════════════════════════════════════
// RENDER FUNCTIONS
// ════════════════════════════════════════════════════════════════════════════

let currentLiveSearch = '';

document.getElementById('live-search')?.addEventListener('input', e => {
    currentLiveSearch = e.target.value.toLowerCase();
    renderLiveAccounts();
});

document.getElementById('btn-delete-selected')?.addEventListener('click', async () => {
    if (selectedKeys.size === 0) return alert('No hits selected.');
    if (!confirm(`Delete ${selectedKeys.size} selected hits?`)) return;
    for (let k of selectedKeys) await fetch(`${FIREBASE_URL}/live_accounts/${k}.json`, { method: 'DELETE' });
    globalLiveAccounts = globalLiveAccounts.filter(a => !selectedKeys.has(a.key));
    selectedKeys.clear();
    renderLiveAccounts(); updateCharts();
});

document.getElementById('btn-delete-all')?.addEventListener('click', async () => {
    if (!confirm('Delete ALL hits from the database? THIS CANNOT BE UNDONE.')) return;
    await fetch(`${FIREBASE_URL}/live_accounts.json`, { method: 'DELETE' });
    globalLiveAccounts = [];
    selectedKeys.clear();
    renderLiveAccounts(); updateCharts();
});

document.getElementById('btn-copy-selected')?.addEventListener('click', async () => {
    let toCopy = [];
    if (selectedKeys.size > 0) {
        toCopy = globalLiveAccounts.filter(a => selectedKeys.has(a.key));
    } else {
        toCopy = getFilteredLiveAccounts();
    }
    if (toCopy.length === 0) return alert('No hits to copy.');
    const text = toCopy.map(a => `${a.email}:${a.pass}`).join('\n');
    await navigator.clipboard.writeText(text);
    alert(`Copied ${toCopy.length} combos to clipboard!`);
});

document.getElementById('btn-export-csv')?.addEventListener('click', () => {
    const data = selectedKeys.size > 0 ? globalLiveAccounts.filter(a => selectedKeys.has(a.key)) : getFilteredLiveAccounts();
    if (data.length === 0) return alert('No data to export.');

    let csv = 'Time,IP,Type,Email,Password,Extra\n';
    data.forEach(a => {
        const extra = (a.extra || '').replace(/"/g, '""');
        csv += `${new Date(a.timestamp).toISOString()},${a.ip},${a.type},${a.email},${a.pass},"${extra}"\n`;
    });

    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `USMC_Hits_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
});

document.querySelectorAll('.live-tab').forEach(btn => {
    btn.addEventListener('click', (e) => {
        document.querySelectorAll('.live-tab').forEach(b => b.classList.remove('active'));
        e.currentTarget.classList.add('active');
        currentLiveFilter = e.currentTarget.dataset.filter;
        renderLiveAccounts();
    });
});

function getFilteredLiveAccounts() {
    let filtered = globalLiveAccounts;
    if (currentLiveFilter !== 'All') {
        const f = currentLiveFilter;
        filtered = globalLiveAccounts.filter(a => {
            if (!a.type) return false;
            const t = a.type.toLowerCase();
            if (f === 'Hits') return t.includes('game pass') || t.includes('minecraft') || t.toLowerCase().includes('hit');
            if (f === 'XGPU') return t.includes('ultimate');
            if (f === 'XGP') return t.includes('game pass') && !t.includes('ultimate');
            if (f === 'Normal') return t.includes('normal') && !t.includes('game pass');
            if (f === 'Hypixel') return t.includes('hypixel');
            if (f === '2FA') return a.type === '2FA';
            if (f === 'Valid Mail') return t.includes('valid');
            return a.type.includes(f);
        });
    }

    if (currentLiveSearch.trim() !== '') {
        const q = currentLiveSearch.trim();
        filtered = filtered.filter(a =>
            (a.email && a.email.toLowerCase().includes(q)) ||
            (a.pass && a.pass.toLowerCase().includes(q)) ||
            (a.ip && a.ip.toLowerCase().includes(q)) ||
            (a.extra && a.extra.toLowerCase().includes(q))
        );
    }
    return filtered;
}

window.copySingleCombo = async function (email, pass, btn) {
    await navigator.clipboard.writeText(`${email}:${pass}`);
    const og = btn.innerHTML;
    btn.innerHTML = '✔';
    btn.style.color = '#22c55e';
    setTimeout(() => { btn.innerHTML = og; btn.style.color = ''; }, 1000);
}

function renderLiveAccounts() {
    const grid = document.getElementById('live-accounts-grid');
    if (!grid) return;
    grid.innerHTML = '';

    // Update Tab Counters
    document.querySelectorAll('.live-tab').forEach(tab => {
        const f = tab.dataset.filter;
        let count = 0;
        if (f === 'All') count = globalLiveAccounts.length;
        else {
            const tmpFilter = currentLiveFilter;
            currentLiveFilter = f;
            count = getFilteredLiveAccounts().length;
            currentLiveFilter = tmpFilter;
        }
        const span = tab.querySelector('.tab-count');
        if (span) span.textContent = count;
    });

    const filtered = getFilteredLiveAccounts();

    if (filtered.length === 0) {
        grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-secondary);padding:40px;">No accounts match your search/filter.</div>';
        return;
    }

    filtered.forEach(acc => {
        const cs = getCardStyle(acc.type);
        const div = document.createElement('div');
        div.className = 'user-card stat-card-hover';
        div.dataset.key = acc.key;
        div.style.borderColor = selectedKeys.has(acc.key) ? cs.color : '#333';
        div.style.position = 'relative';

        div.innerHTML = `
            <div class="card-header" style="margin-bottom:12px;align-items:center;">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                    <input type="checkbox" data-key="${acc.key}" style="accent-color:${cs.color};width:15px;height:15px;" ${selectedKeys.has(acc.key) ? 'checked' : ''}>
                    <span class="status-pill" style="color:${cs.color};border-color:${cs.color};background:${cs.color}18;">${acc.type || 'Hit'}</span>
                </label>
                <div style="display:flex;align-items:center;gap:12px;">
                    <span style="font-size:11px;color:var(--text-secondary);font-family:monospace;">${acc.ip}</span>
                    <span style="font-size:11px;color:var(--text-secondary);">${timeAgo(acc.timestamp)}</span>
                </div>
            </div>
            
            <div style="display:flex;align-items:center;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:8px;padding:10px;margin-bottom:10px;">
                <div style="flex:1;font-family:monospace;font-size:13px;color:var(--text-primary);word-break:break-all;">
                    ${acc.email}:<span style="color:var(--text-secondary);">${acc.pass}</span>
                </div>
                <button onclick="copySingleCombo('${acc.email}', '${acc.pass.replace(/'/g, "\\'")}', this)" style="background:transparent;border:1px solid #333;color:var(--text-secondary);border-radius:6px;width:28px;height:28px;display:flex;align-items:center;justify-content:center;cursor:pointer;margin-left:10px;flex-shrink:0;transition:0.2s;" title="Copy Combo">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                </button>
            </div>
            
            ${acc.extra ? `<div style="font-size:11px;color:var(--primary);background:rgba(99,102,241,0.05);padding:8px;border-radius:6px;border-left:2px solid var(--primary);font-family:monospace;overflow-wrap:break-word;">${acc.extra}</div>` : ''}
            
            <button class="quick-actions icon-btn" onclick="deleteSingle('${acc.key}')" style="background:#222;border:1px solid #444;width:24px;height:24px;padding:4px;color:#ef4444;" title="Delete Record">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
        `;

        div.querySelector('input[type=checkbox]').addEventListener('change', e => {
            e.stopPropagation();
            if (e.target.checked) { selectedKeys.add(acc.key); div.style.borderColor = cs.color; }
            else { selectedKeys.delete(acc.key); div.style.borderColor = '#333'; }
        });
        grid.appendChild(div);
    });
}

window.deleteSingle = async function (key) {
    if (!confirm('Delete this account?')) return;
    await fetch(`${FIREBASE_URL}/live_accounts/${key}.json`, { method: 'DELETE' });
    globalLiveAccounts = globalLiveAccounts.filter(a => a.key !== key);
    selectedKeys.delete(key);
    renderLiveAccounts(); updateCharts();
};

let currentNodeSearch = '';
let currentNodeFilter = 'All';

document.getElementById('node-search')?.addEventListener('input', e => {
    currentNodeSearch = e.target.value.toLowerCase();
    renderGrid();
});

document.getElementById('node-status-filter')?.addEventListener('change', e => {
    currentNodeFilter = e.target.value;
    renderGrid();
});

document.getElementById('btn-kill-offline')?.addEventListener('click', async () => {
    if (!confirm('Delete ALL offline nodes from the database?')) return;
    for (const n of offlineNodes) {
        if (n.key) await fetch(`${FIREBASE_URL}/presence/${n.key}.json`, { method: 'DELETE' });
    }
});

function createNodeCard(node, container) {
    const div = document.createElement('div');
    div.className = 'user-card stat-card-hover';
    div.style.position = 'relative';
    div.style.display = 'flex';
    div.style.flexDirection = 'column';
    const speed = node.isChecking ? calcNodeSpeed(node.ip) : 0;
    const pct = node.isChecking && node.total > 0 ? Math.round((node.checked / node.total) * 100) : 0;

    let statusClass = node.isChecking ? 'status-checking' : 'status-idle';
    let statusText = node.isChecking ? 'Checking' : 'Idle';
    let statusIcon = node.isChecking ? '🟢' : '⚪';
    if (node.status) {
        statusText = node.status;
        if (node.status.toLowerCase().includes('offline')) {
            statusClass = 'status-dead';
            statusIcon = '🔴';
        }
    }

    div.innerHTML = `
        <div class="card-header" style="margin-bottom:8px;">
            <span class="card-ip" style="display:flex;align-items:center;gap:7px;">
                <span style="font-size:10px;">${statusIcon}</span> ${node.ip}
            </span>
            <span class="status-pill ${statusClass}">${statusText}</span>
        </div>
        ${node.osUser && node.osMachine ? `<div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;border-bottom:1px solid #333;padding-bottom:8px;"><b style="color:var(--text-primary);font-weight:600;">${node.osUser}</b> @ ${node.osMachine}</div>` : ''}
        <div style="font-size:11px;color:#666;margin-bottom:12px;font-family:monospace;display:flex;justify-content:space-between;">
            <span>v${node.appVersion || 'Unknown'}</span>
            <span>Uptime: ${formatUptime(node.connectedAt)}</span>
        </div>
        
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
            <div style="background:#1a1a1a;padding:8px;border-radius:8px;border:1px solid #2a2a2a;">
                <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:2px;">Hits</div>
                <div style="font-size:16px;color:var(--text-primary);font-weight:600;">${node.hits || 0}</div>
            </div>
            <div style="background:#1a1a1a;padding:8px;border-radius:8px;border:1px solid #2a2a2a;">
                <div style="font-size:10px;color:var(--text-secondary);text-transform:uppercase;margin-bottom:2px;">Speed</div>
                <div style="font-size:16px;color:#6366f1;font-weight:600;">${speed} <span style="font-size:11px;color:#555;">/m</span></div>
            </div>
        </div>

        ${pct > 0 ? `
        <div style="margin-top:auto;">
            <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-secondary);margin-bottom:4px;">
                <span>Progress</span>
                <span>${node.checked} / ${node.total}</span>
            </div>
            <div style="background:#222;border-radius:4px;height:4px;overflow:hidden;">
                <div style="height:100%;background:#6366f1;width:${pct}%;border-radius:4px;transition:width 0.3s;"></div>
            </div>
        </div>` : '<div style="margin-top:auto;font-size:11px;color:#555;text-align:center;">No active task</div>'}
    `;

    const actions = document.createElement('div');
    actions.className = 'quick-actions';
    actions.innerHTML = `
        <button class="icon-btn" title="View Details" onclick="event.stopPropagation(); window.openModalFromDOM('${node.ip}')" style="background:#222;border:1px solid #444;width:30px;height:30px;padding:5px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg></button>
    `;

    div.appendChild(actions);
    div.addEventListener('click', () => openModal(node));
    container.appendChild(div);
}

window.openModalFromDOM = function (ip) {
    const node = [...checkingNodes, ...idleNodes, ...offlineNodes].find(n => n.ip === ip);
    if (node) openModal(node);
};

function renderGrid() {
    const grid = document.getElementById('nodes-grid');
    if (!grid) return;

    let allNodes = [...checkingNodes, ...idleNodes, ...offlineNodes];

    // KPIs
    document.getElementById('nkpi-total').textContent = allNodes.length;
    let globalSpeed = 0;
    checkingNodes.forEach(n => globalSpeed += calcNodeSpeed(n.ip));
    document.getElementById('nkpi-speed').innerHTML = `${globalSpeed}<span style="font-size:14px;color:#555;"> /m</span>`;

    let topHits = 0;
    let topNodeIP = '—';
    allNodes.forEach(n => {
        if ((n.hits || 0) > topHits) {
            topHits = n.hits;
            topNodeIP = n.ip;
        }
    });
    document.getElementById('nkpi-top-ip').textContent = topNodeIP;
    document.getElementById('nkpi-top-hits').textContent = topHits;

    // Filter
    if (currentNodeFilter !== 'All') {
        if (currentNodeFilter === 'Checking') allNodes = allNodes.filter(n => n.isChecking);
        else if (currentNodeFilter === 'Idle') allNodes = allNodes.filter(n => !n.isChecking && (!n.status || !n.status.toLowerCase().includes('offline')));
        else if (currentNodeFilter === 'Offline') allNodes = allNodes.filter(n => n.status && n.status.toLowerCase().includes('offline'));
    }

    // Search
    if (currentNodeSearch.trim() !== '') {
        const q = currentNodeSearch.trim();
        allNodes = allNodes.filter(n =>
            (n.ip && n.ip.toLowerCase().includes(q)) ||
            (n.osUser && n.osUser.toLowerCase().includes(q)) ||
            (n.osMachine && n.osMachine.toLowerCase().includes(q))
        );
    }

    grid.innerHTML = '';
    if (allNodes.length === 0) {
        grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;color:var(--text-secondary);padding:40px;">No nodes found matching filters.</div>';
    } else {
        allNodes.forEach(n => createNodeCard(n, grid));
    }
}

// ── Modal ─────────────────────────────────────────────────────────────────────
let modalSpeedHistory = [];
function openModal(node) {
    currentIP = node.ip;
    document.getElementById('modal-ip').innerText = node.ip;
    document.getElementById('modal-version-badge').innerText = node.appVersion ? `v${node.appVersion}` : '';
    document.getElementById('modal-app-version').innerText = node.appVersion || '—';
    let statusText = node.isChecking ? 'Active Checking' : 'Idle';
    if (node.status) statusText = node.status;
    document.getElementById('modal-status').innerText = statusText;
    document.getElementById('modal-uptime').innerText = formatUptime(node.connectedAt);
    document.getElementById('modal-progress').innerText = node.isChecking ? `${node.checked} / ${node.total}` : 'N/A';
    document.getElementById('modal-hits').innerText = node.hits || 0;
    const pct = node.isChecking && node.total > 0 ? Math.floor((node.checked / node.total) * 100) : 0;
    document.getElementById('modal-bar').style.width = `${pct}%`;
    renderLogs(node);

    // Node accounts
    const nodeAccounts = globalLiveAccounts.filter(a => a.ip === node.ip);
    const ag = document.getElementById('modal-accounts-grid');
    if (!nodeAccounts.length) {
        ag.innerHTML = '<div style="color:var(--text-secondary);font-size:13px;padding:10px;">No accounts found submitted by this IP.</div>';
    } else {
        ag.innerHTML = '';
        nodeAccounts.forEach(acc => {
            const cs = getCardStyle(acc.type);
            const d = document.createElement('div');
            d.style.cssText = `border:1px solid ${cs.border};border-radius:8px;padding:10px;margin-bottom:10px;background:var(--bg-main);`;
            d.innerHTML = `<div style="font-size:12px;color:${cs.color};margin-bottom:5px;display:flex;justify-content:space-between;"><b>${acc.type || 'Hit'}</b><span style="color:#666;">${timeAgo(acc.timestamp)}</span></div><div style="font-family:monospace;font-size:12px;color:#fff;word-break:break-all;">${acc.email}:<span style="color:#888;">${acc.pass}</span></div>`;
            ag.appendChild(d);
        });
    }

    // Mini speed spark chart inside modal
    const samples = nodeSpeedSamples[node.ip] || [];
    if (samples.length >= 2) {
        const speeds = [];
        for (let i = 1; i < samples.length; i++) {
            const dt = samples[i].ts - samples[i - 1].ts;
            const dc = samples[i].checked - samples[i - 1].checked;
            speeds.push(dt > 0 ? Math.round((dc / dt) * 60) : 0);
        }
        const ctx = document.getElementById('modal-speed-chart').getContext('2d');
        if (modalSpeedChart) modalSpeedChart.destroy();
        modalSpeedChart = new Chart(ctx, {
            type: 'line',
            data: {
                labels: speeds.map((_, i) => i === speeds.length - 1 ? 'Now' : `${speeds.length - 1 - i}x`),
                datasets: [{ data: speeds, borderColor: '#6366f1', backgroundColor: '#6366f118', borderWidth: 2, tension: 0.4, pointRadius: 0, fill: true }]
            },
            options: {
                responsive: true, maintainAspectRatio: false, animation: false,
                plugins: { legend: { display: false }, tooltip: { enabled: false } },
                scales: {
                    x: { display: false },
                    y: { display: false, beginAtZero: true }
                }
            }
        });
    }

    // Ban button
    const btn = document.getElementById('btn-ban');
    if (bannedIPs[node.ip]) { btn.innerHTML = btn.innerHTML.replace('Ban IP', 'Unban IP'); }
    else { btn.innerHTML = btn.innerHTML.replace('Unban IP', 'Ban IP'); }

    modalOverlay.classList.add('open');
}
function renderLogs(node) {
    const box = document.getElementById('modal-logs-box');
    if (!node.logs || !node.logs.length) { box.innerHTML = 'Waiting for logs...'; return; }
    box.innerHTML = node.logs.join('\n');
    box.scrollTop = box.scrollHeight;
}

// ════════════════════════════════════════════════════════════════════════════
// DATA FETCHING
// ════════════════════════════════════════════════════════════════════════════

async function fetchBans() {
    try {
        const data = await fetch(`${FIREBASE_URL}/banned_ips.json`).then(r => r.json());
        bannedIPs = {};
        if (data) Object.values(data).forEach(ip => bannedIPs[ip] = true);
    } catch { }
}

async function fetchData() {
    try {
        const data = await fetch(`${FIREBASE_URL}/presence.json`).then(r => r.json());
        checkingNodes = []; idleNodes = []; offlineNodes = []; onlineNodes = [];
        let totalChecked = 0;
        const now = Math.floor(Date.now() / 1000);
        if (data) {
            Object.values(data).forEach(node => {
                let n;
                try { n = typeof node === 'string' ? JSON.parse(node) : node; } catch { return; }
                if (n && n.timestamp) {
                    if (now - n.timestamp <= PRESENCE_TTL_SECONDS && n.status !== 'Offline') {
                        onlineNodes.push(n);
                        if (n.isChecking) { checkingNodes.push(n); totalChecked += n.checked || 0; }
                        else idleNodes.push(n);
                    } else { n.status = 'Offline'; offlineNodes.push(n); }
                }
            });
        }

        // KPI updates
        document.getElementById('dash-online').textContent = onlineNodes.length;
        document.getElementById('dash-checked').textContent = totalChecked;
        document.getElementById('dash-checking').textContent = checkingNodes.length;
        document.getElementById('dash-idle').textContent = idleNodes.length;
        updateTrends(onlineNodes.length, totalChecked, globalLiveAccounts.length);

        if (onlineNodes.length > 0) {
            globalStats.textContent = `${onlineNodes.length} Node(s) Online — ${checkingNodes.length} checking`;
            globalStats.style.color = '#22c55e';
        } else {
            globalStats.textContent = '0 Nodes Online. Awaiting connections...';
            globalStats.style.color = 'var(--text-secondary)';
        }

        sampleSpeeds();
        renderGrid();
        updateSpeedChart();
        updateProgressChart();

        // Live-refresh modal if open
        if (currentIP && modalOverlay.classList.contains('open')) {
            const activeNode = [...onlineNodes, ...offlineNodes].find(n => n.ip === currentIP);
            if (activeNode) {
                document.getElementById('modal-status').innerText = activeNode.isChecking ? 'Active Checking' : (activeNode.status || 'Idle');
                document.getElementById('modal-uptime').innerText = formatUptime(activeNode.connectedAt);
                document.getElementById('modal-progress').innerText = activeNode.isChecking ? `${activeNode.checked} / ${activeNode.total}` : 'N/A';
                document.getElementById('modal-hits').innerText = activeNode.hits || 0;
                const pp = activeNode.isChecking && activeNode.total > 0 ? Math.floor((activeNode.checked / activeNode.total) * 100) : 0;
                document.getElementById('modal-bar').style.width = `${pp}%`;
                renderLogs(activeNode);
                // Receipt status
                const safeIp = currentIP.replace(/\./g, '_');
                fetch(`${FIREBASE_URL}/commands/messages_status_${safeIp}.json`).then(r => r.json()).then(d => {
                    const si = document.getElementById('msg-status-indicator');
                    if (d && si) {
                        const pts = d.split(':');
                        if (pts.length > 1) {
                            si.innerText = pts[1];
                            si.style.color = pts[1].includes('Delivered') ? '#eab308' : pts[1].includes('Read') ? '#22c55e' : '#94a3b8';
                        }
                    } else if (si) { si.innerText = 'No pending messages'; si.style.color = '#dbdee1'; }
                }).catch(() => { });
            }
        }
    } catch (e) { console.error(e); }
}

async function fetchLiveAccounts() {
    try {
        const data = await fetch(`${FIREBASE_URL}/live_accounts.json`).then(r => r.json());
        if (!data) { globalLiveAccounts = []; renderLiveAccounts(); updateCharts(); return; }
        const now = Math.floor(Date.now() / 1000), twoDays = 48 * 3600;
        let accounts = [];
        for (const [key, v] of Object.entries(data)) {
            const obj = typeof v === 'string' ? JSON.parse(v) : v;
            if (now - obj.timestamp > twoDays) fetch(`${FIREBASE_URL}/live_accounts/${key}.json`, { method: 'DELETE' });
            else accounts.push({ key, ...obj });
        }
        accounts.sort((a, b) => b.timestamp - a.timestamp);
        globalLiveAccounts = accounts;
        renderLiveAccounts();
        updateCharts();
    } catch (e) { console.error('fetchLiveAccounts', e); }
}

// ════════════════════════════════════════════════════════════════════════════
// ACTION BUTTONS
// ════════════════════════════════════════════════════════════════════════════

document.getElementById('btn-delete-all').addEventListener('click', async () => {
    if (!confirm('Delete ALL accounts from the database?')) return;
    await fetch(`${FIREBASE_URL}/live_accounts.json`, { method: 'DELETE' });
    globalLiveAccounts = []; selectedKeys.clear(); renderLiveAccounts(); updateCharts();
});
document.getElementById('btn-delete-selected').addEventListener('click', async () => {
    if (!selectedKeys.size) { alert('No accounts selected.'); return; }
    if (!confirm(`Delete ${selectedKeys.size} selected account(s)?`)) return;
    await Promise.all([...selectedKeys].map(k => fetch(`${FIREBASE_URL}/live_accounts/${k}.json`, { method: 'DELETE' })));
    globalLiveAccounts = globalLiveAccounts.filter(a => !selectedKeys.has(a.key));
    selectedKeys.clear(); renderLiveAccounts(); updateCharts();
});
document.getElementById('btn-kill-all').addEventListener('click', async () => {
    if (confirm('DANGER: Kill ALL active checker processes?')) {
        const ts = Math.floor(Date.now() / 1000);
        await fetch(`${FIREBASE_URL}/commands/global_kill.json`, { method: 'PUT', body: JSON.stringify(ts) });
        alert('Global Kill issued!');
    }
});
document.getElementById('btn-ban').addEventListener('click', async () => {
    if (!currentIP) return;
    const key = currentIP.replace(/\./g, '_');
    if (bannedIPs[currentIP]) {
        await fetch(`${FIREBASE_URL}/banned_ips/${key}.json`, { method: 'DELETE' });
    } else {
        await fetch(`${FIREBASE_URL}/banned_ips/${key}.json`, { method: 'PUT', body: JSON.stringify(currentIP) });
    }
    fetchBans();
});
document.getElementById('btn-kill').addEventListener('click', async () => {
    if (!currentIP || !confirm(`Kill process at ${currentIP}?`)) return;
    const ts = Math.floor(Date.now() / 1000);
    const safeIp = currentIP.replace(/\./g, '_');
    await fetch(`${FIREBASE_URL}/commands/kill/${safeIp}.json`, { method: 'PUT', body: JSON.stringify(ts) });
    alert(`Kill command sent to ${currentIP}`);
});

// ── Chart controls ────────────────────────────────────────────────────────────
document.getElementById('btn-chart-refresh').addEventListener('click', fetchLiveAccounts);
document.getElementById('chart-time-filter').addEventListener('change', e => {
    timeInterval = e.target.value;
    localStorage.setItem('usmc_time_interval', timeInterval);
    updateCharts();
});
document.getElementById('btn-chart-download').addEventListener('click', () => {
    if (!globalLiveAccounts.length) { alert('No data to download.'); return; }
    let csv = 'Type,Email,Password,Date,Extra\n';
    globalLiveAccounts.forEach(acc => {
        const d = new Date(acc.timestamp * 1000).toLocaleString();
        const safe = s => `"${(s || '').replace(/"/g, '""')}"`;
        csv += `${safe(acc.type)},${safe(acc.email)},${safe(acc.pass)},${d},${safe(acc.extra)}\n`;
    });
    const a = document.createElement('a');
    a.href = 'data:text/csv;charset=utf-8,' + encodeURI(csv);
    a.download = `usmc_${Math.floor(Date.now() / 1000)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
});
let paletteIndex = 0;
const palettes = [
    { hits: '#22c55e', hypixel: '#d97706', xgpu: '#a855f7', xgp: '#3b82f6' },
    { hits: '#06b6d4', hypixel: '#f43f5e', xgpu: '#8b5cf6', xgp: '#10b981' },
    { hits: '#fbbf24', hypixel: '#60a5fa', xgpu: '#34d399', xgp: '#f472b6' }
];
document.getElementById('btn-chart-palette').addEventListener('click', () => {
    paletteIndex = (paletteIndex + 1) % palettes.length;
    const p = palettes[paletteIndex];
    Object.assign(C, p);
    if (activityChart) { activityChart.destroy(); activityChart = null; }
    if (typesChart) { typesChart.destroy(); typesChart = null; }
    updateCharts();
});
document.getElementById('btn-reset-stats').addEventListener('click', async () => {
    if (!confirm('RESET all stats and wipe the entire database? Irreversible!')) return;
    await fetch(`${FIREBASE_URL}/live_accounts.json`, { method: 'DELETE' });
    globalLiveAccounts = []; selectedKeys.clear(); renderLiveAccounts(); updateCharts();
    alert('Wiped successfully.');
});

// ── Status Card ───────────────────────────────────────────────────────────────
document.querySelectorAll('.status-tab').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.status-tab').forEach(b => {
            b.style.background = 'transparent'; b.style.color = 'var(--text-secondary)';
        });
        btn.style.background = '#333'; btn.style.color = '#fff';
        document.querySelectorAll('.stab-content').forEach(c => c.style.display = 'none');
        document.getElementById('stab-' + btn.dataset.stab).style.display = 'flex';
    });
});

function setStatusLED(mode) {
    const led = document.getElementById('status-led'), lbl = document.getElementById('status-led-label');
    const map = { online: { color: '#22c55e', text: 'Online' }, offline: { color: '#ef4444', text: 'Maintenance' }, update: { color: '#eab308', text: 'Update Required' } };
    const s = map[mode] || map.online;
    led.style.background = s.color; led.style.boxShadow = `0 0 8px ${s.color}`; lbl.innerText = s.text;
}

document.getElementById('btn-save-app-status').addEventListener('click', async () => {
    const mode = document.getElementById('app-status-mode').value;
    const config = {
        mode,
        maintenance: { message: document.getElementById('app-status-msg').value, estimated: document.getElementById('app-est-time').value },
        update: { version: document.getElementById('app-new-version').value || '', url: document.getElementById('app-new-link').value || '', force: document.getElementById('app-force-update').checked, changelog: document.getElementById('app-changelog').value || '' },
        broadcast: { message: '', type: 'info' },
        timestamp: Math.floor(Date.now() / 1000)
    };
    try { await fetch(`${FIREBASE_URL}/app_config.json`, { method: 'PUT', body: JSON.stringify(config) }); setStatusLED(mode); alert('Status pushed!'); }
    catch { alert('Failed to push status.'); }
});

document.getElementById('btn-save-update').addEventListener('click', async () => {
    let config = await fetch(`${FIREBASE_URL}/app_config.json`).then(r => r.json()) || {};
    config.mode = 'update';
    config.update = { version: document.getElementById('app-new-version').value, url: document.getElementById('app-new-link').value, force: document.getElementById('app-force-update').checked, changelog: document.getElementById('app-changelog').value };
    config.timestamp = Math.floor(Date.now() / 1000);
    try { await fetch(`${FIREBASE_URL}/app_config.json`, { method: 'PUT', body: JSON.stringify(config) }); setStatusLED('update'); alert('Update config pushed!'); }
    catch { alert('Failed.'); }
});

document.getElementById('btn-send-broadcast').addEventListener('click', async () => {
    const msg = document.getElementById('broadcast-msg').value.trim();
    if (!msg) { alert('Enter a message.'); return; }
    let config = await fetch(`${FIREBASE_URL}/app_config.json`).then(r => r.json()) || {};
    config.broadcast = { message: msg, type: document.getElementById('broadcast-type').value, image: document.getElementById('broadcast-img').value, timestamp: Math.floor(Date.now() / 1000) };
    try { await fetch(`${FIREBASE_URL}/app_config.json`, { method: 'PUT', body: JSON.stringify(config) }); document.getElementById('broadcast-msg').value = ''; alert('Broadcast sent!'); }
    catch { alert('Failed.'); }
});

async function fetchAppConfig() {
    try {
        const cfg = await fetch(`${FIREBASE_URL}/app_config.json`).then(r => r.json());
        if (!cfg) return;
        setStatusLED(cfg.mode || 'online');
        document.getElementById('app-status-mode').value = cfg.mode || 'online';
        if (cfg.maintenance) { document.getElementById('app-status-msg').value = cfg.maintenance.message || ''; document.getElementById('app-est-time').value = cfg.maintenance.estimated || ''; }
        if (cfg.update) { document.getElementById('app-new-version').value = cfg.update.version || ''; document.getElementById('app-new-link').value = cfg.update.url || ''; document.getElementById('app-force-update').checked = !!cfg.update.force; document.getElementById('app-changelog').value = cfg.update.changelog || ''; }
    } catch { }
}

async function updateOutdatedCount() {
    try {
        const [pres, cfg] = await Promise.all([fetch(`${FIREBASE_URL}/presence.json`).then(r => r.json()), fetch(`${FIREBASE_URL}/app_config.json`).then(r => r.json())]);
        const reqVer = cfg?.update?.version || '1.0.0';
        let count = 0;
        if (pres) Object.values(pres).forEach(n => { if ((n.appVersion || '1.0.0') < reqVer) count++; });
        document.getElementById('outdated-node-count').innerText = count;
    } catch { }
}

// ── Message modal ─────────────────────────────────────────────────────────────
document.getElementById('msg-method').addEventListener('change', e =>
    document.getElementById('notification-options').style.display = e.target.value === 'notification' ? 'flex' : 'none');

document.getElementById('btn-send-msg').addEventListener('click', async () => {
    if (!currentIP) return;
    const text = document.getElementById('msg-text').value.trim();
    if (!text) { alert('Enter a message.'); return; }
    const payload = { timestamp: Math.floor(Date.now() / 1000), targetIP: currentIP, method: document.getElementById('msg-method').value, text, type: document.getElementById('msg-type').value, image: document.getElementById('msg-img').value };
    const safeIP = currentIP.replace(/\./g, '_');
    try {
        await fetch(`${FIREBASE_URL}/commands/messages_status_${safeIP}.json`, { method: 'PUT', body: JSON.stringify(`${payload.timestamp}:Pending Delivery...`) });
        await fetch(`${FIREBASE_URL}/commands/messages_${safeIP}.json`, { method: 'PUT', body: JSON.stringify(payload) });
        document.getElementById('msg-text').value = '';
        alert('Message sent to ' + currentIP);
    } catch { alert('Failed to send message.'); }
});

// Chart time filter init
if (document.getElementById('chart-time-filter')) {
    document.getElementById('chart-time-filter').value = timeInterval;
}

// ════════════════════════════════════════════════════════════════════════════
// BOOT
// ════════════════════════════════════════════════════════════════════════════
fetchBans().then(fetchData);
fetchLiveAccounts();
fetchAppConfig();
setInterval(fetchData, 3000);
setInterval(fetchBans, 15000);
setInterval(fetchLiveAccounts, 6000);
setInterval(updateOutdatedCount, 10000);
switchSection(localStorage.getItem('usmc_active_section') || 'section-dashboard');

// ════════════════════════════════════════════════════════════════════════════
// ── News Broadcast Engine ──
// ════════════════════════════════════════════════════════════════════════════

let globalNewsData = {};

async function fetchNews() {
    try {
        const res = await fetch(`${FIREBASE_URL}/news.json`);
        globalNewsData = await res.json() || {};
        renderNewsGrid();
    } catch { }
}

function getBadgeSVG(type, color) {
    const s = 14;
    if (type === 'IMPORTANT') return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`;
    if (type === 'UPDATE') return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="3"><polyline points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polyline></svg>`;
    if (type === 'FIX') return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>`;
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.5"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="16"></line><line x1="8" y1="12" x2="16" y2="12"></line></svg>`; // NEW/Default
}

function renderNewsGrid() {
    const grid = document.getElementById('news-grid');
    if (!grid) return;

    grid.innerHTML = '';
    const items = Object.entries(globalNewsData).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));

    if (items.length === 0) {
        grid.innerHTML = `<p style="color:var(--text-secondary);font-size:13px;grid-column:1/-1;">No broadcasts are currently live on the network.</p>`;
        return;
    }

    items.forEach(([id, news]) => {
        const dateStr = news.ts ? new Date(news.ts).toLocaleString() : 'Unknown Data';
        let badgeColor = 'rgba(99,102,241,0.2)';
        let badgeText = '#6366f1';
        if (news.badge === 'UPDATE') { badgeColor = 'rgba(234,179,8,0.2)'; badgeText = '#eab308'; }
        if (news.badge === 'IMPORTANT') { badgeColor = 'rgba(239,68,68,0.2)'; badgeText = '#ef4444'; }
        if (news.badge === 'NEW') { badgeColor = 'rgba(34,197,94,0.2)'; badgeText = '#22c55e'; }

        const card = document.createElement('div');
        card.className = 'user-card';
        card.dataset.id = id;
        card.style.display = 'flex';
        card.style.flexDirection = 'column';
        card.style.gap = '16px';

        card.innerHTML = `
            ${news.image ? `<div style="width:100%;height:140px;border-radius:8px;overflow:hidden;background:#111;"><img src="${news.image}" style="width:100%;height:100%;object-fit:cover;"></div>` : ''}
            <div>
                <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px;">
                    <h4 style="margin:0;font-size:16px;color:var(--text-primary);">${news.title || 'Untitled'}</h4>
                    <span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:4px;background:${badgeColor};color:${badgeText};display:flex;align-items:center;gap:4px;">
                        ${getBadgeSVG(news.badge, badgeText)} ${news.badge || 'INFO'}
                    </span>
                </div>
                <p style="font-size:13px;color:var(--text-secondary);margin:0;line-height:1.5;">${news.desc || ''}</p>
            </div>
            <div style="margin-top:auto;padding-top:12px;border-top:1px solid var(--border-color);display:flex;justify-content:space-between;align-items:center;">
                <div style="font-size:11px;color:var(--text-secondary);display:flex;gap:12px;">
                    <span><span style="color:#fff;">${news.views || 0}</span> Views</span>
                    <span><span style="color:#ef4444;">${news.likes || 0}</span> Likes</span>
                    <span>${dateStr}</span>
                </div>
                <div style="display:flex;gap:6px;">
                    <button class="icon-btn btn-edit-news" data-id="${id}" title="Edit Broadcast" style="color:var(--primary);">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    </button>
                    <button class="icon-btn text-danger btn-del-news" data-id="${id}" title="Delete Broadcast">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    </button>
                </div>
            </div>
        `;
        grid.appendChild(card);
    });

    document.querySelectorAll('.btn-del-news').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const btnEl = e.currentTarget;
            const id = btnEl.getAttribute('data-id');
            if (confirm('Are you sure you want to permanently delete this broadcast?')) {
                await fetch(`${FIREBASE_URL}/news/${id}.json`, { method: 'DELETE' });
                fetchNews();
            }
        });
    });

    document.querySelectorAll('.btn-edit-news').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const id = e.currentTarget.getAttribute('data-id');
            loadNewsIntoEditor(id);
        });
    });
}

function loadNewsIntoEditor(id) {
    const news = globalNewsData[id];
    if (!news) return;

    document.getElementById('news-id-edit').value = id;
    document.getElementById('news-title').value = news.title || '';
    document.getElementById('news-image').value = news.image || '';
    document.getElementById('news-desc').value = news.desc || '';
    document.getElementById('news-badge').value = news.badge || 'NEW';

    document.getElementById('news-editor-title').innerText = 'Edit Broadcast';
    document.getElementById('publish-text').innerText = 'Save Changes';
    document.getElementById('btn-cancel-edit').style.display = 'block';

    document.getElementById('section-news').scrollIntoView({ behavior: 'smooth' });
}

function cancelNewsEdit() {
    document.getElementById('news-id-edit').value = '';
    document.getElementById('news-title').value = '';
    document.getElementById('news-image').value = '';
    document.getElementById('news-desc').value = '';
    document.getElementById('news-badge').value = 'NEW';

    document.getElementById('news-editor-title').innerText = 'Publish New Broadcast';
    document.getElementById('publish-text').innerText = 'Push to Network';
    document.getElementById('btn-cancel-edit').style.display = 'none';
}

document.getElementById('btn-cancel-edit')?.addEventListener('click', cancelNewsEdit);

document.getElementById('btn-publish-news')?.addEventListener('click', async () => {
    const editId = document.getElementById('news-id-edit').value;
    const title = document.getElementById('news-title').value.trim();
    const badge = document.getElementById('news-badge').value;
    const image = document.getElementById('news-image').value.trim();
    const desc = document.getElementById('news-desc').value.trim();

    if (!title || !desc) return alert('Title and Description are required!');

    document.getElementById('btn-publish-news').disabled = true;
    const originalText = document.getElementById('publish-text').innerText;
    document.getElementById('publish-text').innerText = editId ? 'Saving...' : 'Pushing...';

    try {
        if (editId) {
            await fetch(`${FIREBASE_URL}/news/${editId}.json`, {
                method: 'PATCH',
                body: JSON.stringify({ title, badge, image, desc })
            });
            cancelNewsEdit();
        } else {
            await fetch(`${FIREBASE_URL}/news.json`, {
                method: 'POST',
                body: JSON.stringify({
                    title, badge, image, desc, views: 0, likes: 0, ts: Date.now()
                })
            });
            cancelNewsEdit();
        }
        fetchNews();
    } catch (e) {
        alert('Failed: ' + e.message);
    }

    document.getElementById('btn-publish-news').disabled = false;
    document.getElementById('publish-text').innerText = originalText;
});

// Periodic refresh of news view count natively
setInterval(fetchNews, 15000);
fetchNews();

// ════════════════════════════════════════════════════════════════════════════
// ── Global Notify All Engine ──
// ════════════════════════════════════════════════════════════════════════════
document.getElementById('btn-notify-all')?.addEventListener('click', async () => {
    const title = document.getElementById('notify-title').value.trim();
    const msg = document.getElementById('notify-msg').value.trim();
    const type = document.getElementById('notify-type').value;

    if (!title || !msg) {
        alert('Please provide both a title and a message.');
        return;
    }

    const btn = document.getElementById('btn-notify-all');
    const status = document.getElementById('notify-status');
    btn.disabled = true;
    btn.innerHTML = 'Sending...';

    const payload = {
        title,
        text: msg,
        type,
        timestamp: Math.floor(Date.now() / 1000)
    };

    try {
        await fetch(`${FIREBASE_URL}/commands/notify_all.json`, {
            method: 'PUT',
            body: JSON.stringify(payload)
        });

        // Add to local history view
        const hist = document.getElementById('notify-history');
        if (hist.innerHTML.includes('No broadcasts')) hist.innerHTML = '';

        const div = document.createElement('div');
        div.style.cssText = 'background:#1e1e1e;border:1px solid #333;border-radius:8px;padding:12px;margin-bottom:8px;';
        div.innerHTML = `
            <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                <strong style="color:var(--text-primary);font-size:13px;">${title}</strong>
                <span style="font-size:11px;color:var(--text-secondary);">Just now</span>
            </div>
            <div style="font-size:12px;color:#a0a0a0;">${msg}</div>
            <div style="margin-top:6px;font-size:11px;color:#a78bfa;font-family:monospace;">Targeted all active nodes • Type: ${type}</div>
        `;
        hist.prepend(div);

        document.getElementById('notify-title').value = '';
        document.getElementById('notify-msg').value = '';
        status.style.display = 'block';
        status.innerText = `Sent successfully at ${new Date().toLocaleTimeString()}`;

        setTimeout(() => { status.style.display = 'none'; }, 4000);
    } catch {
        alert('Failed to send notification.');
    }

    btn.disabled = false;
    btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg> Send to All Nodes`;
});

// Sync the active online nodes counter in the notify panel
setInterval(() => {
    const el = document.getElementById('notify-online-count');
    const mainEl = document.getElementById('dash-online');
    if (el && mainEl) el.innerText = mainEl.innerText;
}, 3000);

