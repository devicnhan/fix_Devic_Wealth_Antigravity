// @ts-nocheck
import {
  bootOfflineStorage,
  ensureRecordIds,
  mirrorStateToLocalStorage,
  persistOfflineState,
  saveBackupSnapshot,
  stripSecretsForBackup,
} from '../pwa/db';
import { OfflineSyncEngine } from '../pwa/syncQueue';
import {
  createPreImportAndRestore,
  getBackupList,
  restoreFromSnapshotId,
  validateBackupJsonText,
} from '../pwa/backupRestore';
import {
  showConflictResolutionModal,
  showImportBackupConfirmModal,
  showPwaConfirmModal,
  showPwaPromptModal,
} from '../pwa/modals';

    const STORAGE_KEY = 'devic_wealth_dashboard_v2';

    // Remap icons that some Lucide builds do not ship
    const LUCIDE_ICON_FALLBACKS = {
      'message-square-sparkles': 'message-square',
      'bot-message-square': 'message-square',
      'candlestick-chart': 'bar-chart-2',
      'chart-candlestick': 'bar-chart-2'
    };
    function safeCreateIcons() {
      if (!window.lucide || typeof lucide.createIcons !== 'function') return;
      try {
        document.querySelectorAll('[data-lucide]').forEach(el => {
          const name = el.getAttribute('data-lucide');
          if (name && LUCIDE_ICON_FALLBACKS[name]) el.setAttribute('data-lucide', LUCIDE_ICON_FALLBACKS[name]);
        });
        lucide.createIcons();
      } catch (e) {
        console.info('lucide icons skipped', e && e.message);
      }
    }


    const DEFAULT_PRICE_ENGINE = {
      enableApi: true,
      corsProxy: '',
      enableFeed: false,
      feedUrl: '',
      refreshIntervalMs: 0,
      lastUpdated: null,
      status: 'idle',
      statusMessage: 'Sẵn sàng đồng bộ giá'
    };

    function createInitialMonthSnapshot() {
      const now = new Date();
      const id = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
      const label = 'Tháng ' + String(now.getMonth() + 1).padStart(2, '0') + '/' + now.getFullYear();
      return {
        id,
        label,
        cash: 0,
        gold: 0,
        insurance: 0,
        savings: 0,
        bonds: 0,
        stocks: 0,
        fundTcbs: 0,
        fundTopi: 0,
        crypto: 0,
        note: ''
      };
    }

    const LEGACY_INVALID_GEMINI_MODELS = new Set([
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-3.5-flash-lite',
      'gemini-3-flash-preview'
    ]);

    function createEmptyDefaultData() {
      const firstMonth = createInitialMonthSnapshot();
      return {
        selectedMonthId: firstMonth.id,
        coreSheetUrl: '',
        stockSheetUrl: '',
        ai: { model: 'gemini-2.5-flash-lite', key: '', useSearch: false, speedMode: 'priority', backupToSheet: true },
        sync: { url: '', token: '', auto: true },
        meta: { updatedAt: 0 },
        priceEngine: { ...DEFAULT_PRICE_ENGINE },
        monthlyAssets: [firstMonth],
        openPositions: [],
        realizedStats: {
          netProfit: 0,
          grossProfit: 0,
          totalWins: 0,
          totalLosses: 0
        },
        tradeLog: [],
        dividends: [],
        screenedCore: [],
        profile: { goals: '', risk: '', notes: '', insights: [] }
      };
    }

    const DEFAULT_DATA = createEmptyDefaultData();

    const SCREENED_DIVIDEND_CORE = [];

    const DIVIDEND_12MONTH_CALENDAR = [
      { monthNum: 1, month: 'Tháng 1', tip: 'Theo dõi các mã chia cổ tức đầu năm' },
      { monthNum: 2, month: 'Tháng 2', tip: 'Cập nhật lịch chốt quyền quý 1' },
      { monthNum: 3, month: 'Tháng 3', tip: 'Mùa Đại hội cổ đông thường niên' },
      { monthNum: 4, month: 'Tháng 4', tip: 'Giai đoạn công bố kế hoạch cổ tức năm' },
      { monthNum: 5, month: 'Tháng 5', tip: 'Cao điểm chi trả cổ tức đợt 1' },
      { monthNum: 6, month: 'Tháng 6', tip: 'Cao điểm cổ tức tiền mặt & cổ phiếu thưởng' },
      { monthNum: 7, month: 'Tháng 7', tip: 'Dòng tiền cổ tức giữa năm' },
      { monthNum: 8, month: 'Tháng 8', tip: 'Các doanh nghiệp lớn tạm ứng đợt 1' },
      { monthNum: 9, month: 'Tháng 9', tip: 'Theo dõi các mã trả cổ tức ổn định quý 3' },
      { monthNum: 10, month: 'Tháng 10', tip: 'Dòng tiền đầu quý 4' },
      { monthNum: 11, month: 'Tháng 11', tip: 'Tạm ứng cổ tức cuối năm' },
      { monthNum: 12, month: 'Tháng 12', tip: 'Khóa sổ dòng tiền cổ tức cả năm' }
    ];

    // In-memory fallback when localStorage is blocked (file:// sandbox, private mode, iframe)
    let memoryStore = null;
    let storageMode = 'local'; // 'local' | 'memory'
    function canUseLocalStorage() {
      try {
        const k = '__devic_ls_test__';
        window.localStorage.setItem(k, '1');
        window.localStorage.removeItem(k);
        return true;
      } catch (e) {
        return false;
      }
    }
    function normalizeLoaded(parsed) {
      parsed.priceEngine = { ...DEFAULT_PRICE_ENGINE, ...(parsed.priceEngine || {}) };
      parsed.ai = { model: 'gemini-2.5-flash-lite', key: '', useSearch: false, speedMode: 'priority', backupToSheet: true, ...(parsed.ai || {}) };
      if (!parsed.ai.model || LEGACY_INVALID_GEMINI_MODELS.has(String(parsed.ai.model).trim())) {
        parsed.ai.model = 'gemini-2.5-flash-lite';
      }
      if (parsed.ai.useSearch === undefined) parsed.ai.useSearch = false;
      if (parsed.ai.backupToSheet === undefined) parsed.ai.backupToSheet = true;
      parsed.sync = { url: '', token: '', auto: true, ...(parsed.sync || {}) };
      parsed.meta = parsed.meta || { updatedAt: 0 };
      parsed.realizedStats = parsed.realizedStats || { netProfit: 0, grossProfit: 0, totalWins: 0, totalLosses: 0 };
      parsed.tradeLog = Array.isArray(parsed.tradeLog) ? parsed.tradeLog : [];
      parsed.dividends = Array.isArray(parsed.dividends) ? parsed.dividends : [];
      parsed.profile = parsed.profile || {};
      if (!Array.isArray(parsed.screenedCore)) parsed.screenedCore = [];
      parsed.coreSheetUrl = parsed.coreSheetUrl || '';
      parsed.stockSheetUrl = parsed.stockSheetUrl || '';
      parsed.openPositions = (parsed.openPositions || []).map(p => ({
        ...p,
        refPrice: p.refPrice || p.marketPrice,
        priceSource: p.priceSource || 'Tham chiếu'
      }));
      return parsed;
    }
    function loadData() {
      const fresh = () => JSON.parse(JSON.stringify(DEFAULT_DATA));
      if (!canUseLocalStorage()) {
        storageMode = 'memory';
        if (memoryStore && Array.isArray(memoryStore.monthlyAssets) && Array.isArray(memoryStore.openPositions)) {
          return normalizeLoaded(memoryStore);
        }
        console.info('localStorage unavailable — using in-memory session data (defaults).');
        memoryStore = fresh();
        return memoryStore;
      }
      storageMode = 'local';
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            if (parsed && Array.isArray(parsed.monthlyAssets) && Array.isArray(parsed.openPositions)) {
              return normalizeLoaded(parsed);
            }
            // Corrupt / outdated shape — reset key quietly
            localStorage.removeItem(STORAGE_KEY);
            console.info('Cleared outdated localStorage payload; loading defaults.');
          } catch (parseErr) {
            try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
            console.info('Cleared unreadable localStorage payload; loading defaults.');
          }
        }
      } catch (e) {
        storageMode = 'memory';
        console.info('localStorage read failed — using in-memory session data.', e && e.name);
        memoryStore = fresh();
        return memoryStore;
      }
      return fresh();
    }

    function saveData(skipSync) {
      const now = Date.now();
      appData.meta = appData.meta || { updatedAt: 0, revision: 1, baseRevision: 1 };
      if (!skipSync) {
        appData.meta.updatedAt = now;
        appData.meta.revision = (appData.meta.revision || 1) + 1;
      }
      appData = normalizeLoaded(ensureRecordIds(appData, now));
      mirrorStateToLocalStorage(appData, aiChatHistory);
      if (typeof persistOfflineState === 'function') {
        void persistOfflineState(appData, aiChatHistory);
      }
      if (storageMode === 'memory' || !canUseLocalStorage()) {
        memoryStore = appData;
      }
      if (!skipSync && syncEngine) {
        void syncEngine.enqueuePush(appData);
      }
    }


    let appData = normalizeLoaded(JSON.parse(JSON.stringify(DEFAULT_DATA)));
    let charts = {};
    let autoRefreshTimerId = null;
    let isFetchingPrices = false;
    let isAiChatLoading = false;
    let aiChatHistory = [
      {
        role: 'assistant',
        text: 'Chào bạn! Mình là **Trợ Lý Tài Chính DEVIC Wealth**.\n\nBạn có thể bắt đầu bằng cách nhập số dư tài sản ở tab **Tháp Tài Sản**, hoặc dán link **Google Sheet** ở tab **Danh Mục Cổ Phiếu** để AI tự động đọc và nạp danh mục cho bạn. Khi có dữ liệu, hãy hỏi mình bất cứ điều gì về phân bổ vốn nhé!'
      }
    ];

    // -------------------------------------------------------------------------
    // 2. DATA PERSISTENCE & FORMATTING HELPERS
    // -------------------------------------------------------------------------
    function formatVND(val) {
      const num = Math.round(Number(val) || 0);
      return num.toLocaleString('vi-VN') + ' ₫';
    }

    function formatShortVND(val) {
      const num = Number(val) || 0;
      if (Math.abs(num) >= 1e9) return (num / 1e9).toFixed(2) + ' tỷ';
      if (Math.abs(num) >= 1e6) return (num / 1e6).toFixed(1) + ' tr';
      if (Math.abs(num) >= 1e3) return (num / 1e3).toFixed(0) + 'k';
      return num.toLocaleString('vi-VN') + ' ₫';
    }

    function showToast(message, type = 'success') {
      const container = document.getElementById('toast-container');
      if (!container) return;
      const toast = document.createElement('div');
      const bgClass = type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
          ? 'bg-slate-800 text-white'
          : 'bg-emerald-600 text-white';
      toast.className = `${bgClass} px-4 py-3 rounded-xl shadow-lg text-xs sm:text-sm font-medium flex items-center justify-between gap-3 pointer-events-auto transition-all duration-300`;
      toast.innerHTML = `<span>${message}</span>`;
      container.appendChild(toast);
      setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 300);
      }, 3200);
    }

    // -------------------------------------------------------------------------
    // 3. NAVIGATION & THEME TOGGLE
    // -------------------------------------------------------------------------
    window.switchTab = function switchTab(tabId) {
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
      const target = document.getElementById('tab-' + tabId);
      if (target) target.classList.remove('hidden');

      document.querySelectorAll('.tab-btn').forEach(btn => {
        const isActive = btn.getAttribute('data-tab') === tabId;
        const isMobileBottom = Boolean(btn.closest('#mobile-bottom-nav'));
        if (isMobileBottom) {
          if (isActive) {
            btn.classList.add('active', 'text-emerald-600', 'dark:text-emerald-400', 'bg-emerald-50/90', 'dark:bg-emerald-950/60', 'font-bold');
            btn.classList.remove('text-slate-500', 'dark:text-slate-400', 'font-semibold');
          } else {
            btn.classList.remove('active', 'text-emerald-600', 'dark:text-emerald-400', 'bg-emerald-50/90', 'dark:bg-emerald-950/60', 'font-bold');
            btn.classList.add('text-slate-500', 'dark:text-slate-400', 'font-semibold');
          }
        } else if (isActive) {
          btn.classList.add('active', 'bg-emerald-600', 'text-white', 'shadow-sm');
          btn.classList.remove('text-slate-600', 'dark:text-slate-300', 'hover:bg-slate-100', 'dark:hover:bg-slate-800');
        } else {
          btn.classList.remove('active', 'bg-emerald-600', 'text-white', 'shadow-sm');
          btn.classList.add('text-slate-600', 'dark:text-slate-300', 'hover:bg-slate-100', 'dark:hover:bg-slate-800');
        }
      });

      if (tabId === 'pyramid') {
        renderPyramidSection();
        renderNetWorthTrendChart();
      } else if (tabId === 'stocks') {
        renderStocksSection();
      } else if (tabId === 'other-assets') {
        renderDividendsSection();
      } else if (tabId === 'advisor') {
        updateAdvisorHealthScore();
        updateRebalanceSimulator();
        renderAiChatMessages();
      }
      if (window.innerWidth < 768) {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
      const floatWidget = document.getElementById('floating-ai-widget');
      if (floatWidget) {
        const hideOnAdvisor = tabId === 'advisor';
        floatWidget.classList.toggle('hidden', hideOnAdvisor);
        if (hideOnAdvisor) {
          document.getElementById('floating-ai-drawer')?.classList.add('hidden');
        }
      }
      safeCreateIcons();
    };

    window.toggleTheme = function toggleTheme() {
      const html = document.documentElement;
      const isDark = html.classList.toggle('dark');
      const icon = document.getElementById('theme-icon');
      if (icon) {
        icon.setAttribute('data-lucide', isDark ? 'sun' : 'moon');
        safeCreateIcons();
      }
      renderNetWorthTrendChart();
      renderStocksSection();
      renderDividendsSection();
    };

    // -------------------------------------------------------------------------
    // 4. ASSET PYRAMID & NET WORTH OVERVIEW (TAB 1)
    // -------------------------------------------------------------------------
    function getCurrentSnapshot() {
      return appData.monthlyAssets.find(m => m.id === appData.selectedMonthId) || appData.monthlyAssets[appData.monthlyAssets.length - 1];
    }

    function calculatePyramidMetrics(snap) {
      const tier1 = (snap.cash || 0) + (snap.gold || 0) + (snap.insurance || 0);
      const tier2 = (snap.savings || 0) + (snap.bonds || 0);
      const tier3 = (snap.stocks || 0) + (snap.fundTcbs || 0) + (snap.fundTopi || 0);
      const tier4 = (snap.crypto || 0);
      const total = tier1 + tier2 + tier3 + tier4;

      const pct1 = total > 0 ? (tier1 / total) * 100 : 0;
      const pct2 = total > 0 ? (tier2 / total) * 100 : 0;
      const pct3 = total > 0 ? (tier3 / total) * 100 : 0;
      const pct4 = total > 0 ? (tier4 / total) * 100 : 0;

      return { tier1, tier2, tier3, tier4, total, pct1, pct2, pct3, pct4 };
    }

    function initMonthSelector() {
      const sel = document.getElementById('month-selector');
      if (!sel) return;
      sel.innerHTML = appData.monthlyAssets.map(m =>
        `<option value="${m.id}" ${m.id === appData.selectedMonthId ? 'selected' : ''}>${m.label}</option>`
      ).join('');
    }

    window.onMonthChange = function onMonthChange(monthId) {
      appData.selectedMonthId = monthId;
      saveData();
      renderPyramidSection();
      updateAdvisorHealthScore();
      updateRebalanceSimulator();
    };

    function renderPyramidSection() {
      const snap = getCurrentSnapshot();
      const m = calculatePyramidMetrics(snap);
      const baseSnap = appData.monthlyAssets[0];
      const baseTotal = calculatePyramidMetrics(baseSnap).total;
      const growthPct = baseTotal > 0 ? (((m.total - baseTotal) / baseTotal) * 100).toFixed(1) : '0.0';

      document.getElementById('header-month-label').textContent = snap.label;
      document.getElementById('header-networth').textContent = formatVND(m.total);
      document.getElementById('period-note-banner').textContent = 'Ghi chú kỳ: ' + (snap.note || 'Chưa có ghi chú');

      document.getElementById('kpi-total-networth').textContent = formatVND(m.total);
      document.getElementById('kpi-networth-growth').innerHTML = `<span>So với ${baseSnap.label}: <strong>${Number(growthPct) >= 0 ? '+' : ''}${growthPct}%</strong> (${formatShortVND(m.total - baseTotal)})</span>`;

      document.getElementById('kpi-tier1-val').textContent = formatVND(m.tier1);
      document.getElementById('kpi-tier1-pct').textContent = `Chiếm ${m.pct1.toFixed(1)}% tổng tài sản (Chuẩn: 30–40%)`;

      const tier23 = m.tier2 + m.tier3;
      const pct23 = m.pct2 + m.pct3;
      document.getElementById('kpi-tier23-val').textContent = formatVND(tier23);
      document.getElementById('kpi-tier23-pct').textContent = `Chiếm ${pct23.toFixed(1)}% tổng tài sản (Chuẩn: 50–60%)`;

      document.getElementById('kpi-tier4-val').textContent = formatVND(m.tier4);
      document.getElementById('kpi-tier4-pct').textContent = `Chiếm ${m.pct4.toFixed(1)}% tổng tài sản (Ngưỡng an toàn <10%)`;

      const tiers = [
        {
          name: 'Tầng 4: Tài Sản Rủi Ro (Crypto)',
          sub: 'Chuẩn < 10%',
          val: m.tier4,
          pct: m.pct4,
          widthClass: 'w-1/2 sm:w-5/12',
          bgClass: 'from-rose-500 to-rose-600 text-white'
        },
        {
          name: 'Tầng 3: Tăng Trưởng (Cổ Phiếu & CCQ)',
          sub: 'Chuẩn 25–35%',
          val: m.tier3,
          pct: m.pct3,
          widthClass: 'w-8/12 sm:w-7/12',
          bgClass: 'from-emerald-500 to-emerald-600 text-white'
        },
        {
          name: 'Tầng 2: Tạo Thu Nhập (Tiết Kiệm & Trái Phiếu)',
          sub: 'Chuẩn 20–30%',
          val: m.tier2,
          pct: m.pct2,
          widthClass: 'w-10/12 sm:w-9/12',
          bgClass: 'from-amber-500 to-amber-600 text-white'
        },
        {
          name: 'Tầng 1: Phòng Thủ (Tiền Mặt, Vàng, Bảo Hiểm)',
          sub: 'Chuẩn 30–40%',
          val: m.tier1,
          pct: m.pct1,
          widthClass: 'w-full',
          bgClass: 'from-blue-600 to-blue-700 text-white'
        }
      ];

      document.getElementById('visual-pyramid-container').innerHTML = tiers.map(t => `
        <div class="pyramid-layer ${t.widthClass} rounded-2xl bg-gradient-to-r ${t.bgClass} p-3.5 shadow-sm text-center">
          <div class="text-xs sm:text-sm font-bold leading-tight">${t.name}</div>
          <div class="num text-sm sm:text-base font-extrabold mt-0.5">${formatVND(t.val)} <span class="text-xs font-semibold opacity-90">(${t.pct.toFixed(1)}%)</span></div>
          <div class="text-[11px] opacity-80 mt-0.5">${t.sub}</div>
        </div>
      `).join('');

      const items = [
        { tier: 'Tầng 1', dot: 'bg-blue-600', label: 'Tiền mặt thanh khoản', val: snap.cash },
        { tier: 'Tầng 1', dot: 'bg-blue-600', label: 'Vàng (SJC & Nhẫn)', val: snap.gold },
        { tier: 'Tầng 1', dot: 'bg-blue-600', label: 'Bảo hiểm nhân thọ / sức khỏe', val: snap.insurance },
        { tier: 'Tầng 2', dot: 'bg-amber-500', label: 'Tiền gửi tiết kiệm ngân hàng', val: snap.savings },
        { tier: 'Tầng 2', dot: 'bg-amber-500', label: 'Trái phiếu doanh nghiệp', val: snap.bonds },
        { tier: 'Tầng 3', dot: 'bg-emerald-500', label: 'Cổ phiếu niêm yết (TCBS & VPS)', val: snap.stocks },
        { tier: 'Tầng 3', dot: 'bg-emerald-500', label: 'Chứng chỉ quỹ TCBS', val: snap.fundTcbs },
        { tier: 'Tầng 3', dot: 'bg-emerald-500', label: 'Chứng chỉ quỹ Topi', val: snap.fundTopi },
        { tier: 'Tầng 4', dot: 'bg-rose-500', label: 'Tài sản số (Crypto)', val: snap.crypto }
      ];

      document.getElementById('asset-breakdown-tbody').innerHTML = items.map(it => {
        const pct = m.total > 0 ? ((it.val / m.total) * 100).toFixed(1) : '0.0';
        return `
          <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
            <td class="py-2.5 px-2">
              <div class="flex items-center gap-2">
                <span class="w-2 h-2 rounded-full ${it.dot} shrink-0"></span>
                <div>
                  <div class="font-semibold text-slate-800 dark:text-slate-100">${it.label}</div>
                  <div class="text-[11px] text-slate-400">${it.tier}</div>
                </div>
              </div>
            </td>
            <td class="num py-2.5 px-2 text-right font-semibold">${formatVND(it.val)}</td>
            <td class="num py-2.5 px-2 text-right text-slate-500 dark:text-slate-400">${pct}%</td>
          </tr>
        `;
      }).join('');
    }

    function renderNetWorthTrendChart() {
      const ctx = document.getElementById('networth-trend-chart');
      if (!ctx) return;
      if (charts.networthTrend) charts.networthTrend.destroy();

      const isDark = document.documentElement.classList.contains('dark');
      const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(148, 163, 184, 0.2)';
      const textColor = isDark ? '#94a3b8' : '#64748b';

      const labels = appData.monthlyAssets.map(m => m.label.replace(' (Hiện tại)', ''));
      const t1Data = appData.monthlyAssets.map(m => ((m.cash + m.gold + m.insurance) / 1e6).toFixed(1));
      const t2Data = appData.monthlyAssets.map(m => ((m.savings + m.bonds) / 1e6).toFixed(1));
      const t3Data = appData.monthlyAssets.map(m => ((m.stocks + m.fundTcbs + m.fundTopi) / 1e6).toFixed(1));
      const t4Data = appData.monthlyAssets.map(m => ((m.crypto) / 1e6).toFixed(1));

      charts.networthTrend = new Chart(ctx, {
        type: 'bar',
        data: {
          labels,
          datasets: [
            { label: 'Tầng 1: Phòng thủ (tr)', data: t1Data, backgroundColor: '#2563eb', borderRadius: 4 },
            { label: 'Tầng 2: Thu nhập (tr)', data: t2Data, backgroundColor: '#f59e0b', borderRadius: 4 },
            { label: 'Tầng 3: Tăng trưởng (tr)', data: t3Data, backgroundColor: '#10b981', borderRadius: 4 },
            { label: 'Tầng 4: Crypto (tr)', data: t4Data, backgroundColor: '#f43f5e', borderRadius: 4 }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: { stacked: true, grid: { display: false }, ticks: { color: textColor, font: { size: 11 } } },
            y: { stacked: true, grid: { color: gridColor }, ticks: { color: textColor, font: { size: 11 }, callback: v => v + ' tr' } }
          },
          plugins: {
            legend: { labels: { color: textColor, boxWidth: 12, font: { size: 11 } } },
            tooltip: {
              callbacks: {
                label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y} triệu ₫`
              }
            }
          }
        }
      });
    }

    window.openEditSnapshotModal = function openEditSnapshotModal() {
      const snap = getCurrentSnapshot();
      document.getElementById('modal-month-title').textContent = snap.label;
      document.getElementById('inp-cash').value = snap.cash || 0;
      document.getElementById('inp-gold').value = snap.gold || 0;
      document.getElementById('inp-insurance').value = snap.insurance || 0;
      document.getElementById('inp-savings').value = snap.savings || 0;
      document.getElementById('inp-bonds').value = snap.bonds || 0;
      document.getElementById('inp-stocks').value = snap.stocks || 0;
      document.getElementById('inp-fund-tcbs').value = snap.fundTcbs || 0;
      document.getElementById('inp-fund-topi').value = snap.fundTopi || 0;
      document.getElementById('inp-crypto').value = snap.crypto || 0;
      document.getElementById('inp-note').value = snap.note || '';
      document.getElementById('edit-snapshot-modal').classList.remove('hidden');
    };

    window.closeEditSnapshotModal = function closeEditSnapshotModal() {
      document.getElementById('edit-snapshot-modal').classList.add('hidden');
    };

    window.saveSnapshotEdits = function saveSnapshotEdits(e) {
      e.preventDefault();
      const snap = getCurrentSnapshot();
      snap.cash = numVal('inp-cash');
      snap.gold = numVal('inp-gold');
      snap.insurance = numVal('inp-insurance');
      snap.savings = numVal('inp-savings');
      snap.bonds = numVal('inp-bonds');
      snap.stocks = numVal('inp-stocks');
      snap.fundTcbs = numVal('inp-fund-tcbs');
      snap.fundTopi = numVal('inp-fund-topi');
      snap.crypto = numVal('inp-crypto');
      snap.note = document.getElementById('inp-note').value || '';
      saveData();
      closeEditSnapshotModal();
      renderPyramidSection();
      renderNetWorthTrendChart();
      updateAdvisorHealthScore();
      showToast('Đã cập nhật số dư tài sản kỳ ' + snap.label);
    };

    // -------------------------------------------------------------------------
    // 5. STOCK PORTFOLIO & AUTO PRICE ENGINE (TAB 2)
    // -------------------------------------------------------------------------
    function syncPriceConfigToUI() {
      const cfg = appData.priceEngine || DEFAULT_PRICE_ENGINE;
      const elApi = document.getElementById('cfg-enable-api');
      const elProxy = document.getElementById('cfg-cors-proxy');
      const elFeed = document.getElementById('cfg-enable-feed');
      const elFeedUrl = document.getElementById('cfg-feed-url');
      const elInterval = document.getElementById('cfg-refresh-interval');
      const elLastUpd = document.getElementById('price-last-updated');

      if (elApi) elApi.checked = !!cfg.enableApi;
      if (elProxy) elProxy.value = cfg.corsProxy || '';
      if (elFeed) elFeed.checked = !!cfg.enableFeed;
      if (elFeedUrl) elFeedUrl.value = cfg.feedUrl || '';
      if (elInterval) elInterval.value = String(cfg.refreshIntervalMs || 0);
      if (elLastUpd) elLastUpd.textContent = cfg.lastUpdated || 'Chưa đồng bộ';

      updatePriceStatusBadge(cfg.status || 'idle', cfg.statusMessage || 'Sẵn sàng');
    }

    function updatePriceStatusBadge(status, text) {
      const dot = document.getElementById('price-engine-dot');
      const headerDot = document.getElementById('header-price-status-dot');
      const lbl = document.getElementById('price-engine-status-text');
      const colorMap = {
        loading: 'bg-amber-500 animate-ping',
        success: 'bg-emerald-500',
        warn: 'bg-amber-500',
        error: 'bg-rose-500',
        idle: 'bg-slate-400'
      };
      const cls = colorMap[status] || colorMap.idle;
      if (dot) dot.className = `w-2 h-2 rounded-full ${cls}`;
      if (headerDot) headerDot.className = `w-2 h-2 rounded-full ${cls}`;
      if (lbl) lbl.textContent = text;
    }

    window.toggleAutoPricePanel = function toggleAutoPricePanel() {
      const panel = document.getElementById('auto-price-panel');
      if (panel) panel.classList.toggle('hidden');
    };

    window.savePriceConfigFromUI = function savePriceConfigFromUI() {
      appData.priceEngine.enableApi = !!document.getElementById('cfg-enable-api')?.checked;
      appData.priceEngine.corsProxy = (document.getElementById('cfg-cors-proxy')?.value || '').trim();
      appData.priceEngine.enableFeed = !!document.getElementById('cfg-enable-feed')?.checked;
      appData.priceEngine.feedUrl = (document.getElementById('cfg-feed-url')?.value || '').trim();
      saveData();
    };

    window.updateAutoRefreshSchedule = function updateAutoRefreshSchedule() {
      const ms = parseInt(document.getElementById('cfg-refresh-interval')?.value || '0', 10) || 0;
      appData.priceEngine.refreshIntervalMs = ms;
      saveData();
      if (autoRefreshTimerId) {
        clearInterval(autoRefreshTimerId);
        autoRefreshTimerId = null;
      }
      if (ms > 0) {
        autoRefreshTimerId = setInterval(() => window.fetchAutoStockPrices(true), ms);
        showToast(`Đã bật tự động cập nhật giá mỗi ${ms / 60000} phút.`, 'info');
      }
    };

    function normalizeVNStockPrice(rawPrice) {
      const num = Number(String(rawPrice).replace(/,/g, '').trim());
      if (!Number.isFinite(num) || num <= 0) return null;
      return num < 1000 ? Math.round(num * 1000) : Math.round(num);
    }

    function parseBatchPriceText(text) {
      const map = {};
      const lines = text.split(/\r?\n/);
      for (const line of lines) {
        const clean = line.trim();
        if (!clean) continue;
        const parts = clean.split(/[\s,;\t|:]+/).filter(Boolean);
        if (parts.length >= 2) {
          const ticker = parts[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
          const price = normalizeVNStockPrice(parts[1]);
          if (ticker && price) map[ticker] = price;
        }
      }
      return map;
    }

    window.applyQuickPastePrices = function applyQuickPastePrices() {
      const raw = document.getElementById('quick-paste-input')?.value || '';
      const parsed = parseBatchPriceText(raw);
      const tickers = Object.keys(parsed);
      if (tickers.length === 0) {
        showToast('Không nhận diện được cặp Mã CP + Giá hợp lệ!', 'error');
        return;
      }
      let updatedCount = 0;
      appData.openPositions.forEach(p => {
        if (parsed[p.ticker]) {
          p.marketPrice = parsed[p.ticker];
          p.priceSource = 'Dán nhanh';
          updatedCount++;
        }
      });
      const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      appData.priceEngine.lastUpdated = nowStr;
      appData.priceEngine.status = 'success';
      appData.priceEngine.statusMessage = `Đã dán ${updatedCount} mã`;
      saveData();
      syncPriceConfigToUI();
      renderStocksSection();
      showToast(`Đã cập nhật giá cho ${updatedCount} mã cổ phiếu!`);
    };

    async function fetchFromCustomFeed(url) {
      const res = await fetch(url);
      if (!res.ok) throw new Error('Feed HTTP ' + res.status);
      const txt = await res.text();
      try {
        const json = JSON.parse(txt);
        const map = {};
        if (Array.isArray(json)) {
          json.forEach(row => {
            const t = String(row.ticker || row.symbol || row.code || '').toUpperCase();
            const p = normalizeVNStockPrice(row.price || row.close || row.last);
            if (t && p) map[t] = p;
          });
        } else if (json && typeof json === 'object') {
          Object.entries(json).forEach(([k, v]) => {
            const p = normalizeVNStockPrice(v);
            if (p) map[k.toUpperCase()] = p;
          });
        }
        return map;
      } catch (_) {
        return parseBatchPriceText(txt);
      }
    }

    async function fetchFromDnseApi(tickers, corsProxy) {
      const targetUrl = `https://api.dnse.com.vn/price-api/v2/stock-prices?symbols=${tickers.join(',')}`;
      const fetchUrl = corsProxy ? `${corsProxy}${encodeURIComponent(targetUrl)}` : targetUrl;
      const res = await fetch(fetchUrl);
      if (!res.ok) throw new Error('DNSE HTTP ' + res.status);
      const data = await res.json();
      const map = {};
      const list = Array.isArray(data) ? data : (data.data || data.stocks || []);
      list.forEach(item => {
        const sym = String(item.symbol || item.code || '').toUpperCase();
        const price = normalizeVNStockPrice(item.lastPrice || item.matchPrice || item.closePrice || item.price);
        if (sym && price) map[sym] = price;
      });
      return map;
    }

    window.fetchAutoStockPrices = async function fetchAutoStockPrices(silent = false) {
      if (isFetchingPrices) return;
      isFetchingPrices = true;
      const spin1 = document.getElementById('header-price-spin-icon');
      const spin2 = document.getElementById('main-price-spin-icon');
      if (spin1) spin1.classList.add('animate-spin');
      if (spin2) spin2.classList.add('animate-spin');
      updatePriceStatusBadge('loading', 'Đang đồng bộ giá...');

      const cfg = appData.priceEngine || DEFAULT_PRICE_ENGINE;
      const tickers = appData.openPositions.map(p => p.ticker);
      let priceMap = {};
      let sourceLabel = '';

      try {
        if (cfg.enableFeed && cfg.feedUrl) {
          priceMap = await fetchFromCustomFeed(cfg.feedUrl);
          sourceLabel = 'Sheet/Feed';
        }
        if (Object.keys(priceMap).length === 0 && cfg.enableApi) {
          priceMap = await fetchFromDnseApi(tickers, cfg.corsProxy);
          sourceLabel = 'API';
        }

        let updated = 0;
        appData.openPositions.forEach(p => {
          if (priceMap[p.ticker]) {
            p.marketPrice = priceMap[p.ticker];
            p.priceSource = sourceLabel || 'API';
            updated++;
          }
        });

        if (updated > 0) {
          const nowStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          appData.priceEngine.lastUpdated = nowStr;
          appData.priceEngine.status = 'success';
          appData.priceEngine.statusMessage = `Đã cập nhật ${updated}/${tickers.length} mã`;
          saveData();
          syncPriceConfigToUI();
          renderStocksSection();
          if (!silent) showToast(`Đã cập nhật giá thị trường cho ${updated} mã cổ phiếu!`);
        } else {
          throw new Error('Không lấy được dữ liệu giá mới');
        }
      } catch (err) {
        appData.priceEngine.status = 'warn';
        appData.priceEngine.statusMessage = 'Bị chặn CORS / Dùng Sheet hoặc Dán nhanh';
        saveData();
        syncPriceConfigToUI();
        if (!silent) {
          showToast('Trình duyệt chặn CORS API sàn. Hãy bật Google Sheets CSV hoặc dùng Dán nhanh trong "Nguồn giá & Dán nhanh".', 'error');
        }
      } finally {
        isFetchingPrices = false;
        if (spin1) spin1.classList.remove('animate-spin');
        if (spin2) spin2.classList.remove('animate-spin');
      }
    };

    window.updateMarketPrice = function updateMarketPrice(tickerOrIdx, newVal) {
      const price = normalizeVNStockPrice(newVal);
      if (!price) return;
      const pos = typeof tickerOrIdx === 'number'
        ? appData.openPositions[tickerOrIdx]
        : appData.openPositions.find(p => p.ticker === tickerOrIdx);
      if (pos) {
        pos.marketPrice = price;
        pos.priceSource = 'Thủ công';
        saveData();
        renderStocksSection();
      }
    };

    window.resetMarketPrices = function resetMarketPrices() {
      appData.openPositions.forEach(p => {
        p.marketPrice = p.refPrice || p.avgCost;
        p.priceSource = 'Tham chiếu';
      });
      appData.priceEngine.status = 'idle';
      appData.priceEngine.statusMessage = 'Đã khôi phục giá tham chiếu';
      saveData();
      syncPriceConfigToUI();
      renderStocksSection();
      showToast('Đã khôi phục toàn bộ về giá tham chiếu ban đầu!', 'info');
    };

    window.closePositionEdit = function () {
      const o = document.getElementById('pos-edit-overlay');
      if (o) o.remove();
    };

    window.openPositionEdit = function (idx) {
      const isNew = idx < 0 || !appData.openPositions[idx];
      const p = isNew
        ? { ticker: '', broker: 'TCBS', sector: 'Khác / Mới', qty: 0, divQty: 0, avgCost: 0, marketPrice: 0, refPrice: 0, priceSource: 'Thủ công', reason: '' }
        : appData.openPositions[idx];
      const escA = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const inp = 'w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700';
      const old = document.getElementById('pos-edit-overlay');
      if (old) old.remove();
      const o = document.createElement('div');
      o.id = 'pos-edit-overlay';
      o.className = 'fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-sm';
      o.innerHTML = `<form onsubmit="savePositionEdit(event, ${isNew ? -1 : idx})" class="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl flex flex-col max-h-[90dvh] overflow-hidden text-xs">
        <div class="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <h3 class="font-bold text-base text-slate-900 dark:text-white">${isNew ? 'Thêm mã cổ phiếu nắm giữ' : `Sửa thông tin ${escA(p.ticker)}`}</h3>
          <button type="button" onclick="closePositionEdit()" aria-label="Đóng" class="w-11 h-11 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-base">✕</button>
        </div>
        <div class="p-4 sm:p-5 space-y-3 overflow-y-auto flex-1">
          <div class="grid grid-cols-2 gap-3">
            <label class="font-semibold">Mã CP
              <input id="pe-ticker" required autocapitalize="characters" autocorrect="off" spellcheck="false" value="${escA(p.ticker)}" placeholder="VD: HPG" class="${inp} uppercase font-bold mt-1" />
            </label>
            <label class="font-semibold">Sàn / CTCK
              <input id="pe-broker" list="pe-broker-list" value="${escA(p.broker || 'TCBS')}" placeholder="VD: TCBS" class="${inp} mt-1" />
              <datalist id="pe-broker-list">
                <option value="TCBS"></option>
                <option value="VPS"></option>
                <option value="SSI"></option>
                <option value="VNDirect"></option>
                <option value="MBS"></option>
                <option value="HSC"></option>
              </datalist>
            </label>
            <label class="font-semibold col-span-2">Nhóm ngành
              <input id="pe-sector" list="pe-sector-list" value="${escA(p.sector || '')}" placeholder="VD: Ngân hàng" class="${inp} mt-1" />
              <datalist id="pe-sector-list">
                <option value="Ngân hàng"></option>
                <option value="Công nghiệp & VLXD"></option>
                <option value="Tiêu dùng"></option>
                <option value="Dầu khí & Phân bón"></option>
                <option value="Công nghệ & Viễn thông"></option>
                <option value="Bất động sản"></option>
                <option value="Chứng khoán"></option>
                <option value="Điện & Tiện ích"></option>
                <option value="Thủy sản / Khác"></option>
              </datalist>
            </label>
            <label class="font-semibold">KL Nắm Giữ (Mua gốc)
              <input id="pe-qty" type="number" inputmode="numeric" min="0" step="1" value="${Math.round(Number(p.qty) || 0)}" class="${inp} num mt-1" />
            </label>
            <label class="font-semibold">CP Cổ tức / Thưởng
              <input id="pe-divqty" type="number" inputmode="numeric" min="0" step="1" value="${Math.round(Number(p.divQty) || 0)}" class="${inp} num mt-1" />
            </label>
            <label class="font-semibold col-span-2">Giá Vốn TB (VNĐ / cổ phiếu)
              <input id="pe-avgcost" type="number" inputmode="numeric" min="0" step="10" value="${Math.round(Number(p.avgCost) || 0)}" placeholder="VD: 25400" class="${inp} num mt-1" />
            </label>
            <label class="font-semibold col-span-2">Luận điểm đầu tư / Ghi chú
              <textarea id="pe-reason" rows="3" placeholder="Lý do nắm giữ..." class="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 mt-1 font-normal">${escA(p.reason || '')}</textarea>
            </label>
          </div>
          <p class="text-[11px] text-slate-400 leading-relaxed">
            Giá thị trường &amp; Nguồn giá được giữ nguyên để nút <strong>Cập nhật giá tự động</strong> tự đồng bộ (hoặc sửa trực tiếp giá thị trường ở danh sách).
          </p>
        </div>
        <div class="px-4 sm:px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 shrink-0 bg-white dark:bg-slate-900">
          <button type="button" onclick="closePositionEdit()" class="min-h-[44px] px-4 py-2 rounded-xl font-semibold border border-slate-200 dark:border-slate-700">Hủy</button>
          <button type="submit" class="min-h-[44px] px-5 py-2 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Lưu thay đổi</button>
        </div>
      </form>`;
      document.body.appendChild(o);
      setTimeout(() => document.getElementById('pe-ticker')?.focus(), 20);
    };

    window.savePositionEdit = function (e, idx) {
      if (e && e.preventDefault) e.preventDefault();
      const ticker = (document.getElementById('pe-ticker')?.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const broker = (document.getElementById('pe-broker')?.value || '').trim() || 'TCBS';
      const sector = (document.getElementById('pe-sector')?.value || '').trim() || 'Khác';
      const qty = Math.max(0, Math.round(Number(document.getElementById('pe-qty')?.value) || 0));
      const divQty = Math.max(0, Math.round(Number(document.getElementById('pe-divqty')?.value) || 0));
      const avgCost = Math.max(0, Math.round(Number(document.getElementById('pe-avgcost')?.value) || 0));
      const reason = (document.getElementById('pe-reason')?.value || '').trim();

      if (!ticker) return showToast('Vui lòng nhập mã cổ phiếu hợp lệ', 'error');
      if (qty + divQty <= 0) return showToast('Tổng khối lượng nắm giữ phải lớn hơn 0', 'error');

      if (idx >= 0 && appData.openPositions[idx]) {
        const cur = appData.openPositions[idx];
        cur.ticker = ticker;
        cur.broker = broker;
        cur.sector = sector;
        cur.qty = qty;
        cur.divQty = divQty;
        cur.avgCost = avgCost;
        cur.reason = reason;
      } else {
        appData.openPositions.unshift({
          ticker,
          broker,
          sector,
          qty,
          divQty,
          avgCost,
          marketPrice: avgCost,
          refPrice: avgCost,
          priceSource: 'Thủ công',
          reason
        });
      }

      closePositionEdit();
      saveData();
      renderStocksSection();
      renderDividendsSection();
      updateAdvisorHealthScore();
      showToast(idx >= 0 ? `Đã cập nhật thông số mã ${ticker}` : `Đã thêm mã ${ticker} vào danh mục`);
    };

    window.deletePosition = async function (idx) {
      const p = appData.openPositions[idx];
      if (!p) return;
      const ok = await showPwaConfirmModal({
        title: `Xóa mã ${p.ticker}`,
        message: `Xóa mã ${p.ticker} (${(p.qty + (p.divQty || 0)).toLocaleString('vi-VN')} CP) khỏi danh mục đang nắm giữ?`,
        danger: true,
        confirmText: 'Xóa mã'
      });
      if (!ok) return;
      appData.openPositions.splice(idx, 1);
      saveData();
      renderStocksSection();
      renderDividendsSection();
      updateAdvisorHealthScore();
      showToast(`Đã xóa mã ${p.ticker} khỏi danh mục`);
    };

    let stockSortKey = 'ticker';
    let stockSortDir = 'asc'; // 'asc' or 'desc'
    window.sortStocksBy = function (key) {
      if (stockSortKey === key) {
        stockSortDir = stockSortDir === 'asc' ? 'desc' : 'asc';
      } else {
        stockSortKey = key;
        stockSortDir = 'asc';
      }
      renderStocksSection();
    };

    function renderStocksSection() {
      let totalCost = 0;
      let totalMarketVal = 0;
      const sectorTotals = {};

      ['ticker', 'sector', 'qty', 'avgCost', 'cost', 'marketPrice', 'priceSource', 'pnl', 'reason'].forEach(k => {
        const ind = document.getElementById(`sort-ind-${k}`);
        if (ind) {
          ind.textContent = k === stockSortKey ? (stockSortDir === 'asc' ? ' ▲' : ' ▼') : '';
        }
      });

      const sortedPositions = [...appData.openPositions].sort((a, b) => {
        let valA, valB;
        const tQtyA = a.qty + (a.divQty || 0);
        const tQtyB = b.qty + (b.divQty || 0);
        const costA = a.qty * a.avgCost;
        const costB = b.qty * b.avgCost;
        const mktA = tQtyA * a.marketPrice;
        const mktB = tQtyB * b.marketPrice;
        const pnlA = mktA - costA;
        const pnlB = mktB - costB;

        switch (stockSortKey) {
          case 'sector':
            valA = (a.sector || '') + ' ' + (a.ticker || '');
            valB = (b.sector || '') + ' ' + (b.ticker || '');
            break;
          case 'qty':
            valA = tQtyA;
            valB = tQtyB;
            break;
          case 'avgCost':
            valA = a.avgCost || 0;
            valB = b.avgCost || 0;
            break;
          case 'cost':
            valA = costA;
            valB = costB;
            break;
          case 'marketPrice':
            valA = a.marketPrice || 0;
            valB = b.marketPrice || 0;
            break;
          case 'priceSource':
            valA = a.priceSource || '';
            valB = b.priceSource || '';
            break;
          case 'pnl':
            valA = pnlA;
            valB = pnlB;
            break;
          case 'reason':
            valA = a.reason || '';
            valB = b.reason || '';
            break;
          case 'ticker':
          default:
            valA = a.ticker || '';
            valB = b.ticker || '';
            break;
        }

        if (typeof valA === 'string' && typeof valB === 'string') {
          const cmp = valA.localeCompare(valB, 'vi');
          return stockSortDir === 'asc' ? cmp : -cmp;
        }
        const diff = (valA || 0) - (valB || 0);
        return stockSortDir === 'asc' ? diff : -diff;
      });

      sortedPositions.forEach(p => {
        const totalQty = p.qty + (p.divQty || 0);
        const cost = p.qty * p.avgCost;
        const mktVal = totalQty * p.marketPrice;
        totalCost += cost;
        totalMarketVal += mktVal;
        sectorTotals[p.sector] = (sectorTotals[p.sector] || 0) + mktVal;
      });

      const unrealizedPnl = totalMarketVal - totalCost;
      const unrealizedPct = totalCost > 0 ? ((unrealizedPnl / totalCost) * 100).toFixed(2) : '0.00';

      document.getElementById('kpi-stock-cost').textContent = formatVND(totalCost);
      const unrealEl = document.getElementById('kpi-stock-unrealized');
      unrealEl.innerHTML = `Thị trường: <strong>${formatVND(totalMarketVal)}</strong> (<span class="${unrealizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'} font-bold">${unrealizedPnl >= 0 ? '+' : ''}${unrealizedPct}%</span>)`;

      const rs = appData.realizedStats || { netProfit: 0, grossProfit: 0, totalWins: 0, totalLosses: 0 };
      const closedWins = (appData.tradeLog || []).filter(t => t.status === 'WIN' && t.netPnl > 0);
      const closedLosses = (appData.tradeLog || []).filter(t => t.status === 'LOSS' && t.netPnl < 0);
      const calcWins = closedWins.length ? closedWins.reduce((s, t) => s + t.netPnl, 0) : (rs.totalWins || 0);
      const calcLosses = closedLosses.length ? closedLosses.reduce((s, t) => s + t.netPnl, 0) : (rs.totalLosses || 0);
      const netRealized = rs.netProfit || (calcWins + calcLosses);
      const grossRealized = rs.grossProfit || netRealized;

      const elRealizedNet = document.getElementById('kpi-realized-net');
      if (elRealizedNet) {
        elRealizedNet.textContent = (netRealized > 0 ? '+' : '') + formatVND(netRealized);
        elRealizedNet.className = 'num text-2xl font-extrabold mt-2 ' + (netRealized >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400');
      }
      const elRealizedGross = document.getElementById('kpi-realized-gross');
      if (elRealizedGross) elRealizedGross.textContent = 'Trước thuế phí: ' + (grossRealized > 0 ? '+' : '') + formatVND(grossRealized);
      const elGrossWin = document.getElementById('kpi-gross-win');
      if (elGrossWin) elGrossWin.textContent = (calcWins > 0 ? '+' : '') + formatVND(calcWins);
      const elWinHl = document.getElementById('kpi-win-highlight');
      if (elWinHl) {
        if (closedWins.length) {
          const top = [...closedWins].sort((a, b) => b.netPnl - a.netPnl).slice(0, 3).map(t => t.ticker);
          elWinHl.textContent = `Tổng ${closedWins.length} lệnh thắng • Nổi bật: ${[...new Set(top)].join(', ')}`;
        } else {
          elWinHl.textContent = 'Chưa có lệnh chốt lời';
        }
      }
      const elGrossLoss = document.getElementById('kpi-gross-loss');
      if (elGrossLoss) elGrossLoss.textContent = formatVND(calcLosses);
      const elPf = document.getElementById('kpi-profit-factor');
      if (elPf) {
        const absLoss = Math.abs(calcLosses);
        elPf.textContent = absLoss > 0 ? (calcWins / absLoss).toFixed(2) + 'x' : (calcWins > 0 ? '∞' : '0.00x');
      }

      const tbody = document.getElementById('open-positions-tbody');
      const mobilePositions = document.getElementById('open-positions-mobile');
      const emptyPositionsHtml = `Chưa có cổ phiếu nào trong danh mục. Hãy bấm <strong>+ Thêm mã</strong>, nhập lệnh mua mới, hoặc dùng AI đọc Sheet/File ở tab <strong>Cố Vấn AI &amp; Báo Cáo</strong>.`;
      if (mobilePositions) {
        if (!appData.openPositions.length) {
          mobilePositions.innerHTML = `<div class="py-6 px-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 text-center text-xs text-slate-400 leading-relaxed">${emptyPositionsHtml}</div>`;
        } else {
          mobilePositions.innerHTML = sortedPositions.map(p => {
            const origIdx = appData.openPositions.indexOf(p);
            const totalQty = p.qty + (p.divQty || 0);
            const cost = p.qty * p.avgCost;
            const mktVal = totalQty * p.marketPrice;
            const pnl = mktVal - cost;
            const pnlPct = cost > 0 ? ((pnl / cost) * 100).toFixed(1) : '0.0';
            const pnlClass = pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
            return `
              <div class="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-2.5 text-xs">
                <div class="flex items-start justify-between gap-2">
                  <button type="button" onclick="openPositionEdit(${origIdx})" class="text-left min-w-0 flex-1">
                    <div class="flex items-center gap-2 flex-wrap">
                      <span class="font-extrabold text-base text-slate-900 dark:text-white">${escHtml(p.ticker)}</span>
                      <span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">${escHtml(p.broker)}</span>
                      <span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-200/70 dark:bg-slate-700 text-slate-600 dark:text-slate-300">${escHtml(p.priceSource || 'Tham chiếu')}</span>
                    </div>
                    <div class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">${escHtml(p.sector)}</div>
                  </button>
                  <div class="text-right shrink-0">
                    <div class="num font-extrabold text-sm ${pnlClass}">${pnl >= 0 ? '+' : ''}${formatShortVND(pnl)}</div>
                    <div class="num text-[11px] font-bold ${pnlClass}">${pnl >= 0 ? '+' : ''}${pnlPct}%</div>
                  </div>
                </div>
                <div class="grid grid-cols-3 gap-2 pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                  <div>
                    <div class="text-[10px] text-slate-400">KL nắm giữ</div>
                    <div class="num font-bold text-slate-800 dark:text-slate-100">${totalQty.toLocaleString('vi-VN')}</div>
                    ${p.divQty > 0 ? `<div class="text-[10px] text-emerald-600 dark:text-emerald-400">+${p.divQty} CP CT</div>` : ''}
                  </div>
                  <div>
                    <div class="text-[10px] text-slate-400">Giá vốn TB</div>
                    <div class="num font-semibold text-slate-700 dark:text-slate-200">${p.avgCost.toLocaleString('vi-VN')}</div>
                  </div>
                  <div>
                    <div class="text-[10px] text-slate-400">Vốn gốc</div>
                    <div class="num font-semibold text-slate-700 dark:text-slate-200">${formatShortVND(cost)}</div>
                  </div>
                </div>
                <div class="flex items-center justify-between gap-2 pt-1">
                  <label class="flex items-center gap-2 flex-1 min-w-0">
                    <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400 shrink-0">Giá TT:</span>
                    <input type="number" inputmode="numeric" value="${p.marketPrice}" step="50" onchange="updateMarketPrice('${p.ticker}', this.value)" class="num w-full min-h-[42px] text-right px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500" />
                  </label>
                  <div class="flex items-center gap-1 shrink-0">
                    <button type="button" onclick="openPositionEdit(${origIdx})" title="Sửa thông số" aria-label="Sửa ${escHtml(p.ticker)}" class="w-11 h-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-emerald-600">✎</button>
                    <button type="button" onclick="deletePosition(${origIdx})" title="Xóa mã" aria-label="Xóa ${escHtml(p.ticker)}" class="w-11 h-11 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:text-rose-600">🗑</button>
                  </div>
                </div>
                ${p.reason ? `<div class="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">${escHtml(p.reason)}</div>` : ''}
              </div>
            `;
          }).join('');
        }
      }
      if (tbody) {
        if (!appData.openPositions.length) {
          tbody.innerHTML = `
            <tr>
              <td colspan="10" class="py-8 px-4 text-center text-xs text-slate-400">
                ${emptyPositionsHtml}
              </td>
            </tr>
          `;
        } else {
          tbody.innerHTML = sortedPositions.map(p => {
            const origIdx = appData.openPositions.indexOf(p);
            const totalQty = p.qty + (p.divQty || 0);
            const cost = p.qty * p.avgCost;
            const mktVal = totalQty * p.marketPrice;
            const pnl = mktVal - cost;
            const pnlPct = cost > 0 ? ((pnl / cost) * 100).toFixed(1) : '0.0';
            const pnlClass = pnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
            const editHint = 'title="Bấm để chỉnh sửa thông số" onclick="openPositionEdit(' + origIdx + ')"';

            return `
              <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition">
                <td ${editHint} class="py-3 px-2.5 font-extrabold text-slate-900 dark:text-white cursor-pointer hover:text-emerald-600 dark:hover:text-emerald-400">${escHtml(p.ticker)}</td>
                <td ${editHint} class="py-3 px-2.5 cursor-pointer hover:text-emerald-600 dark:hover:text-emerald-400">
                  <div class="font-medium text-slate-700 dark:text-slate-200">${escHtml(p.sector)}</div>
                  <div class="text-[11px] text-slate-400">${escHtml(p.broker)}</div>
                </td>
                <td ${editHint} class="num py-3 px-2.5 text-right cursor-pointer hover:text-emerald-600 dark:hover:text-emerald-400">
                  <div class="font-bold">${totalQty.toLocaleString('vi-VN')}</div>
                  ${p.divQty > 0 ? `<div class="text-[10px] text-emerald-600 dark:text-emerald-400">+${p.divQty} CP cổ tức</div>` : ''}
                </td>
                <td ${editHint} class="num py-3 px-2.5 text-right text-slate-600 dark:text-slate-300 cursor-pointer hover:text-emerald-600 dark:hover:text-emerald-400">${p.avgCost.toLocaleString('vi-VN')}</td>
                <td class="num py-3 px-2.5 text-right font-semibold">${formatShortVND(cost)}</td>
                <td class="py-3 px-2.5 text-right">
                  <input type="number" inputmode="numeric" value="${p.marketPrice}" step="50" onchange="updateMarketPrice('${p.ticker}', this.value)" class="num w-24 text-right px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500" />
                </td>
                <td class="py-3 px-2.5">
                  <span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">${escHtml(p.priceSource || 'Tham chiếu')}</span>
                </td>
                <td class="num py-3 px-2.5 text-right font-bold ${pnlClass}">
                  <div>${pnl >= 0 ? '+' : ''}${formatShortVND(pnl)}</div>
                  <div class="text-[11px]">${pnl >= 0 ? '+' : ''}${pnlPct}%</div>
                </td>
                <td ${editHint} class="py-3 px-2.5 text-xs text-slate-500 dark:text-slate-400 max-w-xs cursor-pointer hover:text-emerald-600 dark:hover:text-emerald-400">${escHtml(p.reason || '—')}</td>
                <td class="py-3 px-2.5 whitespace-nowrap text-right">
                  <button type="button" onclick="openPositionEdit(${origIdx})" title="Sửa thông số" class="px-1.5 text-slate-400 hover:text-emerald-600">✎</button>
                  <button type="button" onclick="deletePosition(${origIdx})" title="Xóa mã" class="px-1.5 text-slate-400 hover:text-rose-600">🗑</button>
                </td>
              </tr>
            `;
          }).join('');
        }
      }

      const sectorCtx = document.getElementById('stock-sector-chart');
      if (sectorCtx) {
        if (charts.stockSector) charts.stockSector.destroy();
        const isDark = document.documentElement.classList.contains('dark');
        const textColor = isDark ? '#94a3b8' : '#475569';
        const hasSectors = Object.keys(sectorTotals).length > 0;
        const isMobileChart = window.innerWidth < 640;
        charts.stockSector = new Chart(sectorCtx, {
          type: 'doughnut',
          data: {
            labels: hasSectors ? Object.keys(sectorTotals) : ['Chưa có dữ liệu'],
            datasets: [{
              data: hasSectors ? Object.values(sectorTotals).map(v => Math.round(v / 1e6) || 1) : [1],
              backgroundColor: hasSectors ? ['#10b981', '#2563eb', '#f59e0b', '#8b5cf6', '#f43f5e', '#06b6d4', '#84cc16'] : ['rgba(148,163,184,0.25)'],
              borderWidth: 0
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '62%',
            plugins: {
              legend: { position: isMobileChart ? 'bottom' : 'right', labels: { color: textColor, boxWidth: 10, padding: isMobileChart ? 10 : 12, font: { size: isMobileChart ? 10 : 11 } } },
              tooltip: { callbacks: { label: c => hasSectors ? `${c.label}: ${c.parsed} triệu ₫` : 'Chưa có cổ phiếu' } }
            }
          }
        });
      }

      renderTradeLog();
    }

    // Superseded by Section 8C renderTradeLog (with edit/delete controls)

    window.handleAddTrade = function handleAddTrade(e) {
      e.preventDefault();
      const broker = document.getElementById('trade-broker').value;
      const type = document.getElementById('trade-type').value;
      const ticker = document.getElementById('trade-ticker').value.trim().toUpperCase();
      const rawDate = document.getElementById('trade-date').value;
      const price = Number(document.getElementById('trade-price').value);
      const qty = Number(document.getElementById('trade-qty').value);
      const reason = document.getElementById('trade-reason').value.trim() || 'Giao dịch mới';

      if (!ticker || !price || !qty) return;
      const dateFormatted = rawDate ? rawDate.split('-').reverse().join('/') : new Date().toLocaleDateString('vi-VN');
      const feeRate = broker === 'VPS' ? 0.002 : 0.0003;

      if (type === 'BUY') {
        const effectiveCost = Math.round(price * (1 + feeRate));
        const existing = appData.openPositions.find(p => p.ticker === ticker);
        if (existing) {
          const oldTotalCost = existing.qty * existing.avgCost;
          const newTotalQty = existing.qty + qty;
          existing.avgCost = Math.round((oldTotalCost + qty * effectiveCost) / newTotalQty);
          existing.qty = newTotalQty;
          existing.marketPrice = price;
        } else {
          appData.openPositions.unshift({
            ticker,
            broker,
            sector: 'Khác / Mới',
            qty,
            divQty: 0,
            avgCost: effectiveCost,
            marketPrice: price,
            refPrice: price,
            priceSource: 'Mới mua',
            reason
          });
        }
        appData.tradeLog.unshift({ date: dateFormatted, broker, ticker, qty, buyPrice: effectiveCost, sellPrice: 0, netPnl: 0, status: 'OPEN', note: reason });
        showToast(`Đã ghi nhận lệnh MUA ${qty} ${ticker} @ ${price.toLocaleString('vi-VN')}đ`);
      } else {
        const existing = appData.openPositions.find(p => p.ticker === ticker);
        const buyPrice = existing ? existing.avgCost : price;
        const gross = (price - buyPrice) * qty;
        const feesAndTax = price * qty * (feeRate + 0.001);
        const netPnl = Math.round(gross - feesAndTax);

        if (existing) {
          existing.qty = Math.max(0, existing.qty - qty);
          if (existing.qty === 0 && (existing.divQty || 0) === 0) {
            appData.openPositions = appData.openPositions.filter(p => p.ticker !== ticker);
          }
        }
        appData.realizedStats.netProfit += netPnl;
        appData.tradeLog.unshift({
          date: dateFormatted,
          broker,
          ticker,
          qty,
          buyPrice,
          sellPrice: price,
          netPnl,
          status: netPnl >= 0 ? 'WIN' : 'LOSS',
          note: reason
        });
        showToast(`Đã ghi nhận lệnh BÁN ${qty} ${ticker} (${netPnl >= 0 ? '+' : ''}${formatVND(netPnl)})`);
      }

      saveData();
      e.target.reset();
      renderStocksSection();
    };

    // -------------------------------------------------------------------------
    // 6. OTHER ASSETS & DIVIDEND LEDGER + 12-MONTH CALENDAR (TAB 3)
    // -------------------------------------------------------------------------
    let divCalYear = null;
    function divDateParts(s) {
      const str = String(s || '').trim(), my = /^(\d{1,2})\/(\d{4})$/.exec(str); // dữ liệu cũ dạng MM/YYYY: năm & tháng đã có sẵn, không suy đoán
      if (my && +my[1] >= 1 && +my[1] <= 12) return { d: 1, m: +my[1], y: +my[2] };
      const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str); if (!m) return null;
      const d = +m[1], mo = +m[2], y = +m[3], t = new Date(y, mo - 1, d);
      return (mo >= 1 && mo <= 12 && t.getFullYear() === y && t.getMonth() === mo - 1 && t.getDate() === d) ? { d, m: mo, y } : null;
    }
    window.setDivCalYear = function (v) { divCalYear = Number(v) || null; renderDividendsSection(); };
    function renderDividendsSection() {
      const filterType = document.getElementById('div-filter-type')?.value || 'ALL';
      const totalCash = appData.dividends.reduce((s, d) => s + (d.netCash || 0), 0);
      const totalBonusShares = appData.dividends.reduce((s, d) => s + (d.stockReceived || 0), 0);

      const elTotalDiv = document.getElementById('kpi-total-dividends');
      if (elTotalDiv) elTotalDiv.textContent = formatVND(totalCash);

      const elSummaryBadge = document.getElementById('monthly-div-summary-badge');
      if (elSummaryBadge) elSummaryBadge.textContent = `Tổng tiền mặt: ${formatVND(totalCash)} • Cổ phiếu thưởng: ${totalBonusShares} cp`;

      // Aggregate monthly cash & stock dividends (1..12)
      const monthlyCash = Array(12).fill(0), monthlyStocks = Array(12).fill(0), monthlyCount = Array(12).fill(0);
      const monthlyTickers = Array.from({ length: 12 }, () => []);
      const byTickerCash = {};
      const calYears = [...new Set(appData.dividends.map(d => (divDateParts(d.date) || {}).y).filter(Boolean))].sort((a, b) => a - b);
      if (!calYears.includes(divCalYear)) divCalYear = calYears.length ? calYears[calYears.length - 1] : null;
      let yearCash = 0, yearBonus = 0, noDate = 0;
      appData.dividends.forEach(d => {
        if (d.netCash > 0) byTickerCash[d.ticker] = (byTickerCash[d.ticker] || 0) + d.netCash;
        const p = divDateParts(d.date);
        if (!p) { noDate++; return; }
        if (p.y !== divCalYear) return;
        const mIdx = ((d.monthNum >= 1 && d.monthNum <= 12) ? d.monthNum : p.m) - 1;
        monthlyCash[mIdx] += (d.netCash || 0); monthlyStocks[mIdx] += (d.stockReceived || 0); monthlyCount[mIdx]++;
        if (d.ticker && !monthlyTickers[mIdx].includes(d.ticker)) monthlyTickers[mIdx].push(d.ticker);
        yearCash += d.netCash || 0; yearBonus += d.stockReceived || 0;
      });
      const ySel = document.getElementById('div-year-select');
      if (ySel) { ySel.innerHTML = calYears.length ? calYears.map(y => `<option value="${y}">${y}</option>`).join('') : '<option value="">—</option>'; ySel.value = divCalYear || ''; ySel.disabled = !calYears.length; }
      const yNote = document.getElementById('div-year-note');
      if (yNote) { yNote.classList.toggle('hidden', !noDate); yNote.textContent = noDate ? `${noDate} đợt thiếu/sai ngày nên không xếp vào năm nào` : ''; }
      const yCap = document.getElementById('div-chart-year'); if (yCap) yCap.textContent = divCalYear ? 'Năm ' + divCalYear : 'chưa có dữ liệu';
      if (elSummaryBadge) elSummaryBadge.textContent = divCalYear ? `Năm ${divCalYear}: Tiền mặt ${formatVND(yearCash)} • Cổ phiếu thưởng: ${yearBonus} cp` : 'Chưa có cổ tức có ngày hợp lệ';

      // 12-Month Calendar Grid (dynamic from user dividends & screenedCore)
      const gridEl = document.getElementById('dividend-12month-grid');
      if (gridEl) {
        const coreList = getScreenedCore();
        gridEl.innerHTML = DIVIDEND_12MONTH_CALENDAR.map((item, idx) => {
          const histCash = monthlyCash[idx];
          const histCp = monthlyStocks[idx];
          const isGap = histCash === 0 && histCp === 0;
          const mNum = idx + 1;
          const ownedBadges = monthlyTickers[idx].map(tk => tk);
          const suggestedForMonth = coreList
            .filter(s => !s.owned && new RegExp(`(?:^|[^0-9])${mNum}(?:[^0-9]|$)`).test(s.monthsText || ''))
            .slice(0, 3)
            .map(s => `${s.ticker} (${s.yieldPct || s.rank})`);
          return `
            <div class="p-3.5 rounded-xl border ${isGap ? 'border-blue-200 dark:border-blue-900/70 bg-blue-50/40 dark:bg-blue-950/20' : 'border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/30 dark:bg-emerald-950/20'} flex flex-col justify-between gap-2">
              <div>
                <div class="flex items-center justify-between">
                  <span class="font-extrabold text-xs sm:text-sm text-slate-900 dark:text-white">${item.month}</span>
                  <span class="num text-[11px] font-bold ${isGap ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}">
                    ${histCash > 0 ? formatShortVND(histCash) : (histCp > 0 ? `+${histCp} CP` : 'Tháng trống')}
                  </span>
                </div>
                ${monthlyCount[idx] > 0 ? `<div class="mt-1.5 text-[10px] text-slate-500 dark:text-slate-400 font-semibold">${monthlyCount[idx]} đợt • ${monthlyTickers[idx].join(', ')}${histCash > 0 && histCp > 0 ? ` • +${histCp} cp thưởng` : ''}</div>` : ''}
                ${ownedBadges.length > 0 ? `
                  <div class="mt-2 flex flex-wrap gap-1">
                    ${ownedBadges.map(o => `<span class="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/70 text-emerald-800 dark:text-emerald-200 text-[10px] font-semibold">${o}</span>`).join('')}
                  </div>
                ` : ''}
                ${suggestedForMonth.length > 0 ? `
                  <div class="mt-1.5 flex flex-wrap gap-1">
                    ${suggestedForMonth.map(s => `<span class="px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/70 text-blue-800 dark:text-blue-200 text-[10px] font-semibold">+ ${s}</span>`).join('')}
                  </div>
                ` : ''}
              </div>
              <p class="text-[11px] text-slate-500 dark:text-slate-400 leading-snug pt-1 border-t border-slate-200/50 dark:border-slate-800">${item.tip}</p>
            </div>
          `;
        }).join('');
      }

      // Screened Core Dividend Stocks Table + Mobile Cards
      const screenerBody = document.getElementById('dividend-screener-tbody');
      const screenerMobile = document.getElementById('dividend-screener-mobile');
      const coreRows = getScreenedCore();
      const emptyCoreMsg = 'Chưa có mã nào trong bộ lọc cổ tức Core. Thêm thủ công hoặc import từ Google Sheet bên dưới.';
      if (screenerMobile) {
        screenerMobile.innerHTML = coreRows.length
          ? coreRows.map(s => `
          <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-1.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <span class="font-extrabold text-sm text-slate-900 dark:text-white">${escHtml(s.ticker)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">${escHtml(s.rank)} (${s.score})</span>
              </div>
              <span class="num font-bold text-emerald-600 dark:text-emerald-400">${escHtml(s.yieldPct || '—')}</span>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>Giá: <strong class="num text-slate-700 dark:text-slate-200">${Number(s.price || 0).toLocaleString('vi-VN')}</strong> • CT 5Y: <strong class="num">${Number(s.div5y || 0).toLocaleString('vi-VN')}</strong></span>
              <span>${s.owned ? '<span class="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">Đang nắm giữ</span>' : s.priority ? '<span class="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold">Ưu tiên lấp tháng</span>' : '<span class="px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px]">Theo dõi</span>'}</span>
            </div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400">Trả tháng: ${escHtml(s.monthsText || '—')} (${s.payouts} đợt/năm) • ROE/PE: ${escHtml(s.roe || '—')} / ${escHtml(s.pe || '—')}</div>
          </div>
        `).join('')
          : `<div class="py-5 px-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 text-center text-xs text-slate-400 leading-relaxed">${emptyCoreMsg}</div>`;
      }
      if (screenerBody) {
        screenerBody.innerHTML = coreRows.length
          ? coreRows.map(s => `
          <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
            <td class="py-2 px-2 font-extrabold text-slate-900 dark:text-white">${escHtml(s.ticker)}</td>
            <td class="py-2 px-2"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">${escHtml(s.rank)} (${s.score})</span></td>
            <td class="num py-2 px-2 text-right">${Number(s.price || 0).toLocaleString('vi-VN')}</td>
            <td class="num py-2 px-2 text-right font-bold text-emerald-600 dark:text-emerald-400">${escHtml(s.yieldPct)}</td>
            <td class="num py-2 px-2 text-right">${Number(s.div5y || 0).toLocaleString('vi-VN')}</td>
            <td class="num py-2 px-2 text-center font-semibold">${s.payouts}</td>
            <td class="py-2 px-2 text-slate-600 dark:text-slate-300">${escHtml(s.monthsText)}</td>
            <td class="num py-2 px-2 text-right text-slate-500">${escHtml(s.roe)} / ${escHtml(s.pe)}</td>
            <td class="py-2 px-2">
              ${s.owned
                ? '<span class="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">Đang nắm giữ</span>'
                : s.priority
                  ? '<span class="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold">Ưu tiên lấp tháng</span>'
                  : '<span class="px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px]">Theo dõi</span>'}
            </td>
          </tr>
        `).join('')
          : `<tr><td colspan="9" class="py-6 px-3 text-center text-xs text-slate-400">${emptyCoreMsg}</td></tr>`;
      }

      const formatAxisMoney = v => {
        const n = Number(v) || 0;
        if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'tr';
        return Math.round(n / 1000) + 'k';
      };
      const tickFontSize = window.innerWidth < 640 ? 10 : 11;

      // Monthly Chart (T1..T12)
      const mCtx = document.getElementById('dividend-monthly-chart');
      if (mCtx) {
        if (charts.divMonthly) charts.divMonthly.destroy();
        const isDark = document.documentElement.classList.contains('dark');
        const textColor = isDark ? '#94a3b8' : '#64748b';
        const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(148, 163, 184, 0.2)';

        charts.divMonthly = new Chart(mCtx, {
          type: 'bar',
          data: {
            labels: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'],
            datasets: [
              {
                label: 'Tiền mặt thực nhận (VNĐ)',
                data: monthlyCash,
                backgroundColor: monthlyCash.map(v => v === 0 ? 'rgba(59, 130, 246, 0.25)' : '#10b981'),
                borderRadius: 6
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              x: { grid: { display: false }, ticks: { color: textColor, maxRotation: 0, font: { size: tickFontSize, weight: 'bold' } } },
              y: { grid: { color: gridColor }, ticks: { color: textColor, font: { size: tickFontSize }, callback: formatAxisMoney } }
            },
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: {
                  label: ctx => `Tiền mặt: ${formatVND(ctx.parsed.y)} | CP thưởng: ${monthlyStocks[ctx.dataIndex]} cp`
                }
              }
            }
          }
        });
      }

      // Dividend Bar Chart by Ticker
      const barCtx = document.getElementById('dividend-bar-chart');
      if (barCtx) {
        if (charts.divByTicker) charts.divByTicker.destroy();
        const isDark = document.documentElement.classList.contains('dark');
        const textColor = isDark ? '#94a3b8' : '#64748b';
        const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(148, 163, 184, 0.2)';
        const sortedTickers = Object.entries(byTickerCash).sort((a, b) => b[1] - a[1]);

        charts.divByTicker = new Chart(barCtx, {
          type: 'bar',
          data: {
            labels: sortedTickers.map(x => x[0]),
            datasets: [{
              label: 'Cổ tức tiền mặt sau thuế (VNĐ)',
              data: sortedTickers.map(x => x[1]),
              backgroundColor: '#059669',
              borderRadius: 6
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              x: { grid: { display: false }, ticks: { color: textColor, maxRotation: 0, font: { size: tickFontSize, weight: 'bold' } } },
              y: { grid: { color: gridColor }, ticks: { color: textColor, font: { size: tickFontSize }, callback: formatAxisMoney } }
            },
            plugins: {
              legend: { display: false },
              tooltip: { callbacks: { label: c => formatVND(c.parsed.y) } }
            }
          }
        });
      }

      // Ledger Table + Mobile Cards
      const divBody = document.getElementById('dividend-tbody');
      const divMobile = document.getElementById('dividend-mobile');
      const divList = appData.dividends
        .map((d, idx) => ({ d, idx }))
        .filter(x => filterType === 'ALL' || x.d.type === filterType)
        .sort((a, b) => {
          const pa = divDateParts(a.d.date);
          const pb = divDateParts(b.d.date);
          const ta = pa ? new Date(pa.y, pa.m - 1, pa.d || 1).getTime() : 0;
          const tb = pb ? new Date(pb.y, pb.m - 1, pb.d || 1).getTime() : 0;
          if (ta !== tb) return tb - ta;
          return b.idx - a.idx;
        });
      const emptyDivMsg = 'Chưa có đợt cổ tức nào được ghi nhận.';
      if (divMobile) {
        divMobile.innerHTML = divList.length
          ? divList.map(({ d, idx }) => `
          <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-extrabold text-sm text-slate-900 dark:text-white">${escHtml(d.ticker)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${d.type === 'Tiền mặt' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'}">${escHtml(d.type)}</span>
                <span class="num text-[11px] text-slate-500">${escHtml(d.date)} • ${escHtml(d.broker)}</span>
              </div>
              <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                ${d.netCash > 0 ? `<span class="num font-bold text-emerald-600 dark:text-emerald-400">+${formatVND(d.netCash)}</span>` : ''}
                ${d.stockReceived > 0 ? `<span class="num font-bold text-blue-600 dark:text-blue-400">+${d.stockReceived} CP</span>` : ''}
                <span class="text-slate-500">KL chốt: <span class="num">${Number(d.shares || 0).toLocaleString('vi-VN')}</span>${d.rate ? ' • ' + escHtml(d.rate) : ''}</span>
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="openDividendEdit(${idx})" title="Sửa" aria-label="Sửa cổ tức ${escHtml(d.ticker)}" class="w-10 h-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-emerald-600">✎</button>
              <button type="button" onclick="deleteDividend(${idx})" title="Xóa" aria-label="Xóa cổ tức ${escHtml(d.ticker)}" class="w-10 h-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-rose-600">🗑</button>
            </div>
          </div>
        `).join('')
          : `<div class="py-5 px-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 text-center text-xs text-slate-400">${emptyDivMsg}</div>`;
      }
      if (divBody) {
        divBody.innerHTML = divList.length
          ? divList.map(({ d, idx }) => `
          <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
            <td class="num py-2.5 px-2.5 text-slate-500">${escHtml(d.date)}</td>
            <td class="py-2.5 px-2.5 font-extrabold">${escHtml(d.ticker)}</td>
            <td class="py-2.5 px-2.5 text-xs">${escHtml(d.broker)}</td>
            <td class="py-2.5 px-2.5">
              <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${d.type === 'Tiền mặt' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'}">${escHtml(d.type)}</span>
            </td>
            <td class="num py-2.5 px-2.5 text-right">${escHtml(d.rate || '—')}</td>
            <td class="num py-2.5 px-2.5 text-right">${Number(d.shares || 0).toLocaleString('vi-VN')}</td>
            <td class="num py-2.5 px-2.5 text-right font-bold text-emerald-600 dark:text-emerald-400">${d.netCash > 0 ? formatVND(d.netCash) : '—'}</td>
            <td class="num py-2.5 px-2.5 text-right font-bold text-blue-600 dark:text-blue-400">${d.stockReceived > 0 ? '+' + d.stockReceived + ' CP' : '—'}</td>
            <td class="py-2.5 px-2.5 whitespace-nowrap text-right">
              <button type="button" onclick="openDividendEdit(${idx})" title="Sửa" class="px-1.5 text-slate-400 hover:text-emerald-600">✎</button>
              <button type="button" onclick="deleteDividend(${idx})" title="Xóa" class="px-1.5 text-slate-400 hover:text-rose-600">🗑</button>
            </td>
          </tr>
        `).join('')
          : `<tr><td colspan="9" class="py-6 px-3 text-center text-xs text-slate-400">${emptyDivMsg}</td></tr>`;
      }
    }


    function getScreenedCore() {
      if (!Array.isArray(appData.screenedCore)) {
        appData.screenedCore = [];
      }
      // auto-flag owned from open positions
      const held = new Set((appData.openPositions || []).map(p => p.ticker));
      appData.screenedCore.forEach(s => { s.owned = held.has(s.ticker); });
      return appData.screenedCore;
    }
    function renderCoreManageTable() {
      const tb = document.getElementById('core-manage-tbody');
      const mob = document.getElementById('core-manage-mobile');
      const list = getScreenedCore();
      const emptyCore = 'Chưa có mã — thêm thủ công hoặc import Sheet.';
      if (mob) {
        mob.innerHTML = list.length
          ? list.map((s, i) => `
          <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-extrabold text-sm">${escHtml(s.ticker)}</span>
                <span class="text-[11px] text-slate-500">${escHtml(s.rank || '')} ${s.score != null ? '(' + s.score + ')' : ''}</span>
              </div>
              <div class="text-[11px] text-slate-500 mt-0.5">
                Giá: <strong class="num text-slate-700 dark:text-slate-200">${Number(s.price || 0).toLocaleString('vi-VN')}</strong> • Yield: <strong class="num text-emerald-600 dark:text-emerald-400">${escHtml(s.yieldPct || '—')}</strong> • ${escHtml(s.monthsText || '—')}
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="openCoreStockEdit(${i})" aria-label="Sửa ${escHtml(s.ticker)}" class="w-10 h-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-emerald-600">✎</button>
              <button type="button" onclick="deleteCoreStock(${i})" aria-label="Xóa ${escHtml(s.ticker)}" class="w-10 h-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-rose-600">🗑</button>
            </div>
          </div>`).join('')
          : `<div class="py-4 px-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 text-slate-400 text-xs text-center">${emptyCore}</div>`;
      }
      if (!tb) return;
      tb.innerHTML = list.map((s, i) => `
        <tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
          <td class="py-2 px-2 font-extrabold">${escHtml(s.ticker)}</td>
          <td class="py-2 px-2 text-xs">${escHtml(s.rank || '')} ${s.score != null ? '(' + s.score + ')' : ''}</td>
          <td class="num py-2 px-2 text-right">${Number(s.price || 0).toLocaleString('vi-VN')}</td>
          <td class="num py-2 px-2 text-right text-emerald-600 dark:text-emerald-400 font-bold">${escHtml(s.yieldPct || '—')}</td>
          <td class="py-2 px-2 text-xs text-slate-500">${escHtml(s.monthsText || '—')}</td>
          <td class="py-2 px-2 text-right whitespace-nowrap">
            <button type="button" onclick="openCoreStockEdit(${i})" class="px-1.5 text-slate-400 hover:text-emerald-600">✎</button>
            <button type="button" onclick="deleteCoreStock(${i})" class="px-1.5 text-slate-400 hover:text-rose-600">🗑</button>
          </td>
        </tr>`).join('') || `<tr><td colspan="6" class="py-3 px-2 text-slate-400 text-xs">${emptyCore}</td></tr>`;
    }
    const _renderDivSection = renderDividendsSection;
    renderDividendsSection = function () {
      _renderDivSection();
      renderCoreManageTable();
    };
    window.deleteCoreStock = async function (i) {
      const list = getScreenedCore();
      const s = list[i];
      if (!s) return;
      if (!(await showPwaConfirmModal({ title: 'Xóa mã khỏi bộ lọc Core', message: 'Xóa mã ' + s.ticker + ' khỏi bộ lọc Core?', danger: true, confirmText: 'Xóa' }))) return;
      list.splice(i, 1);
      saveData();
      renderDividendsSection();
      showToast('Đã xóa ' + s.ticker + ' khỏi Core');
    };
    window.closeCoreStockEdit = function () {
      const o = document.getElementById('core-edit-overlay');
      if (o) o.remove();
    };
    window.openCoreStockEdit = function (i) {
      const list = getScreenedCore();
      const s = i >= 0 ? list[i] : { ticker: '', rank: 'A | Core', score: 80, price: 0, yieldPct: '', div5y: 0, payouts: 1, monthsText: '', roe: '', pe: '', owned: false, priority: true };
      const inp = 'w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 mt-1';
      const o = document.createElement('div');
      o.id = 'core-edit-overlay';
      o.className = 'fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-sm';
      o.innerHTML = '<div class="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl flex flex-col max-h-[90dvh] overflow-hidden text-xs">'
        + '<div class="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 shrink-0"><h3 class="font-bold text-base text-slate-900 dark:text-white">' + (i >= 0 ? 'Sửa mã Core' : 'Thêm mã Core') + '</h3><button type="button" onclick="closeCoreStockEdit()" aria-label="Đóng" class="w-11 h-11 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-base">✕</button></div>'
        + '<div class="p-4 sm:p-5 overflow-y-auto flex-1 grid grid-cols-2 gap-3">'
        + '<label class="font-semibold">Mã CP<input id="ce-ticker" autocapitalize="characters" autocorrect="off" spellcheck="false" value="' + escHtml(s.ticker || '') + '" class="' + inp + ' uppercase font-bold" /></label>'
        + '<label class="font-semibold">Xếp loại<input id="ce-rank" value="' + escHtml(s.rank || 'A | Core') + '" class="' + inp + '" /></label>'
        + '<label class="font-semibold">Score<input id="ce-score" type="number" inputmode="numeric" value="' + (s.score || 0) + '" class="' + inp + ' num" /></label>'
        + '<label class="font-semibold">Giá<input id="ce-price" type="number" inputmode="numeric" value="' + (s.price || 0) + '" class="' + inp + ' num" /></label>'
        + '<label class="font-semibold">Yield (vd 9.3%)<input id="ce-yield" value="' + escHtml(s.yieldPct || '') + '" class="' + inp + '" /></label>'
        + '<label class="font-semibold">CT 5Y (đ/năm)<input id="ce-div5y" type="number" inputmode="numeric" value="' + (s.div5y || 0) + '" class="' + inp + ' num" /></label>'
        + '<label class="font-semibold">Đợt/năm<input id="ce-payouts" type="number" inputmode="numeric" value="' + (s.payouts || 1) + '" class="' + inp + ' num" /></label>'
        + '<label class="font-semibold">Tháng chi trả<input id="ce-months" value="' + escHtml(s.monthsText || '') + '" class="' + inp + '" /></label>'
        + '<label class="font-semibold">ROE<input id="ce-roe" value="' + escHtml(s.roe || '') + '" class="' + inp + '" /></label>'
        + '<label class="font-semibold">P/E<input id="ce-pe" value="' + escHtml(s.pe || '') + '" class="' + inp + '" /></label>'
        + '<label class="font-semibold col-span-2 flex items-center gap-2 min-h-[44px] cursor-pointer"><input id="ce-priority" type="checkbox" ' + (s.priority ? 'checked' : '') + ' class="w-5 h-5 accent-emerald-600" /> Ưu tiên lấp tháng trống</label>'
        + '</div>'
        + '<div class="px-4 sm:px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 shrink-0 bg-white dark:bg-slate-900"><button type="button" onclick="closeCoreStockEdit()" class="min-h-[44px] px-4 py-2 rounded-xl font-semibold border border-slate-200 dark:border-slate-700">Hủy</button><button type="button" onclick="saveCoreStockEdit(' + i + ')" class="min-h-[44px] px-5 py-2 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Lưu</button></div></div>';
      document.body.appendChild(o);
    };
    window.saveCoreStockEdit = function (i) {
      const ticker = (document.getElementById('ce-ticker').value || '').trim().toUpperCase();
      if (!ticker) return showToast('Nhập mã CP', 'error');
      const row = {
        ticker,
        rank: document.getElementById('ce-rank').value.trim() || 'A | Core',
        score: Number(document.getElementById('ce-score').value) || 0,
        price: Number(document.getElementById('ce-price').value) || 0,
        yieldPct: document.getElementById('ce-yield').value.trim(),
        div5y: Number(document.getElementById('ce-div5y').value) || 0,
        payouts: Number(document.getElementById('ce-payouts').value) || 1,
        monthsText: document.getElementById('ce-months').value.trim(),
        roe: document.getElementById('ce-roe').value.trim(),
        pe: document.getElementById('ce-pe').value.trim(),
        priority: document.getElementById('ce-priority').checked,
        owned: false
      };
      const list = getScreenedCore();
      if (i >= 0) list[i] = row; else list.push(row);
      list.sort((a, b) => (b.score || 0) - (a.score || 0));
      appData.screenedCore = list;
      closeCoreStockEdit();
      saveData();
      renderDividendsSection();
      showToast('Đã lưu mã Core ' + ticker);
    };

    function sheetToCsvUrl(url) {
      const u = (url || '').trim();
      if (!u) return '';
      if (/export\?format=csv/i.test(u) || /gviz\/tq\?.*out:csv/i.test(u) || u.endsWith('.csv')) return u;
      const m = u.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
      if (!m) return u;
      let gid = '0';
      const g = u.match(/[?#&]gid=([0-9]+)/);
      if (g) gid = g[1];
      // gviz endpoint works better for publicly shared sheets than /export
      return 'https://docs.google.com/spreadsheets/d/' + m[1] + '/gviz/tq?tqx=out:csv&gid=' + gid;
    }
    function parseCsv(text) {
      const rows = [];
      let row = [], cell = '', inQ = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i], next = text[i + 1];
        if (inQ) {
          if (ch === '"' && next === '"') { cell += '"'; i++; }
          else if (ch === '"') inQ = false;
          else cell += ch;
        } else {
          if (ch === '"') inQ = true;
          else if (ch === ',') { row.push(cell); cell = ''; }
          else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && next === '\n') i++;
            row.push(cell); cell = '';
            if (row.some(c => String(c).trim() !== '')) rows.push(row);
            row = [];
          } else cell += ch;
        }
      }
      if (cell.length || row.length) { row.push(cell); if (row.some(c => String(c).trim() !== '')) rows.push(row); }
      return rows;
    }
    function normHeader(h) {
      return String(h || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9%\/]+/g, '');
    }
    function parseVNNumber(v) {
      if (v == null || v === '') return 0;
      let s = String(v).trim();
      if (!s) return 0;
      // 142.400 -> 142400 ; 9,0% keep for yield parser
      if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/%/g, '').replace(/\s/g, '').replace(',', '.');
      const n = parseFloat(s.replace(/[^0-9.\-]/g, ''));
      return isNaN(n) ? 0 : n;
    }
    window.importCoreFromSheet = async function () {
      const status = document.getElementById('core-sheet-status');
      const rawUrl = (document.getElementById('core-sheet-url') || {}).value || appData.coreSheetUrl || '';
      const csvUrl = sheetToCsvUrl(rawUrl);
      if (!csvUrl) {
        if (status) status.textContent = 'Vui lòng dán link Google Sheet công khai trước rồi bấm Lọc & cập nhật.';
        return showToast('Thiếu link Google Sheet — hãy dán URL bảng tính trước.', 'error');
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const msg = 'Đang Offline — cần kết nối mạng để tải dữ liệu từ Google Sheet.';
        if (status) status.textContent = msg;
        return showToast(msg, 'error');
      }
      if (status) status.textContent = '⏳ Đang tải & lọc dữ liệu từ Sheet...';
      try {
        const proxies = [
          csvUrl,
          'https://api.allorigins.win/raw?url=' + encodeURIComponent(csvUrl),
          'https://corsproxy.io/?' + encodeURIComponent(csvUrl)
        ];
        let text = null, lastErr = null;
        for (const u of proxies) {
          try {
            const r = await fetch(u, { cache: 'no-store' });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            text = await r.text();
            if (text && text.length > 10 && !/sign in|accounts\.google|<html/i.test(text.slice(0, 300))) break;
            lastErr = new Error('Sheet chưa public hoặc trả về trang đăng nhập');
            text = null;
          } catch (e) { lastErr = e; }
        }
        if (!text) throw lastErr || new Error('Không đọc được Sheet');
        const rows = parseCsv(text);
        if (rows.length < 2) throw new Error('CSV trống hoặc không parse được');
        const headers = rows[0].map(normHeader);
        const col = (...names) => {
          for (const n of names) {
            const target = normHeader(n);
            let i = headers.indexOf(target);
            if (i >= 0) return i;
            i = headers.findIndex(h => h.includes(target) || target.includes(h));
            if (i >= 0) return i;
          }
          return -1;
        };
        // Map đúng sheet lọc cổ tức DEVIC (header tiếng Việt)
        const iTicker = col('ma', 'ticker', 'macp', 'symbol', 'code');
        if (iTicker < 0) throw new Error('Không thấy cột Mã / Ticker');
        const iRank = col('xeploai', 'rank', 'loai', 'grade');
        const iScore = col('tongdiem/100', 'tongdiem', 'score', 'diem');
        const iPrice = col('giahientai', 'gia', 'price', 'gialoc', 'close');
        const iYield = col('%cotuc tcbs', '%cotuctcbs', 'cotuctcbs', 'yield', 'tysuat');
        const iDiv5y = col('cotuctien5y(d/nam)', 'cotuctien5y', 'div5y', 'ct5y');
        const iPayouts = col('sodottra/nam', 'sodottra', 'payouts', 'dotnam');
        const iMonths = col('thangtracotuc', 'thangtra', 'months', 'thang');
        const iRoe = col('roe%', 'roe');
        const iPe = col('p/e', 'pe');
        const iNote = col('ghichu', 'note');
        const iPriority = col('priority', 'uutien');
        const out = [];
        for (let r = 1; r < rows.length; r++) {
          const row = rows[r];
          const ticker = String(row[iTicker] || '').trim().toUpperCase();
          if (!ticker || ticker.length > 12 || !/^[A-Z0-9]+$/.test(ticker)) continue;
          let yieldPct = iYield >= 0 ? String(row[iYield] || '').trim() : '';
          if (yieldPct) {
            const n = parseVNNumber(yieldPct);
            if (n > 0) yieldPct = (n <= 1 ? (n * 100).toFixed(1) : n.toFixed(1)).replace(/\.0$/, '') + '%';
            else if (!/%/.test(yieldPct)) yieldPct = yieldPct + '%';
          }
          const score = iScore >= 0 ? parseVNNumber(row[iScore]) : 0;
          const price = iPrice >= 0 ? Math.round(parseVNNumber(row[iPrice])) : 0;
          const rankRaw = iRank >= 0 ? String(row[iRank] || '').trim() : '';
          const rank = rankRaw || (score >= 85 ? 'A+ | Core' : score >= 70 ? 'A | Core' : 'Theo dõi');
          const priRaw = iPriority >= 0 ? String(row[iPriority] || '').toLowerCase() : '';
          // Ưu tiên lấp tháng: yield cao hoặc rank A+/A và months lấp gap
          const monthsText = iMonths >= 0 ? String(row[iMonths] || '').trim() : '';
          const priority = /1|true|yes|uu|x|✓|✔/.test(priRaw) || /A\+/.test(rank) || (score >= 85);
          out.push({
            ticker,
            rank,
            score,
            price,
            yieldPct,
            div5y: iDiv5y >= 0 ? Math.round(parseVNNumber(row[iDiv5y])) : 0,
            payouts: iPayouts >= 0 ? Math.round(parseVNNumber(row[iPayouts])) || 1 : 1,
            monthsText,
            roe: iRoe >= 0 ? (String(row[iRoe] || '').trim() + (String(row[iRoe]||'').includes('%') ? '' : (row[iRoe] ? '%' : ''))) : '',
            pe: iPe >= 0 ? (String(row[iPe] || '').trim() + (String(row[iPe]||'').includes('x') ? '' : (row[iPe] ? 'x' : ''))) : '',
            priority,
            owned: false,
            note: iNote >= 0 ? String(row[iNote] || '').trim() : ''
          });
        }
        if (!out.length) throw new Error('Không có dòng mã hợp lệ — kiểm tra cột Mã');
        out.sort((a, b) => (b.score || 0) - (a.score || 0));
        appData.screenedCore = out;
        appData.coreSheetUrl = rawUrl.trim();
        saveData();
        renderDividendsSection();
        if (status) status.textContent = 'Đã lọc ' + out.length + ' mã từ Sheet (sort theo TỔNG ĐIỂM). Cập nhật lúc ' + new Date().toLocaleString('vi-VN');
        showToast('Đã import ' + out.length + ' mã Core từ Sheet');
      } catch (e) {
        const msg = (e && e.message) ? e.message : String(e);
        if (status) status.textContent = 'Lỗi: ' + msg;
        showToast('Import Sheet thất bại: ' + msg, 'error');
      }
    };


    window.deleteDividend = async function deleteDividend(idx) {
      const d = appData.dividends[idx];
      if (!d) return;
      if (!(await showPwaConfirmModal({ title: 'Xóa đợt cổ tức', message: 'Xóa đợt cổ tức ' + d.ticker + ' ngày ' + d.date + '?', danger: true, confirmText: 'Xóa' }))) return;
      appData.dividends.splice(idx, 1);
      saveData();
      renderDividendsSection();
      if (typeof updateAdvisorHealthScore === 'function') updateAdvisorHealthScore();
      showToast('Đã xóa cổ tức ' + d.ticker);
    };
    window.closeDividendEdit = function closeDividendEdit() {
      const o = document.getElementById('div-edit-overlay');
      if (o) o.remove();
    };
    window.openDividendEdit = function openDividendEdit(idx) {
      const d = appData.dividends[idx];
      if (!d) return;
      const [dd, mm, yy] = (d.date || '').split('/');
      const iso = yy ? (yy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0')) : '';
      const isCash = d.type === 'Tiền mặt';
      const val = isCash
        ? (d.shares > 0 ? Math.round((d.netCash || 0) / 0.95 / d.shares) : 0)
        : (d.stockReceived || 0);
      const inp = 'w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 mt-1';
      const o = document.createElement('div');
      o.id = 'div-edit-overlay';
      o.className = 'fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-sm';
      o.innerHTML = '<div class="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl flex flex-col max-h-[90dvh] overflow-hidden text-xs">'
        + '<div class="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 shrink-0"><h3 class="font-bold text-base text-slate-900 dark:text-white">Sửa đợt cổ tức</h3><button type="button" onclick="closeDividendEdit()" aria-label="Đóng" class="w-11 h-11 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-base">✕</button></div>'
        + '<div class="p-4 sm:p-5 overflow-y-auto flex-1 grid grid-cols-2 gap-3">'
        + '<label class="font-semibold">Mã CP<input id="de-ticker" autocapitalize="characters" autocorrect="off" spellcheck="false" value="' + escHtml(d.ticker || '') + '" class="' + inp + ' uppercase font-bold" /></label>'
        + '<label class="font-semibold">Ngày<input id="de-date" type="date" value="' + iso + '" class="' + inp + '" /></label>'
        + '<label class="font-semibold">Loại<select id="de-type" class="' + inp + '"><option value="Tiền mặt"' + (isCash ? ' selected' : '') + '>Tiền mặt</option><option value="Cổ phiếu"' + (!isCash ? ' selected' : '') + '>Cổ phiếu</option></select></label>'
        + '<label class="font-semibold">Sàn<select id="de-broker" class="' + inp + '"><option' + (d.broker === 'VPS' ? ' selected' : '') + '>VPS</option><option' + (d.broker === 'TCBS' ? ' selected' : '') + '>TCBS</option></select></label>'
        + '<label class="font-semibold">KL chốt quyền<input id="de-shares" type="number" inputmode="numeric" min="1" value="' + (d.shares || 0) + '" class="' + inp + ' num" /></label>'
        + '<label class="font-semibold">' + (isCash ? 'Mức CT / CP (đ)' : 'Số CP nhận thêm') + '<input id="de-val" type="number" inputmode="numeric" min="0" value="' + val + '" class="' + inp + ' num" /></label>'
        + '<label class="font-semibold col-span-2">Ghi chú<input id="de-note" value="' + String(d.note || '').replace(/"/g, '&quot;') + '" class="' + inp + '" /></label>'
        + '</div>'
        + '<div class="px-4 sm:px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 shrink-0 bg-white dark:bg-slate-900"><button type="button" onclick="closeDividendEdit()" class="min-h-[44px] px-4 py-2 rounded-xl font-semibold border border-slate-200 dark:border-slate-700">Hủy</button><button type="button" onclick="saveDividendEdit(' + idx + ')" class="min-h-[44px] px-5 py-2 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Lưu</button></div></div>';
      document.body.appendChild(o);
      if (window.lucide) safeCreateIcons();
    };
    window.saveDividendEdit = function saveDividendEdit(idx) {
      const d = appData.dividends[idx];
      if (!d) return;
      const ticker = (document.getElementById('de-ticker').value || '').trim().toUpperCase();
      const raw = document.getElementById('de-date').value;
      const type = document.getElementById('de-type').value;
      const broker = document.getElementById('de-broker').value;
      const shares = Number(document.getElementById('de-shares').value);
      const val = Number(document.getElementById('de-val').value);
      const note = (document.getElementById('de-note').value || '').trim();
      if (!ticker || !(shares > 0)) return showToast('Nhập đủ mã và khối lượng', 'error');
      const parts = raw ? raw.split('-') : [];
      const monthNum = parts.length === 3 ? parseInt(parts[1], 10) : (d.monthNum || 1);
      const dateFormatted = parts.length === 3 ? (parts[2] + '/' + parts[1] + '/' + parts[0]) : d.date;
      let netCash = 0, stockReceived = 0, rateStr = d.rate || '';
      if (type === 'Tiền mặt') {
        netCash = Math.round(shares * val * 0.95);
        rateStr = ((val / 10000) * 100).toFixed(1) + '%';
      } else {
        stockReceived = Math.round(val);
        rateStr = shares > 0 ? ((stockReceived / shares) * 100).toFixed(1) + '%' : rateStr;
      }
      appData.dividends[idx] = { date: dateFormatted, monthNum, ticker, broker, type, rate: rateStr, shares, netCash, stockReceived, note: note || d.note || '' };
      closeDividendEdit();
      saveData();
      renderDividendsSection();
      if (typeof updateAdvisorHealthScore === 'function') updateAdvisorHealthScore();
      showToast('Đã cập nhật cổ tức ' + ticker);
    };

    window.handleAddDividend = function handleAddDividend(e) {
      e.preventDefault();
      const ticker = document.getElementById('div-ticker').value.trim().toUpperCase();
      const rawDate = document.getElementById('div-date').value;
      const type = document.getElementById('div-type').value;
      const broker = document.getElementById('div-broker').value;
      const shares = Number(document.getElementById('div-shares').value);
      const val = Number(document.getElementById('div-value').value);

      if (!ticker || !shares || !val) return;
      const dateParts = rawDate ? rawDate.split('-') : [];
      const monthNum = dateParts.length === 3 ? parseInt(dateParts[1], 10) : (new Date().getMonth() + 1);
      const dateFormatted = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}` : new Date().toLocaleDateString('vi-VN');

      let netCash = 0;
      let stockReceived = 0;
      let rateStr = '';

      if (type === 'Tiền mặt') {
        netCash = Math.round(shares * val * 0.95);
        rateStr = ((val / 10000) * 100).toFixed(1) + '%';
      } else {
        stockReceived = Math.round(val);
        rateStr = ((stockReceived / shares) * 100).toFixed(1) + '%';
      }

      appData.dividends.unshift({
        date: dateFormatted,
        monthNum,
        ticker,
        broker,
        type,
        rate: rateStr,
        shares,
        netCash,
        stockReceived,
        note: 'Ghi nhận mới'
      });
      { const _p = divDateParts(dateFormatted); if (_p) divCalYear = _p.y; } // lịch nhảy tới năm của đợt vừa thêm

      saveData();
      e.target.reset();
      renderDividendsSection();
      if (typeof updateAdvisorHealthScore === 'function') updateAdvisorHealthScore();
      showToast(`Đã thêm cổ tức ${ticker} (${netCash > 0 ? formatVND(netCash) : '+' + stockReceived + ' CP'})`);
    };

    // -------------------------------------------------------------------------
    // 7. ADVISOR DIAGNOSTICS & REBALANCE SIMULATOR (TAB 4)
    // -------------------------------------------------------------------------
    function updateAdvisorHealthScore() {
      const snap = getCurrentSnapshot();
      const m = calculatePyramidMetrics(snap);

      if (m.total <= 0) {
        document.getElementById('advisor-health-score').innerHTML = `—<span class="text-lg text-slate-300">/100</span>`;
        document.getElementById('advisor-health-label').textContent = 'Chưa có dữ liệu';
        document.getElementById('advisor-summary-text').textContent =
          'Chưa có số liệu tài sản. Hãy cập nhật số dư kỳ hiện tại hoặc thêm danh mục cổ phiếu để hệ thống chẩn đoán sức khỏe tài chính.';
        document.getElementById('advisor-strengths-list').innerHTML = '<li class="text-slate-400">Chưa có dữ liệu tài sản để phân tích.</li>';
        document.getElementById('advisor-warnings-list').innerHTML = '<li class="text-slate-400">Chưa phát hiện cảnh báo.</li>';
        document.getElementById('advisor-actions-list').innerHTML = '<li class="flex items-start gap-2"><span class="text-blue-500 font-bold">1.</span><span>Cập nhật số dư 4 tầng tài sản ở tab Tháp Tài Sản hoặc nhập danh mục cổ phiếu bằng Google Sheet.</span></li>';
        return;
      }

      let score = 85;
      if (m.pct1 < 15) score -= 8;
      if (m.pct4 > 10) score -= 10;
      if (m.pct3 >= 25 && m.pct3 <= 50) score += 5;
      score = Math.min(98, Math.max(50, score));

      document.getElementById('advisor-health-score').innerHTML = `${score}<span class="text-lg text-slate-300">/100</span>`;
      document.getElementById('advisor-health-label').textContent = score >= 85 ? 'Rất Vững Vàng' : score >= 75 ? 'Cân Đối Tốt' : 'Cần Tái Cơ Cấu';
      document.getElementById('advisor-summary-text').textContent =
        `Tại kỳ ${snap.label}, tổng tài sản ròng đạt ${formatVND(m.total)}. Cơ cấu: Tầng 1 ${m.pct1.toFixed(1)}%, Tầng 2 ${m.pct2.toFixed(1)}%, Tầng 3 ${m.pct3.toFixed(1)}%, Tầng 4 ${m.pct4.toFixed(1)}%.`;
    }

    window.updateRebalanceSimulator = function updateRebalanceSimulator() {
      const snap = getCurrentSnapshot();
      const m = calculatePyramidMetrics(snap);
      const newCap = Math.max(0, Number(document.getElementById('sim-new-capital')?.value) || 0);
      const p1 = Number(document.getElementById('sim-pct-t1')?.value) || 0;
      const p2 = Number(document.getElementById('sim-pct-t2')?.value) || 0;
      const p3 = Number(document.getElementById('sim-pct-t3')?.value) || 0;

      document.getElementById('sim-lbl-t1').textContent = p1 + '%';
      document.getElementById('sim-lbl-t2').textContent = p2 + '%';
      document.getElementById('sim-lbl-t3').textContent = p3 + '%';

      const sumPct = p1 + p2 + p3;
      const norm = sumPct > 0 ? 100 / sumPct : 0;
      const addT1 = newCap * ((p1 * norm) / 100);
      const addT2 = newCap * ((p2 * norm) / 100);
      const addT3 = newCap * ((p3 * norm) / 100);
      const newTotal = m.total + newCap;

      const cards = [
        { title: 'Tầng 1 Phòng Thủ Mới', add: addT1, total: m.tier1 + addT1, color: 'text-blue-600 dark:text-blue-400' },
        { title: 'Tầng 2 Thu Nhập Mới', add: addT2, total: m.tier2 + addT2, color: 'text-amber-600 dark:text-amber-400' },
        { title: 'Tầng 3 Tăng Trưởng Mới', add: addT3, total: m.tier3 + addT3, color: 'text-emerald-600 dark:text-emerald-400' },
        { title: 'Tầng 4 Crypto (Giữ nguyên)', add: 0, total: m.tier4, color: 'text-rose-600 dark:text-rose-400' }
      ];

      const grid = document.getElementById('simulator-result-grid');
      if (grid) {
        grid.innerHTML = cards.map(c => {
          const pct = newTotal > 0 ? ((c.total / newTotal) * 100).toFixed(1) : '0.0';
          return `
            <div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80">
              <div class="text-xs font-semibold text-slate-500 dark:text-slate-400">${c.title}</div>
              <div class="num text-base font-extrabold mt-1 ${c.color}">${formatVND(c.total)} (${pct}%)</div>
              <div class="text-[11px] text-slate-400 mt-0.5">${c.add > 0 ? '+' + formatVND(c.add) + ' vốn mới' : 'Tỷ trọng tự động giảm về ' + pct + '%'}</div>
            </div>
          `;
        }).join('');
      }
    };

    // -------------------------------------------------------------------------
    // 8. DATA EXPORT & FACTORY RESET (TAB 5)
    // -------------------------------------------------------------------------
    window.exportPortfolioCSV = function exportPortfolioCSV() {
      const rows = [
        ['Ma_CP', 'San', 'Nganh', 'KL_Goc', 'CP_Co_Tuc', 'Tong_KL', 'Gia_Von_TB', 'Gia_Thi_Truong', 'Gia_Tri_Thi_Truong'],
        ...appData.openPositions.map(p => [
          p.ticker, p.broker, p.sector, p.qty, p.divQty || 0, p.qty + (p.divQty || 0),
          p.avgCost, p.marketPrice, (p.qty + (p.divQty || 0)) * p.marketPrice
        ])
      ];
      const csvContent = '\uFEFF' + rows.map(r => r.join(',')).join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'DEVIC_Danh_Muc_Co_Phieu.csv';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Đã xuất file CSV danh mục cổ phiếu!');
    };

    window.exportBackupJSON = function exportBackupJSON() {
      const blob = new Blob([JSON.stringify(stripSecrets(appData), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'DEVIC_Wealth_Backup.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Đã tải file sao lưu JSON!');
    };

    window.confirmResetFactoryData = async function confirmResetFactoryData() {
      const ok = await showPwaConfirmModal({
        title: 'Đặt lại toàn bộ dữ liệu trống',
        message: 'Thao tác này sẽ xóa các số liệu tài sản, cổ phiếu, giao dịch và cổ tức hiện tại để bắt đầu lại từ dữ liệu trống. Hệ thống sẽ tự chụp 1 bản sao lưu dự phòng trên máy trước khi thực hiện. Tiếp tục?',
        danger: true,
        confirmText: 'Sao lưu & Đặt lại trống'
      });
      if (!ok) return;
      await saveBackupSnapshot(appData, 'pre_reset', 'Sao lưu trước khi đặt lại dữ liệu trống');
      const keep = { ai: appData.ai, sync: appData.sync };
      appData = normalizeLoaded(ensureRecordIds(createEmptyDefaultData()));
      appData.ai = keep.ai; appData.sync = keep.sync;
      aiChatHistory = [
        {
          role: 'assistant',
          text: 'Dữ liệu đã được đặt lại trống! Hãy nhập số dư tài sản hoặc dán link Google Sheet danh mục cổ phiếu để AI đọc và cập nhật cho bạn.'
        }
      ];
      saveData();
      initApp();
      await renderBackupSnapshotsList();
      showToast('Đã đặt lại dữ liệu trống (bản cũ đã được sao lưu cục bộ).');
    };

    // -------------------------------------------------------------------------
    // 8B. LIVE AI FINANCIAL ADVISOR CHAT ENGINE (GEMINI API + PORTFOLIO CONTEXT)
    // -------------------------------------------------------------------------
    function buildPortfolioContextSummary() {
      const snap = getCurrentSnapshot();
      const m = calculatePyramidMetrics(snap);
      const stockLines = appData.openPositions.length
        ? appData.openPositions.map(p => {
            const totalQty = p.qty + (p.divQty || 0);
            const cost = p.qty * p.avgCost;
            const val = totalQty * p.marketPrice;
            const pnlPct = cost > 0 ? (((val - cost) / cost) * 100).toFixed(1) : '0.0';
            return `- ${p.ticker} (${p.sector}, ${p.broker}): ${totalQty} cp (gồm ${p.divQty || 0} cp cổ tức), vốn TB ${p.avgCost.toLocaleString('vi-VN')}đ, giá TT ${p.marketPrice.toLocaleString('vi-VN')}đ, giá trị ${formatShortVND(val)} (${pnlPct}%)`;
          }).join('\n')
        : '(Chưa có cổ phiếu nào trong danh mục)';

      const totalCashDiv = appData.dividends.reduce((sum, d) => sum + (d.netCash || 0), 0);
      const coreTop = getScreenedCore().slice(0, 8).map(s => `${s.ticker} (${s.rank}, Yield ${s.yieldPct || '—'}, trả ${s.monthsText || '—'})`).join(', ');

      return `
DỮ LIỆU TÀI CHÍNH HIỆN TẠI CỦA NGƯỜI DÙNG (DEVIC Wealth):
1. Kỳ theo dõi hiện tại: ${snap.label}
- Tổng tài sản ròng: ${formatVND(m.total)}
- Tầng 1 (Phòng thủ: Tiền mặt ${formatShortVND(snap.cash)}, Vàng ${formatShortVND(snap.gold)}, Bảo hiểm ${formatShortVND(snap.insurance)}): ${formatVND(m.tier1)} (${m.pct1.toFixed(1)}% - Chuẩn 30-40%)
- Tầng 2 (Tạo thu nhập: Tiết kiệm ${formatShortVND(snap.savings)}, Trái phiếu ${formatShortVND(snap.bonds)}): ${formatVND(m.tier2)} (${m.pct2.toFixed(1)}% - Chuẩn 20-30%)
- Tầng 3 (Tăng trưởng: Cổ phiếu ${formatShortVND(snap.stocks)}, CCQ TCBS ${formatShortVND(snap.fundTcbs)}, CCQ Topi ${formatShortVND(snap.fundTopi)}): ${formatVND(m.tier3)} (${m.pct3.toFixed(1)}% - Chuẩn 25-35%)
- Tầng 4 (Rủi ro: Crypto): ${formatVND(m.tier4)} (${m.pct4.toFixed(1)}% - Ngưỡng an toàn <10%)
- Ghi chú kỳ: ${snap.note || 'Không có'}

2. Danh mục cổ phiếu đang nắm giữ (${appData.openPositions.length} mã):
${stockLines}
- Lợi nhuận đã chốt đã ghi nhận: ${formatVND(appData.realizedStats?.netProfit || 0)}.

3. Cổ tức & Bộ lọc cổ phiếu cổ tức:
- Tổng cổ tức tiền mặt đã nhận sau thuế (${appData.dividends.length} đợt): ${formatVND(totalCashDiv)} + ${appData.dividends.reduce((x, d) => x + (d.stockReceived || 0), 0)} cổ phiếu thưởng.
- Tháng đã có cổ tức tiền mặt: ${[...new Set(appData.dividends.filter(d => d.netCash > 0).map(d => d.monthNum))].sort((x, y) => x - y).join(', ') || 'chưa có'}; các tháng còn trống: ${[1,2,3,4,5,6,7,8,9,10,11,12].filter(m => !appData.dividends.some(d => d.netCash > 0 && d.monthNum === m)).join(', ') || 'không'}.
- Bộ lọc cổ tức A+/A Core của người dùng: ${coreTop || '(Chưa có mã nào trong bộ lọc)'}.
      `.trim();
    }

    // Superseded by Section 8C formatChatMarkdown

    function renderAiChatMessages() {
      const containers = [
        document.getElementById('advisor-chat-messages'),
        document.getElementById('floating-chat-messages')
      ].filter(Boolean);

      const html = aiChatHistory.map(msg => {
        if (msg.role === 'user') {
          return `
            <div class="flex justify-end">
              <div class="max-w-[85%] rounded-2xl rounded-tr-sm px-3.5 py-2.5 bg-emerald-600 text-white shadow-sm leading-relaxed">
                ${formatChatMarkdown(msg.text)}
              </div>
            </div>
          `;
        }
        const sourcesHtml = (msg.sources && msg.sources.length > 0) ? `
          <div class="mt-2 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 flex flex-wrap items-center gap-1.5">
            <span class="text-[10px] font-semibold text-slate-400">Nguồn mới nhất:</span>
            ${msg.sources.slice(0, 3).map(s => `
              <a href="${s.uri}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium hover:underline max-w-[180px] truncate">
                <span>${s.title}</span>
              </a>
            `).join('')}
          </div>
        ` : '';

        return `
          <div class="flex items-start gap-2">
            <div class="w-6 h-6 rounded-lg bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0 mt-0.5 font-bold text-[10px]">AI</div>
            <div class="max-w-[88%] rounded-2xl rounded-tl-sm px-3.5 py-2.5 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700 shadow-sm leading-relaxed">
              <div>${formatChatMarkdown(msg.text)}</div>
              ${sourcesHtml}
              ${insightBtn(msg)}
            </div>
          </div>
        `;
      }).join('') + (isAiChatLoading ? `
        <div class="flex items-center gap-2 text-xs text-slate-400 italic pl-1">
          <span class="w-2 h-2 rounded-full bg-emerald-500 animate-bounce"></span>
          <span>${appData.ai && appData.ai.useSearch ? 'AI đang tra cứu thị trường mới nhất & phân tích danh mục...' : 'AI đang phân tích nhanh danh mục...'}</span>
        </div>
      ` : '');

      containers.forEach(c => {
        c.innerHTML = html;
        c.scrollTop = c.scrollHeight;
      });
    }

    window.toggleFloatingAiChat = function toggleFloatingAiChat() {
      const drawer = document.getElementById('floating-ai-drawer');
      if (!drawer) return;
      drawer.classList.toggle('hidden');
      if (!drawer.classList.contains('hidden')) {
        renderAiChatMessages();
        if (window.innerWidth >= 768) {
          document.getElementById('floating-chat-input')?.focus();
        }
      }
      safeCreateIcons();
    };

    window.clearAiChatHistory = function clearAiChatHistory() {
      aiChatHistory = [
        {
          role: 'assistant',
          text: 'Đã làm mới cuộc trò chuyện! Mình đã nạp dữ liệu tháp tài sản & danh mục mới nhất của bạn. Bạn cần tư vấn khoản đầu tư nào?'
        }
      ];
      renderAiChatMessages();
    };

    window.sendQuickAiPrompt = function sendQuickAiPrompt(promptText) {
      return sendMessageToGeminiAdvisor(promptText);
    };

    window.handleAiChatSubmit = function handleAiChatSubmit(e, inputId) {
      e.preventDefault();
      const input = document.getElementById(inputId);
      const text = (input?.value || '').trim();
      if (!text || isAiChatLoading) return;
      input.value = '';
      sendMessageToGeminiAdvisor(text);
    };

    let serverApiStatus = null; // null = unknown, true = /api/health ok, false = static host
    async function detectServerApi() {
      if (serverApiStatus !== null) return serverApiStatus;
      if (typeof window === 'undefined' || window.location.protocol === 'file:') {
        serverApiStatus = false;
        return false;
      }
      try {
        const r = await fetch('/api/health', { signal: AbortSignal.timeout(2000) });
        serverApiStatus = r.ok;
      } catch {
        serverApiStatus = false;
      }
      return serverApiStatus;
    }

    async function callGeminiWithRetry(payload, maxRetries = 1, modelOverride = '', timeoutMs = 22000) {
      const apiKey = (appData.ai && appData.ai.key || '').trim();
      if (!apiKey) throw new Error('Chưa có Gemini API key — nhập trong Cài đặt Gemini phía trên ô chat');
      const model = modelOverride || (appData.ai && appData.ai.model) || 'gemini-2.5-flash-lite';
      const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      let delay = 700;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          if (response.ok) {
            return await response.json();
          }
          if ((response.status === 429 || response.status >= 500) && attempt < maxRetries) {
            await new Promise(r => setTimeout(r, delay));
            delay *= 2;
            continue;
          }
          const errBody = await response.json().catch(() => ({}));
          throw new Error(errBody.error?.message || `Gemini HTTP ${response.status}`);
        } catch (fetchErr) {
          if (fetchErr && fetchErr.name === 'AbortError') {
            if (attempt === maxRetries) throw new Error(`Gemini (${model}) phản hồi quá chậm (>${Math.round(timeoutMs / 1000)}s)`);
          } else if (attempt === maxRetries) {
            throw fetchErr;
          }
          await new Promise(r => setTimeout(r, delay));
          delay *= 2;
        } finally {
          clearTimeout(timer);
        }
      }
    }

    async function clientSideGeminiFallback(payload) {
      const apiKey = (appData.ai && appData.ai.key || '').trim();
      if (!apiKey) {
        throw new Error('Chưa có API key Gemini. Vui lòng nhập Gemini API Key hoặc cấu hình AI bên thứ 3 trong Cài đặt AI phía trên.');
      }
      const contents = payload.contents;
      const systemInstruction = payload.systemInstruction;
      const useSearch = Boolean(payload.useSearch);

      const geminiBody = {};
      if (systemInstruction) {
        geminiBody.systemInstruction = { parts: [{ text: systemInstruction }] };
      }
      if (Array.isArray(contents)) {
        geminiBody.contents = contents.map(c => {
          if (typeof c === 'string') return { role: 'user', parts: [{ text: c }] };
          return c;
        });
      } else {
        geminiBody.contents = [{ role: 'user', parts: [{ text: String(contents) }] }];
      }
      if (useSearch) {
        geminiBody.tools = [{ googleSearch: {} }];
      }
      if (payload.responseMimeType) {
        geminiBody.generationConfig = { responseMimeType: payload.responseMimeType };
      }

      const model = payload.modelOverride || (appData.ai && appData.ai.model) || 'gemini-2.5-flash-lite';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), payload.timeoutMs || 22000);
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(geminiBody),
          signal: controller.signal
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error?.message || `Gemini API HTTP ${resp.status}`);
        }
        const candidate = data.candidates?.[0];
        const text = (candidate?.content?.parts || []).map(p => p.text || '').filter(Boolean).join('\n');
        const chunks = candidate?.groundingMetadata?.groundingChunks || [];
        const sources = chunks.map(c => ({ uri: c?.web?.uri || '', title: c?.web?.title || '' })).filter(s => s.uri && s.title);
        return { ok: true, text, sources, engine: `Gemini Client (${model})` };
      } finally {
        clearTimeout(timer);
      }
    }

    async function callServerAi(payload, maxRetries = 1) {
      let delay = 700;
      const preferredProvider = payload?.preferredProvider || (appData.ai && appData.ai.primary) || 'auto';
      const apiKey = (appData.ai && appData.ai.key) || '';
      const thirdPartyKeys = { ...(appData.ai && appData.ai.thirdPartyKeys) };
      if (appData.ai && appData.ai.others) {
        Object.keys(appData.ai.others).forEach(k => {
          if (appData.ai.others[k]?.key) thirdPartyKeys[k] = appData.ai.others[k].key;
        });
      }
      const modelOverride = payload?.modelOverride || (preferredProvider === 'gemini' ? (appData.ai && appData.ai.model) : undefined);
      const bodyPayload = { ...payload, ...(modelOverride ? { modelOverride } : {}), preferredProvider, apiKey, thirdPartyKeys };
      const timeoutMs = payload?.timeoutMs || 25000;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetch('/api/ai/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyPayload),
            signal: controller.signal
          });
          const data = await response.json().catch(() => ({}));
          if (response.ok && data.ok) {
            serverApiStatus = true;
            return data;
          }
          if ((response.status === 404 || response.status === 405) && (!payload?.preferredProvider || payload.preferredProvider === 'gemini' || payload.preferredProvider === 'auto')) {
            serverApiStatus = false;
            return await clientSideGeminiFallback(payload);
          }
          if ((response.status === 429 || response.status >= 500) && attempt < maxRetries) {
            await new Promise(r => setTimeout(r, delay));
            delay *= 2;
            continue;
          }
          throw new Error(data.error || `HTTP ${response.status}`);
        } catch (fetchErr) {
          if (attempt === maxRetries) {
            if (apiKey && (!payload?.preferredProvider || payload.preferredProvider === 'gemini' || payload.preferredProvider === 'auto')) {
              try {
                return await clientSideGeminiFallback(payload);
              } catch (clientErr) {
                throw clientErr;
              }
            }
            if (fetchErr && fetchErr.name === 'AbortError') {
              throw new Error(`Máy chủ AI phản hồi quá chậm (>${Math.round(timeoutMs / 1000)}s)`);
            }
            throw fetchErr;
          }
          await new Promise(r => setTimeout(r, delay));
          delay *= 2;
        } finally {
          clearTimeout(timer);
        }
      }
    }

    // Superseded by Section 8C multi-provider sendMessageToGeminiAdvisor

    // =========================================================================
    // 8C. NÂNG CẤP: SỬA SỐ DƯ THEO THÁNG • SYNC GOOGLE SHEET • GIÁ REALTIME • AI
    // =========================================================================
    const ITEMS = [['cash','Tiền mặt','#2563eb'],['gold','Vàng','#3b82f6'],['insurance','Bảo hiểm','#60a5fa'],['savings','Tiết kiệm','#f59e0b'],['bonds','Trái phiếu','#fbbf24'],['stocks','Cổ phiếu','#10b981'],['fundTcbs','CCQ TCBS','#34d399'],['fundTopi','CCQ Topi','#6ee7b7'],['crypto','Crypto','#f43f5e']];
    const $ = id => document.getElementById(id);
    const numVal = id => Number(($(id).value || '').replace(/\D/g, '')) || 0;
    document.addEventListener('input', e => {
      if (e.target.dataset && e.target.dataset.money !== undefined) {
        const d = e.target.value.replace(/\D/g, '');
        e.target.value = d ? Number(d).toLocaleString('vi-VN') : '';
      }
    });
    const _openEdit = window.openEditSnapshotModal;
    window.openEditSnapshotModal = function () {
      _openEdit();
      document.querySelectorAll('[data-money]').forEach(i => i.dispatchEvent(new Event('input', { bubbles: true })));
    };
    window.fillStocksFromPortfolio = function () {
      const v = appData.openPositions.reduce((s, p) => s + (p.qty + (p.divQty || 0)) * p.marketPrice, 0);
      $('inp-stocks').value = Math.round(v);
      $('inp-stocks').dispatchEvent(new Event('input', { bubbles: true }));
    };
    function stripSecrets(d) { const c = JSON.parse(JSON.stringify(d)); delete c.ai; delete c.sync; return c; }

    // ---- Tháng: thêm / xóa / báo cáo chuyển dịch ----
    window.addMonth = async function () {
      const d = new Date();
      const def = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      const rawId = await showPwaPromptModal({ title: 'Thêm kỳ theo dõi mới', label: 'Nhập tháng cần thêm (định dạng YYYY-MM):', defaultValue: def, placeholder: '2026-12' });
      const id = (rawId || '').trim();
      if (!id) return;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(id)) return showToast('Sai định dạng, ví dụ 2026-12', 'error');
      if (!appData.monthlyAssets.some(m => m.id === id)) {
        const prev = appData.monthlyAssets.filter(m => m.id < id).pop() || appData.monthlyAssets[appData.monthlyAssets.length - 1];
        appData.monthlyAssets.push({ ...prev, id, label: 'Tháng ' + id.slice(5) + '/' + id.slice(0, 4), note: '' });
        appData.monthlyAssets.sort((a, b) => (a.id < b.id ? -1 : 1));
      }
      appData.selectedMonthId = id;
      saveData(); initMonthSelector(); renderPyramidSection(); renderNetWorthTrendChart();
      openEditSnapshotModal();
    };
    window.deleteMonth = async function () {
      if (appData.monthlyAssets.length < 2) return showToast('Cần giữ lại ít nhất 1 tháng', 'error');
      const s = getCurrentSnapshot();
      if (!(await showPwaConfirmModal({ title: 'Xóa tháng đang chọn', message: 'Xóa toàn bộ số dư của "' + s.label + '"?', danger: true, confirmText: 'Xóa tháng' }))) return;
      appData.monthlyAssets = appData.monthlyAssets.filter(m => m.id !== s.id);
      appData.selectedMonthId = appData.monthlyAssets[appData.monthlyAssets.length - 1].id;
      saveData(); initMonthSelector(); renderPyramidSection(); renderNetWorthTrendChart();
    };
    const _renderTrend = renderNetWorthTrendChart;
    renderNetWorthTrendChart = function () { _renderTrend(); renderShiftReport(); };
    function renderShiftReport() {
      const ms = appData.monthlyAssets;
      const dark = document.documentElement.classList.contains('dark');
      const tc = dark ? '#94a3b8' : '#64748b';
      const ctx = $('shift-chart');
      if (ctx) {
        if (charts.shift) charts.shift.destroy();
        charts.shift = new Chart(ctx, {
          type: 'line',
          data: {
            labels: ms.map(m => m.label.replace(' (Hiện tại)', '')),
            datasets: ITEMS.map(([k, n, c]) => ({ label: n, data: ms.map(m => +((m[k] || 0) / 1e6).toFixed(1)), borderColor: c, backgroundColor: c + 'cc', fill: true, tension: 0.25, pointRadius: 2, borderWidth: 1.5 }))
          },
          options: {
            responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
            scales: {
              x: { grid: { display: false }, ticks: { color: tc, font: { size: 11 } } },
              y: { stacked: true, grid: { color: 'rgba(148,163,184,.18)' }, ticks: { color: tc, font: { size: 11 }, callback: v => v + ' tr' } }
            },
            plugins: { legend: { labels: { color: tc, boxWidth: 12, font: { size: 11 } } }, tooltip: { callbacks: { label: c => c.dataset.label + ': ' + c.parsed.y + ' tr' } } }
          }
        });
      }
      const tb = $('shift-tbody');
      if (!tb) return;
      tb.innerHTML = ms.map((m, i) => {
        const t = calculatePyramidMetrics(m).total;
        const p = i ? calculatePyramidMetrics(ms[i - 1]).total : null;
        const d = p == null ? null : t - p;
        const col = d == null ? '' : d >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400';
        let mv = '—';
        if (i) {
          const top = ITEMS.map(([k, n]) => [n, (m[k] || 0) - (ms[i - 1][k] || 0)]).filter(x => x[1]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3);
          if (top.length) mv = top.map(([n, v]) => `${n} <b class="${v > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}">${v > 0 ? '+' : ''}${formatShortVND(v)}</b>`).join(' • ');
        }
        return `<tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"><td class="py-2.5 px-2 font-semibold">${m.label}</td><td class="num py-2.5 px-2 text-right font-semibold">${formatVND(t)}</td><td class="num py-2.5 px-2 text-right font-bold ${col}">${d == null ? '—' : (d >= 0 ? '+' : '') + formatShortVND(d)}</td><td class="num py-2.5 px-2 text-right ${col}">${p > 0 ? (d >= 0 ? '+' : '') + ((d / p) * 100).toFixed(1) + '%' : '—'}</td><td class="py-2.5 px-2 text-[11px] text-slate-500 dark:text-slate-400">${mv}</td></tr>`;
      }).join('');
    }

    // ---- AI: cài đặt, ngữ cảnh đầy đủ, lưu lịch sử chat, markdown ----
    function syncGeminiModelUi(modelsList) {
      const sel = $('ai-model-select');
      const inp = $('ai-model');
      const cur = (appData.ai && appData.ai.model) || 'gemini-2.5-flash-lite';
      const baseList = Array.isArray(modelsList) && modelsList.length ? modelsList : (AI_MODELS.gemini || []);
      const combined = Array.from(new Set([
        'gemini-flash-lite-latest',
        'gemini-2.5-flash-lite',
        'gemini-2.5-flash',
        'gemini-2.0-flash',
        ...baseList
      ].filter(Boolean)));
      if (sel) {
        const hasCur = combined.includes(cur);
        sel.innerHTML = combined.map(m => {
          const hint = /flash-lite/i.test(m) ? ' (Nhanh nhất)' : /2\.5-flash$/i.test(m) ? ' (Cân bằng)' : /pro/i.test(m) ? ' (Sâu)' : '';
          return `<option value="${escHtml(m)}">${escHtml(m + hint)}</option>`;
        }).join('') + '<option value="__custom__">Nhập tên model khác...</option>';
        sel.value = hasCur ? cur : '__custom__';
        if (inp) {
          inp.value = cur;
          inp.classList.toggle('hidden', hasCur);
        }
      } else if (inp) {
        inp.value = cur;
      }
    }

    window.onGeminiModelSelectChange = function (val) {
      const inp = $('ai-model');
      if (val === '__custom__') {
        if (inp) {
          inp.classList.remove('hidden');
          inp.focus();
        }
        return;
      }
      if (inp) {
        inp.value = val;
        inp.classList.add('hidden');
      }
      saveAiSettings();
    };

    window.saveAiSettings = function () {
      if ($('ai-key')) appData.ai.key = $('ai-key').value.trim();
      const sel = $('ai-model-select');
      const inp = $('ai-model');
      if (sel && sel.value && sel.value !== '__custom__') {
        appData.ai.model = sel.value;
        if (inp) inp.value = sel.value;
      } else if (inp) {
        appData.ai.model = inp.value.trim() || 'gemini-2.5-flash-lite';
      }
      if ($('ai-use-search')) {
        appData.ai.useSearch = Boolean($('ai-use-search').checked);
      }
      advFailedHash = null;
      saveData(true);
      updateAiSheetBackupStatus();
    };
    window.loadGeminiModels = async function () {
      saveAiSettings();
      if (!appData.ai.key && !(await detectServerApi())) {
        return showToast('Vui lòng nhập Gemini API key trước đã', 'error');
      }
      try {
        const ids = await geminiModelIds();
        if (ids.length) {
          AI_MODELS.gemini = ids;
          syncGeminiModelUi(ids);
          showToast(`Đã tải ${ids.length} model Gemini vào danh sách chọn!`, 'success');
        }
      } catch (e) {
        showToast('Không lấy được danh sách model: ' + errText(e), 'error');
      }
    };
    const _ctx0 = buildPortfolioContextSummary;
    buildPortfolioContextSummary = function () {
      const h = appData.monthlyAssets.map(m => `- ${m.label}: tổng ${formatShortVND(calculatePyramidMetrics(m).total)} | ${ITEMS.map(([k, n]) => n + ' ' + formatShortVND(m[k] || 0)).join(', ')}${m.note ? ' | ' + m.note : ''}`).join('\n');
      const pe = appData.priceEngine || {};
      return _ctx0() + '\n\n4. Lịch sử tài sản theo tháng (dùng để phân tích chuyển dịch):\n' + h + '\n\n5. Giá cổ phiếu cập nhật lần cuối: ' + (pe.lastUpdated || 'chưa đồng bộ') + ' (nguồn: ' + [...new Set(appData.openPositions.map(p => p.priceSource))].join(', ') + ').';
    };
    const _renderChat = renderAiChatMessages;
    renderAiChatMessages = function () {
      _renderChat();
      try { localStorage.setItem('devic_chat_v1', JSON.stringify(aiChatHistory.slice(-40))); void persistOfflineState(appData, aiChatHistory); } catch (e) {}
    };
    function formatChatMarkdown(text) {
      return (text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/^#{1,4}\s*(.+)$/gm, '<strong class="font-bold">$1</strong>')
        .replace(/^\s*[\*\-]\s+(.+)$/gm, '• $1')
        .replace(/\*\*(.+?)\*\*/g, '<strong class="font-bold">$1</strong>')
        .replace(/`([^`]+)`/g, '<code class="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-[11px]">$1</code>')
        .replace(/\n/g, '<br>');
    }

    // ---- Đồng bộ Google Sheet qua Apps Script ----
    const GAS_CODE = `const TOKEN = 'DOI-MAT-KHAU-NAY';
function out(o){return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);}
function doGet(){return out({ok:true,msg:'DEVIC sync dang chay'});}
function doPost(e){
  try{
    var b=JSON.parse(e.postData.contents);
    if(b.token!==TOKEN) return out({ok:false,error:'Sai token'});
    var ss=SpreadsheetApp.getActiveSpreadsheet();
    if(b.action==='push'){save_(ss,b.state);return out({ok:true});}
    if(b.action==='pull'){return out({ok:true,state:load_(ss)});}
    if(b.action==='prices'){return out({ok:true,prices:prices_(b.tickers)});}
    return out({ok:false,error:'Action la'});
  }catch(err){return out({ok:false,error:String(err)});}
}
function sh_(ss,n){return ss.getSheetByName(n)||ss.insertSheet(n);}
function save_(ss,s){
  var j=JSON.stringify(s),rows=[];
  for(var i=0;i<j.length;i+=40000)rows.push([j.substr(i,40000)]);
  var t=sh_(ss,'DEVIC_STATE');t.clear();t.getRange(1,1,rows.length,1).setValues(rows);
  var K=['cash','gold','insurance','savings','bonds','stocks','fundTcbs','fundTopi','crypto'];
  var m=sh_(ss,'DEVIC_TaiSan_Thang');m.clear();
  var a=[['Thang','Nhan'].concat(K,['Ghi chu'])];
  s.monthlyAssets.forEach(function(x){a.push(["'"+x.id,x.label].concat(K.map(function(k){return x[k]||0;}),[x.note||'']));});
  m.getRange(1,1,a.length,a[0].length).setValues(a);
  var p=sh_(ss,'DEVIC_CoPhieu');p.clear();
  var b=[['Ma','San','Nganh','KL goc','CP co tuc','Gia von','Gia TT','Nguon gia']];
  s.openPositions.forEach(function(x){b.push([x.ticker,x.broker,x.sector,x.qty,x.divQty||0,x.avgCost,x.marketPrice,x.priceSource||'']);});
  p.getRange(1,1,b.length,8).setValues(b);
}
function load_(ss){
  var t=ss.getSheetByName('DEVIC_STATE');
  if(!t||t.getLastRow()<1)return null;
  return JSON.parse(t.getRange(1,1,t.getLastRow(),1).getValues().map(function(r){return r[0];}).join(''));
}
function prices_(tk){
  var o={};
  try{JSON.parse(UrlFetchApp.fetch('https://bgapidatafeed.vps.com.vn/getliststockdata/'+tk.join(',')).getContentText()).forEach(function(x){var v=x.lastPrice||x.r;if(v)o[x.sym]=v;});}catch(e){}
  tk.forEach(function(t){if(o[t])return;try{o[t]=JSON.parse(UrlFetchApp.fetch('https://api-finfo.vndirect.com.vn/v4/stock_prices?sort=date&size=1&q=code:'+t).getContentText()).data[0].close;}catch(e){}});
  return o;
}`;
    let syncEngine = null;
    function setSyncStatus(msg, kind) {
      const el = $('sync-status'); if (!el) return;
      el.textContent = msg;
      el.className = 'text-xs font-semibold ' + (kind === 'ok' ? 'text-emerald-600 dark:text-emerald-400' : kind === 'err' ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500');
    }
    function updateSyncStatusBar(snapshot) {
      const dot = $('pwa-sync-dot');
      const label = $('pwa-sync-label');
      const tabStatus = $('sync-status');
      const colorMap = {
        online: 'bg-emerald-500',
        synced: 'bg-emerald-500',
        syncing: 'bg-amber-500 animate-ping',
        pending: 'bg-amber-500',
        offline: 'bg-slate-400',
        failed: 'bg-rose-500',
        conflict: 'bg-rose-600 animate-pulse'
      };
      if (dot) dot.className = 'w-2 h-2 rounded-full shrink-0 ' + (colorMap[snapshot.status] || 'bg-slate-400');
      if (label) label.textContent = snapshot.message;
      if (tabStatus) {
        const kind = (snapshot.status === 'synced' || snapshot.status === 'online') ? 'ok' : (snapshot.status === 'failed' || snapshot.status === 'conflict') ? 'err' : 'info';
        setSyncStatus(snapshot.message, kind);
      }
    }
    async function syncCall(body) {
      const s = appData.sync;
      if (!s.url) throw new Error('Chưa có URL Apps Script');
      const r = await fetch(s.url, { method: 'POST', body: JSON.stringify({ token: s.token, ...body }) });
      return r.json();
    }
    window.saveSyncSettings = function () {
      appData.sync.url = $('sync-url').value.trim();
      appData.sync.token = $('sync-token').value.trim();
      appData.sync.auto = $('sync-auto').checked;
      saveData(true);
      if (syncEngine) updateSyncStatusBar(syncEngine.getStatusSnapshot());
      updateAiSheetBackupStatus();
    };
    window.connectSheet = function () { saveSyncSettings(); pullFromSheet(false); };
    window.pushToSheet = async function (silent) {
      if (!appData.sync || !appData.sync.url) {
        if (!silent) showToast('Chưa nhập URL Google Apps Script ở tab Dữ Liệu', 'error');
        return;
      }
      if (!syncEngine) return;
      await syncEngine.enqueuePush(appData);
      const ok = await syncEngine.processQueue(!!silent);
      if (ok && !silent) showToast('Đã đẩy dữ liệu lên Google Sheet');
    };
    window.pullFromSheet = async function (auto) {
      if (!syncEngine) return;
      await syncEngine.pullNow(!auto);
    };
    window.syncNowSmart = async function () {
      if (!syncEngine) return;
      if (!navigator.onLine) {
        showToast('Đang Offline — dữ liệu vẫn lưu an toàn trong IndexedDB và sẽ tự đồng bộ khi có mạng.', 'info');
        return;
      }
      if (!appData.sync || !appData.sync.url) {
        switchTab('data');
        showToast('Hãy cấu hình URL Apps Script ở tab Dữ Liệu để đồng bộ Google Sheet.', 'info');
        return;
      }
      const pending = await syncEngine.refreshPendingCount();
      if (pending > 0) {
        const ok = await syncEngine.processQueue(false);
        if (ok) showToast('Đã đồng bộ toàn bộ thay đổi offline lên Google Sheet!');
      } else {
        await syncEngine.pullNow(true);
      }
    };
    window.copyGasCode = function () { navigator.clipboard.writeText(GAS_CODE).then(() => showToast('Đã copy code Apps Script')); };

    // ---- Giá cổ phiếu realtime: nhiều nguồn, tự dự phòng ----
    const PRICE_SOURCES = [
      { name: 'VPS', batch: true, url: t => 'https://bgapidatafeed.vps.com.vn/getliststockdata/' + t.join(','), parse: j => Object.fromEntries((Array.isArray(j) ? j : []).map(x => [x.sym, x.lastPrice || x.r])) },
      { name: 'TCBS', url: t => `https://apipubaws.tcbs.com.vn/stock-insight/v1/intraday/${t}/his/paging?page=0&size=1&headIndex=-1`, parse: (j, t) => ({ [t]: j && j.data && j.data[0] && j.data[0].p }) },
      { name: 'VNDirect', url: t => `https://api-finfo.vndirect.com.vn/v4/stock_prices?sort=date&size=1&q=code:${t}`, parse: (j, t) => ({ [t]: j && j.data && j.data[0] && j.data[0].close }) }
    ];
    async function fetchJson(url, proxy) {
      const c = new AbortController(), to = setTimeout(() => c.abort(), 7000);
      try {
        const r = await fetch(proxy ? proxy + encodeURIComponent(url) : url, { signal: c.signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
      } finally { clearTimeout(to); }
    }
    async function pricesFromGemini(tk) {
      const r = await callServerAi({
        contents: 'Dùng Google Search tra giá khớp gần nhất (VNĐ) của các mã cổ phiếu Việt Nam: ' + tk.join(', ') + '. Chỉ trả về JSON dạng {"HPG":28200}, không giải thích.',
        useSearch: true
      }, 1);
      const t = (r && r.text) || '';
      const m = t.match(/\{[\s\S]*\}/);
      return m ? JSON.parse(m[0]) : {};
    }
    window.fetchAutoStockPrices = async function (silent = false) {
      if (isFetchingPrices) return;
      const tk = appData.openPositions.map(p => p.ticker);
      if (!tk.length) {
        if (!silent) showToast('Danh mục cổ phiếu đang trống — chưa có mã nào để cập nhật giá.', 'info');
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        updatePriceStatusBadge('idle', 'Offline • Đang dùng giá đã lưu');
        if (!silent) showToast('Đang Offline — dùng giá cổ phiếu đã lưu trong máy.', 'info');
        return;
      }
      isFetchingPrices = true;
      const spins = ['header-price-spin-icon', 'main-price-spin-icon'].map($);
      spins.forEach(s => s && s.classList.add('animate-spin'));
      updatePriceStatusBadge('loading', 'Đang đồng bộ giá...');
      const cfg = appData.priceEngine, got = {}, log = [];
      const need = () => tk.filter(t => !got[t]);
      const take = (src, map) => {
        let n = 0;
        tk.forEach(t => { if (got[t]) return; const v = normalizeVNStockPrice(map && map[t]); if (v) { got[t] = { v, src }; n++; } });
        log.push(src + (n ? ' ✓' + n : ' ✗'));
      };
      try {
        // 1. Server-side stock price proxy (avoids browser CORS)
        if (cfg.enableApi) {
          try {
            const pr = await fetch('/api/stocks/prices?tickers=' + encodeURIComponent(need().join(',')));
            const pj = await pr.json();
            if (pr.ok && pj.prices) {
              const bySrc = {};
              Object.entries(pj.prices).forEach(([sym, info]) => {
                const sName = (info && info.source) || 'Server';
                bySrc[sName] = bySrc[sName] || {};
                bySrc[sName][sym] = info.price;
              });
              Object.entries(bySrc).forEach(([sName, map]) => take(sName, map));
            }
          } catch (e) {
            log.push('Proxy ✗');
          }
          for (const s of PRICE_SOURCES) {
            if (!need().length) break;
            try {
              if (s.batch) take(s.name, s.parse(await fetchJson(s.url(need()), cfg.corsProxy)));
              else { const m = {}; await Promise.all(need().map(async t => { try { Object.assign(m, s.parse(await fetchJson(s.url(t), cfg.corsProxy), t)); } catch (e) {} })); take(s.name, m); }
            } catch (e) { log.push(s.name + ' ✗'); }
          }
        }
        if (need().length && appData.sync.url) { try { const r = await syncCall({ action: 'prices', tickers: need() }); take('Apps Script', r.prices); } catch (e) { log.push('Apps Script ✗'); } }
        if (need().length && cfg.enableFeed && cfg.feedUrl) { try { take('Sheet/Feed', await fetchFromCustomFeed(cfg.feedUrl)); } catch (e) { log.push('Feed ✗'); } }
        if (need().length && !silent) { try { take('Gemini Search', await pricesFromGemini(need())); } catch (e) { log.push('Gemini ✗'); } }
        appData.openPositions.forEach(p => { const g = got[p.ticker]; if (g) { p.marketPrice = g.v; p.priceSource = g.src; } });
        const n = Object.keys(got).length;
        const now = new Date();
        cfg.lastUpdated = now.toLocaleTimeString('vi-VN') + ' ' + now.toLocaleDateString('vi-VN');
        cfg.status = n === tk.length ? 'success' : n ? 'warn' : 'error';
        cfg.statusMessage = `${n}/${tk.length} mã • ${log.join(' · ')}`;
        saveData(); syncPriceConfigToUI(); renderStocksSection();
        if (!silent) n ? showToast(`Đã cập nhật giá ${n}/${tk.length} mã (${log.join(' · ')})`, n === tk.length ? 'success' : 'info')
          : showToast('Không nguồn nào trả giá. Bạn có thể dùng Google Sheets CSV hoặc Dán nhanh bảng giá.', 'error');
      } finally {
        isFetchingPrices = false;
        spins.forEach(s => s && s.classList.remove('animate-spin'));
      }
    };

    // ---- AI Google Sheet & File Importer for Stock Portfolio ----
    let pendingStockSheetResult = null;
    let pendingStockFile = null; // { name, mimeType, base64 }

    window.clearStockSheetFile = function () {
      pendingStockFile = null;
      const inp = $('stock-sheet-file');
      if (inp) inp.value = '';
      const chip = $('stock-sheet-file-chip');
      if (chip) chip.classList.add('hidden');
      const nameEl = $('stock-sheet-file-name');
      if (nameEl) nameEl.textContent = '';
    };

    function setStockSheetFile(file) {
      if (!file) return;
      if (file.size > 15 * 1024 * 1024) {
        showToast('File vượt quá 15MB, vui lòng chọn file nhỏ hơn.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const base64 = result.includes(',') ? result.split(',')[1] : result;
        pendingStockFile = {
          name: file.name || 'tai_lieu',
          mimeType: file.type || '',
          base64
        };
        const chip = $('stock-sheet-file-chip');
        const nameEl = $('stock-sheet-file-name');
        if (nameEl) nameEl.textContent = `${pendingStockFile.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
        if (chip) chip.classList.remove('hidden');
        void window.analyzeStockGoogleSheet(true);
      };
      reader.onerror = () => {
        showToast('Không thể đọc file từ máy của bạn.', 'error');
      };
      reader.readAsDataURL(file);
    }

    function initStockSheetDropzone() {
      const zone = $('stock-sheet-dropzone');
      const rawBox = $('stock-sheet-raw');
      const fileInput = $('stock-sheet-file');

      if (fileInput && !fileInput.dataset.bound) {
        fileInput.dataset.bound = '1';
        fileInput.addEventListener('change', (e) => {
          const f = e.target?.files?.[0];
          if (f) setStockSheetFile(f);
        });
      }

      if (zone && !zone.dataset.bound) {
        zone.dataset.bound = '1';
        const highlight = (on) => {
          zone.classList.toggle('border-emerald-500', on);
          zone.classList.toggle('bg-emerald-50/70', on);
          zone.classList.toggle('dark:bg-emerald-950/30', on);
        };
        ['dragenter', 'dragover'].forEach(evt => {
          zone.addEventListener(evt, (e) => {
            e.preventDefault();
            e.stopPropagation();
            highlight(true);
          });
        });
        ['dragleave', 'drop'].forEach(evt => {
          zone.addEventListener(evt, (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (evt === 'drop') {
              highlight(false);
              const f = e.dataTransfer?.files?.[0];
              if (f) {
                setStockSheetFile(f);
              } else {
                const droppedText = e.dataTransfer?.getData('text/plain');
                if (droppedText && rawBox) {
                  rawBox.value = droppedText;
                  void window.analyzeStockGoogleSheet(true);
                }
              }
            } else if (!zone.contains(e.relatedTarget)) {
              highlight(false);
            }
          });
        });
      }

      if (rawBox && !rawBox.dataset.boundPaste) {
        rawBox.dataset.boundPaste = '1';
        rawBox.addEventListener('paste', (e) => {
          const items = e.clipboardData?.items;
          if (!items) return;
          for (const item of items) {
            if (item.kind === 'file') {
              const f = item.getAsFile();
              if (f) {
                e.preventDefault();
                setStockSheetFile(f);
                return;
              }
            }
          }
        });
      }
    }

    window.clearStockSheetPreview = function () {
      pendingStockSheetResult = null;
      const prev = $('stock-sheet-preview');
      if (prev) prev.classList.add('hidden');
      const status = $('stock-sheet-status');
      if (status) status.classList.add('hidden');
    };

    window.analyzeStockGoogleSheet = async function (useRaw = false) {
      const sheetUrl = ($('stock-sheet-url')?.value || '').trim();
      const sheetName = ($('stock-sheet-name')?.value || '').trim();
      const rawText = ($('stock-sheet-raw')?.value || '').trim();
      const hasFile = Boolean(pendingStockFile && pendingStockFile.base64);
      const isRawOrFile = Boolean(useRaw || hasFile || (rawText && !sheetUrl));
      const statusEl = $('stock-sheet-status');
      const spinIcon = $('stock-sheet-spin-icon');
      const btn = $('btn-ai-read-stock-sheet');

      if (!isRawOrFile && !sheetUrl) {
        showToast('Vui lòng dán link Google Sheet, dán dữ liệu, hoặc thả file vào.', 'error');
        $('stock-sheet-url')?.focus();
        return;
      }
      if (isRawOrFile && !rawText && !hasFile) {
        showToast('Vui lòng dán bảng dữ liệu hoặc thả file (PDF, Excel, Word, CSV) vào ô bên dưới.', 'error');
        $('stock-sheet-raw')?.focus();
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const msg = 'Đang Offline — cần kết nối mạng để AI đọc Google Sheet hoặc phân tích tài liệu.';
        if (statusEl) { statusEl.classList.remove('hidden'); statusEl.textContent = '⚠ ' + msg; }
        return showToast(msg, 'error');
      }
      if (statusEl) {
        statusEl.classList.remove('hidden');
        statusEl.textContent = hasFile
          ? `⏳ AI đang đọc file "${pendingStockFile.name}" và trích xuất danh mục cổ phiếu...`
          : isRawOrFile
            ? '⏳ AI đang phân tích dữ liệu bảng vừa dán...'
            : '⏳ AI đang tải Google Sheet và phân tích cấu trúc danh mục cổ phiếu...';
      }
      if (spinIcon) spinIcon.classList.add('animate-spin');
      if (btn) btn.disabled = true;

      try {
        const thirdPartyKeys = { ...(appData.ai && appData.ai.thirdPartyKeys) };
        if (appData.ai && appData.ai.others) {
          Object.keys(appData.ai.others).forEach(k => {
            if (appData.ai.others[k]?.key) thirdPartyKeys[k] = appData.ai.others[k].key;
          });
        }
        const primaryProv = (appData.ai && appData.ai.primary) || 'auto';
        const primCfg = primaryProv !== 'gemini' && primaryProv !== 'auto' ? aiCfg(primaryProv) : null;
        const resp = await fetch('/api/stocks/parse-sheet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sheetUrl: isRawOrFile ? '' : sheetUrl,
            sheetName,
            rawText: isRawOrFile ? rawText : '',
            fileName: isRawOrFile && hasFile ? pendingStockFile.name : '',
            fileMimeType: isRawOrFile && hasFile ? pendingStockFile.mimeType : '',
            fileBase64: isRawOrFile && hasFile ? pendingStockFile.base64 : '',
            preferredProvider: primaryProv,
            apiKey: (appData.ai && appData.ai.key) || '',
            thirdPartyKeys,
            modelOverride: primaryProv === 'gemini' ? (appData.ai && appData.ai.model) : (primCfg && primCfg.model) || '',
            customBase: (primCfg && primCfg.base) || '',
            customKey: (primCfg && primCfg.key) || ''
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || `Không thể phân tích dữ liệu (HTTP ${resp.status})`);
        }

        const positions = Array.isArray(data.openPositions) ? data.openPositions : [];
        const trades = Array.isArray(data.tradeLog) ? data.tradeLog : [];
        const divs = Array.isArray(data.dividends) ? data.dividends : [];

        if (!positions.length && !trades.length && !divs.length) {
          throw new Error('AI không tìm thấy mã cổ phiếu hoặc dữ liệu danh mục hợp lệ trong tài liệu này.');
        }

        pendingStockSheetResult = {
          sheetUrl: isRawOrFile ? '' : sheetUrl,
          summary: data.summary || '',
          openPositions: positions,
          tradeLog: trades,
          dividends: divs
        };

        if (sheetUrl && !isRawOrFile) {
          appData.stockSheetUrl = sheetUrl;
          saveData(true);
        }

        const prev = $('stock-sheet-preview');
        const sumEl = $('stock-sheet-summary');
        const badgesEl = $('stock-sheet-extra-badges');
        const tbody = $('stock-sheet-preview-tbody');
        const extraWrap = $('stock-sheet-extra-wrap');

        if (sumEl) sumEl.textContent = data.summary || `Tìm thấy ${positions.length} mã cổ phiếu.`;
        if (badgesEl) {
          const badges = [
            `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 font-bold">${positions.length} mã cổ phiếu</span>`
          ];
          if (trades.length) badges.push(`<span class="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 font-bold">${trades.length} giao dịch</span>`);
          if (divs.length) badges.push(`<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-bold">${divs.length} đợt cổ tức</span>`);
          badgesEl.innerHTML = badges.join('');
        }
        if (extraWrap) {
          extraWrap.classList.toggle('hidden', trades.length === 0 && divs.length === 0);
        }
        if (tbody) {
          tbody.innerHTML = positions.length
            ? positions.map(p => `
                <tr>
                  <td class="py-2 px-2.5 font-extrabold text-slate-900 dark:text-white">${escHtml(p.ticker)}</td>
                  <td class="py-2 px-2.5">
                    <div class="font-medium">${escHtml(p.sector)}</div>
                    <div class="text-[10px] text-slate-400">${escHtml(p.broker)}</div>
                  </td>
                  <td class="num py-2 px-2.5 text-right font-semibold">${Number(p.qty || 0).toLocaleString('vi-VN')}</td>
                  <td class="num py-2 px-2.5 text-right text-emerald-600 dark:text-emerald-400">${p.divQty > 0 ? '+' + p.divQty : '—'}</td>
                  <td class="num py-2 px-2.5 text-right">${Number(p.avgCost || 0).toLocaleString('vi-VN')}</td>
                  <td class="num py-2 px-2.5 text-right font-bold">${Number(p.marketPrice || 0).toLocaleString('vi-VN')}</td>
                  <td class="py-2 px-2.5 text-slate-500 max-w-xs truncate">${escHtml(p.reason || '—')}</td>
                </tr>
              `).join('')
            : '<tr><td colspan="7" class="py-4 px-2.5 text-center text-slate-400">Không có vị thế đang mở, chỉ có nhật ký giao dịch / cổ tức.</td></tr>';
        }
        if (prev) prev.classList.remove('hidden');
        if (statusEl) {
          const extraTxt = `${trades.length ? `, ${trades.length} giao dịch` : ''}${divs.length ? `, ${divs.length} cổ tức` : ''}`;
          statusEl.textContent = `✓ ${data.engine || 'AI'} đã đọc xong (${positions.length} mã cổ phiếu${extraTxt}). Kiểm tra xem trước bên dưới rồi bấm "Cập nhật vào Dashboard".`;
        }
        showToast(`${data.engine || 'AI'} đã đọc xong dữ liệu!`);
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        if (statusEl) statusEl.textContent = '⚠ ' + msg;
        showToast('Đọc Sheet thất bại: ' + msg, 'error');
      } finally {
        if (spinIcon) spinIcon.classList.remove('animate-spin');
        if (btn) btn.disabled = false;
      }
    };

    window.applyStockSheetPreview = function () {
      if (!pendingStockSheetResult) return;
      const mode = $('stock-sheet-mode')?.value || 'replace';
      const syncPyramid = !!$('stock-sheet-sync-pyramid')?.checked;
      const includeExtra = !!$('stock-sheet-include-extra')?.checked;
      const incoming = pendingStockSheetResult.openPositions || [];

      if (incoming.length > 0) {
        if (mode === 'replace') {
          appData.openPositions = incoming.map(p => ({ ...p }));
        } else {
          const byTicker = new Map(appData.openPositions.map(p => [p.ticker, p]));
          incoming.forEach(p => {
            byTicker.set(p.ticker, { ...p });
          });
          appData.openPositions = Array.from(byTicker.values());
        }
      }

      if (includeExtra) {
        const trades = pendingStockSheetResult.tradeLog || [];
        const divs = pendingStockSheetResult.dividends || [];
        if (trades.length) {
          appData.tradeLog = mode === 'replace' ? trades : [...trades, ...appData.tradeLog];
          const wins = appData.tradeLog.filter(t => t.status === 'WIN' && t.netPnl > 0).reduce((s, t) => s + t.netPnl, 0);
          const losses = appData.tradeLog.filter(t => t.status === 'LOSS' && t.netPnl < 0).reduce((s, t) => s + t.netPnl, 0);
          appData.realizedStats = {
            netProfit: wins + losses,
            grossProfit: wins + losses,
            totalWins: wins,
            totalLosses: losses
          };
        }
        if (divs.length) {
          appData.dividends = mode === 'replace' ? divs : [...divs, ...appData.dividends];
        }
      }

      if (syncPyramid) {
        const totalStockValue = appData.openPositions.reduce(
          (sum, p) => sum + (p.qty + (p.divQty || 0)) * p.marketPrice,
          0
        );
        const snap = getCurrentSnapshot();
        if (snap) snap.stocks = Math.round(totalStockValue);
      }

      saveData();
      clearStockSheetPreview();
      clearStockSheetFile();
      renderStocksSection();
      renderPyramidSection();
      renderNetWorthTrendChart();
      renderDividendsSection();
      updateAdvisorHealthScore();
      showToast(`Đã cập nhật ${appData.openPositions.length} mã cổ phiếu vào Dashboard!`);
    };

    function countConfiguredAiKeys() {
      return 1;
    }

    function updateAiSheetBackupStatus() {
      const el = $('ai-sheet-backup-status');
      if (el) el.textContent = 'AI cố vấn được kết nối sẵn qua máy chủ bảo mật.';
    }

    window.backupAiKeysToSheetNow = async function () {
      showToast('AI đã được cấu hình sẵn trên máy chủ.', 'info');
    };

    // ---- Nhiều AI + tự chuyển khi hết lượt (Gemini, OpenRouter, DeepSeek, Groq, Anthropic, ChatGPT...) ----
    const escHtml = t => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const AI_MODELS = {
      gemini: ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemini-2.5-pro'],
      openrouter: [
        'openrouter/free',
        'google/gemini-2.0-flash-exp:free',
        'meta-llama/llama-3.3-70b-instruct:free',
        'qwen/qwen-2.5-72b-instruct:free',
        'mistralai/mistral-7b-instruct:free',
        'deepseek/deepseek-chat',
        'anthropic/claude-3.5-sonnet',
        'openai/gpt-4o-mini'
      ],
      deepseek: ['deepseek-chat', 'deepseek-reasoner'],
      groq: ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'gemma2-9b-it'],
      cerebras: ['llama3.1-8b', 'llama-3.3-70b', 'gpt-oss-120b', 'qwen-3-32b'],
      openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o', 'o3-mini'],
      anthropic: ['claude-3-5-haiku-20241022', 'claude-3-5-sonnet-20241022', 'claude-sonnet-4-5'],
      mistral: ['mistral-small-latest', 'mistral-medium-latest', 'mistral-large-latest', 'open-mistral-7b'],
      nvidia: ['meta/llama-3.3-70b-instruct', 'mistralai/mistral-large-2-instruct', 'nvidia/nemotron-4-340b-instruct'],
      xai: ['grok-3-mini-fast', 'grok-3-fast', 'grok-2-latest'],
      together: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'mistralai/Mixtral-8x7B-Instruct-v0.1', 'deepseek-ai/DeepSeek-V3'],
      nas_freellmapi: ['auto', 'gpt-4o-mini', 'gemini-2.5-flash-lite', 'deepseek-chat', 'llama-3.3-70b-versatile']
    };
    const CORS_BLOCKED_DIRECT = new Set(['deepseek', 'nvidia', 'xai', 'together', 'openai', 'anthropic']);
    const isLocalOrLanUrl = u => {
      try {
        const h = new URL(String(u || '')).hostname.toLowerCase();
        return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local') ||
          /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
      } catch {
        return false;
      }
    };
    const isMixedContentBlocked = baseUrl => (
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      /^http:\/\//i.test(String(baseUrl || '').trim())
    );
    const lanBlockedError = baseUrl => {
      const isLocalhost = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(baseUrl || '');
      if (isLocalhost) {
        return new Error('App điện thoại không gọi được ' + baseUrl + ' (localhost là chính điện thoại, không phải NAS). Hãy đổi Base URL sang link HTTPS (Cloudflare Tunnel hoặc Synology Reverse Proxy trỏ về NAS).');
      }
      if (isMixedContentBlocked(baseUrl)) {
        return new Error('App mở qua HTTPS bị trình duyệt điện thoại (iOS/Android) chặn gọi HTTP (' + baseUrl + ') do Mixed Content. Hãy đổi sang link https://.../v1 (qua Cloudflare Tunnel hoặc Synology Reverse Proxy).');
      }
      return new Error('Không kết nối được tới ' + baseUrl + ' — kiểm tra server đang bật, cùng mạng WiFi/LAN và đã bật CORS.');
    };
    const errText = e => {
      if (e instanceof TypeError) return 'Không kết nối được (bị chặn CORS hoặc mất mạng)';
      if (e && e.name === 'AbortError') return 'Hết thời gian chờ (quá chậm)';
      return String(e && e.message ? e.message : e).slice(0, 360);
    };
    const errMsg = x => x && typeof x === 'object' ? (x.message || JSON.stringify(x)) : (x || '');

    const AI_OTHERS = [
      { id: 'nas_freellmapi', name: 'NAS Synology (FreeLLMAPI)', base: 'http://192.168.22.32:3001/v1', model: 'auto', custom: true, localLan: true },
      { id: 'openai', name: 'ChatGPT (OpenAI)', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      { id: 'anthropic', name: 'Claude (Anthropic)', model: 'claude-3-5-haiku-20241022' },
      { id: 'deepseek', name: 'DeepSeek', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
      { id: 'groq', name: 'Groq (free)', base: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' },
      { id: 'cerebras', name: 'Cerebras (free)', base: 'https://api.cerebras.ai/v1', model: 'llama3.1-8b' },
      { id: 'openrouter', name: 'OpenRouter (free)', base: 'https://openrouter.ai/api/v1', model: 'openrouter/free' },
      { id: 'mistral', name: 'Mistral (free)', base: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
      { id: 'nvidia', name: 'NVIDIA NIM (free)', base: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.3-70b-instruct' },
      { id: 'xai', name: 'Grok (xAI)', base: 'https://api.x.ai/v1', model: 'grok-3-mini-fast' },
      { id: 'together', name: 'Together AI', base: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
      { id: 'custom', name: 'Khác 1 (OpenAI-compatible)', base: '', model: 'gpt-4o-mini', custom: true },
      { id: 'custom2', name: 'Khác 2 (OpenAI-compatible)', base: '', model: 'gpt-4o-mini', custom: true },
      { id: 'custom3', name: 'Khác 3 (OpenAI-compatible)', base: '', model: 'gpt-4o-mini', custom: true }
    ];

    function aiCfg(id) {
      const a = appData.ai = appData.ai || {};
      a.others = a.others || {};
      if (!a.others[id]) {
        a.others[id] = {};
        if (a.thirdPartyKeys && a.thirdPartyKeys[id]) {
          a.others[id].key = a.thirdPartyKeys[id];
        }
      }
      return a.others[id];
    }

    function updateProviderModelOptions(id, ids) {
      const sel = document.querySelector(`[data-ai-sel="${id}"]`);
      const inp = document.querySelector(`[data-ai="${id}.model"]`);
      const meta = AI_OTHERS.find(x => x.id === id);
      const cur = (aiCfg(id).model || (meta && meta.model) || '').trim();
      const pool = Array.from(new Set([...(ids || []), ...(AI_MODELS[id] || []), (meta && meta.model) || ''].filter(Boolean)));
      if (!sel) return;
      const hasCur = cur && pool.includes(cur);
      sel.innerHTML = pool.map(m => `<option value="${escHtml(m)}">${escHtml(m)}</option>`).join('') +
        '<option value="__custom__">Nhập tên model khác...</option>';
      sel.value = hasCur ? cur : (cur ? '__custom__' : (pool[0] || '__custom__'));
      if (inp) {
        inp.value = cur || (pool[0] || '');
        inp.classList.toggle('hidden', sel.value !== '__custom__');
      }
    }

    window.onOtherAiModelSelect = function (id, val) {
      const inp = document.querySelector(`[data-ai="${id}.model"]`);
      if (val === '__custom__') {
        if (inp) {
          inp.classList.remove('hidden');
          inp.focus();
        }
        return;
      }
      if (inp) {
        inp.value = val;
        inp.classList.add('hidden');
      }
      saveOtherAi();
    };

    window.loadOtherAiModels = async function (id) {
      const out = $('ai-test-' + id);
      if (out) {
        out.textContent = 'Đang tải danh sách model...';
        out.className = 'text-[11px] font-semibold text-slate-500';
      }
      try {
        const ids = await listModels(id);
        if (ids.length) {
          AI_MODELS[id] = ids;
          updateProviderModelOptions(id, ids);
          if (out) {
            out.textContent = `✓ Đã nạp ${ids.length} model vào danh sách chọn`;
            out.className = 'text-[11px] font-semibold text-emerald-600 dark:text-emerald-400';
          }
          showToast(`Đã tải ${ids.length} model cho ${id.toUpperCase()}`);
        }
      } catch (e) {
        if (out) {
          out.textContent = '✗ ' + errText(e);
          out.className = 'text-[11px] font-semibold text-rose-600 dark:text-rose-400';
        }
      }
    };

    function renderOtherAi() {
      const box = $('ai-others');
      if (!box) return;
      const cls = 'w-full min-h-[44px] px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs';
      box.innerHTML = AI_OTHERS.map(p => {
        const c = aiCfg(p.id);
        const baseVal = c.base || p.base || '';
        const modelVal = (c.model || p.model || '').trim();
        const pool = Array.from(new Set([...(AI_MODELS[p.id] || []), p.model || ''].filter(Boolean)));
        const hasModelInPool = modelVal && pool.includes(modelVal);
        const selVal = hasModelInPool ? modelVal : (modelVal ? '__custom__' : (pool[0] || '__custom__'));
        return `<div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center p-3 rounded-xl bg-slate-100/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/60">
          <span class="sm:col-span-3 font-semibold text-slate-800 dark:text-slate-100 text-xs">${escHtml(p.name)}</span>
          <input type="password" data-ai="${p.id}.key" value="${escHtml(c.key || '')}" placeholder="${p.localLan ? 'API key (freellmapi-...)' : 'API key'}" class="sm:col-span-4 ${cls}" />
          ${p.custom ? `<input data-ai="${p.id}.base" value="${escHtml(baseVal)}" placeholder="${p.localLan ? 'https://nas-tunnel.../v1' : 'Base URL (vd https://api.groq.com/openai/v1)'}" class="sm:col-span-3 ${cls}" />` : ''}
          <div class="${p.custom ? 'sm:col-span-2' : 'sm:col-span-5'} space-y-1.5">
            <select data-ai-sel="${p.id}" onchange="onOtherAiModelSelect('${p.id}', this.value)" class="${cls} font-semibold">
              ${pool.map(m => `<option value="${escHtml(m)}" ${selVal === m ? 'selected' : ''}>${escHtml(m)}</option>`).join('')}
              <option value="__custom__" ${selVal === '__custom__' ? 'selected' : ''}>Nhập tên model khác...</option>
            </select>
            <input data-ai="${p.id}.model" value="${escHtml(modelVal || pool[0] || '')}" placeholder="Tên model tùy chỉnh" class="${cls} ${selVal === '__custom__' ? '' : 'hidden'}" />
          </div>
          <div class="sm:col-span-12 flex flex-wrap items-center gap-2 pt-1">
            <button type="button" onclick="testProvider('${p.id}')" class="min-h-[40px] px-3.5 py-1.5 rounded-xl font-semibold bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white transition text-xs">Test</button>
            <button type="button" onclick="loadOtherAiModels('${p.id}')" class="min-h-[40px] px-3 py-1.5 rounded-xl font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition text-xs">Tải DS model</button>
            <span id="ai-test-${p.id}" class="text-[11px] text-slate-400">Chưa test</span>
            ${p.localLan ? `<span class="text-[10px] text-amber-600 dark:text-amber-400 leading-snug">Lưu ý điện thoại (HTTPS): trình duyệt di động chặn link <code>http://</code> nội bộ (Mixed Content). Hãy dùng link <code>https://.../v1</code> qua Cloudflare Tunnel hoặc Synology Reverse Proxy.</span>` : ''}
          </div>
        </div>`;
      }).join('');

      box.querySelectorAll('input').forEach(i => {
        i.onchange = () => {
          saveOtherAi();
          if (/\.key$/.test(i.dataset.ai || '') && i.value.trim()) {
            const provId = (i.dataset.ai || '').split('.')[0];
            if (provId) testProvider(provId);
          }
        };
      });

      const primarySelect = $('ai-primary');
      if (primarySelect) {
        primarySelect.innerHTML = '<option value="gemini">Gemini</option>' + AI_OTHERS.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
        primarySelect.value = (appData.ai && appData.ai.primary) || 'gemini';
      }
    }

    window.saveOtherAi = function () {
      document.querySelectorAll('#ai-others input[data-ai]').forEach(i => {
        const parts = (i.dataset.ai || '').split('.');
        if (parts.length === 2) {
          const [id, f] = parts;
          if (f === 'model') {
            const sel = document.querySelector(`[data-ai-sel="${id}"]`);
            if (sel && sel.value && sel.value !== '__custom__') {
              aiCfg(id).model = sel.value;
              i.value = sel.value;
              return;
            }
          }
          aiCfg(id)[f] = i.value.trim();
        }
      });
      if ($('ai-primary')) {
        appData.ai.primary = $('ai-primary').value;
      }
      appData.ai.thirdPartyKeys = appData.ai.thirdPartyKeys || {};
      AI_OTHERS.forEach(p => {
        const c = aiCfg(p.id);
        if (c.key) {
          appData.ai.thirdPartyKeys[p.id] = c.key;
        } else {
          delete appData.ai.thirdPartyKeys[p.id];
        }
      });
      advFailedHash = null;
      saveData(true);
    };
    window.saveAiThirdPartyKeys = window.saveOtherAi;

    window.saveAiPrimary = function () {
      if ($('ai-primary')) appData.ai.primary = $('ai-primary').value;
      saveData(true);
      showToast('Đã lưu thứ tự ưu tiên AI!');
    };

    function aiChain() {
      const ids = ['gemini', ...AI_OTHERS.map(x => x.id)];
      const p = (appData.ai && appData.ai.primary) || 'gemini';
      const ordered = (p === 'gemini' || p === 'auto')
        ? ['gemini', ...ids.filter(x => x !== 'gemini')]
        : [p, ...ids.filter(x => x !== p)];
      return ordered.filter(id => {
        if (id === 'gemini') {
          return Boolean(appData.ai && appData.ai.key && appData.ai.key.trim()) || serverApiStatus !== false;
        }
        const c = aiCfg(id);
        const meta = AI_OTHERS.find(x => x.id === id) || {};
        const key = c.key || (appData.ai.thirdPartyKeys && appData.ai.thirdPartyKeys[id]);
        const base = c.base || meta.base;
        return Boolean(key && (!meta.custom || base));
      });
    }

    async function callProvider(id, system, msgs, retries, modelOverride, opts = {}) {
      const expectJson = Boolean(opts && opts.expectJson);
      const useSearch = Boolean(opts && opts.useSearch);
      const timeoutMs = (opts && opts.timeoutMs) || 22000;

      if (id === 'gemini') {
        const gemKey = (appData.ai && appData.ai.key || '').trim();
        if (gemKey) {
          let m = modelOverride || (appData.ai && appData.ai.model) || 'gemini-2.5-flash-lite';
          if (LEGACY_INVALID_GEMINI_MODELS.has(m)) m = 'gemini-2.5-flash-lite';
          const gemPayload = {
            contents: msgs.map(item => ({ role: item.role === 'user' ? 'user' : 'model', parts: [{ text: item.text }] })),
            systemInstruction: system ? { parts: [{ text: system }] } : undefined
          };
          if (useSearch && !expectJson) {
            gemPayload.tools = [{ google_search: {} }];
          }
          if (expectJson) {
            gemPayload.generationConfig = { responseMimeType: 'application/json' };
          }
          const r = await callGeminiWithRetry(gemPayload, retries, m, timeoutMs);
          const c = r && r.candidates && r.candidates[0];
          const g = c && c.groundingMetadata;
          const ch = (g && (g.groundingChunks || g.groundingAttributions)) || [];
          const reply = c && c.content && (c.content.parts || []).map(p => p.text).filter(Boolean).join('\n');
          if (!reply) throw new Error('Gemini trả về phản hồi rỗng');
          return {
            name: `Gemini (${m})`,
            text: reply,
            sources: ch.map(x => ({ uri: x.web && x.web.uri, title: x.web && x.web.title })).filter(s => s.uri && s.title)
          };
        }
        const r = await callServerAi({
          contents: msgs.map(item => ({ role: item.role === 'user' ? 'user' : 'model', parts: [{ text: item.text }] })),
          systemInstruction: system,
          preferredProvider: 'gemini',
          strictProvider: true,
          modelOverride: modelOverride || (appData.ai && appData.ai.model) || 'gemini-flash-lite-latest',
          useSearch: useSearch && !expectJson,
          responseMimeType: expectJson ? 'application/json' : undefined,
          timeoutMs
        }, retries);
        return { name: r.engine || 'Gemini (Server)', text: r.text, sources: r.sources || [] };
      }

      const meta = AI_OTHERS.find(x => x.id === id);
      const c = aiCfg(id);
      const model = modelOverride || c.model || (meta && meta.model);
      if (!model) throw new Error('chưa có tên model (bấm Test hoặc Tải DS model cho ' + (meta ? meta.name : id) + ')');
      const chat = msgs.map(m => ({ role: m.role, content: m.text }));
      const hasBackend = await detectServerApi();

      if (id === 'anthropic') {
        const key = c.key || (appData.ai.thirdPartyKeys && appData.ai.thirdPartyKeys.anthropic);
        if (!key) throw new Error('chưa nhập API key cho Claude');
        if (hasBackend) {
          const sRes = await callServerAi({
            contents: chat.map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
            systemInstruction: system,
            preferredProvider: 'anthropic',
            strictProvider: true,
            modelOverride: model,
            customKey: key,
            timeoutMs
          }, 0);
          if (sRes && sRes.text) return { name: sRes.engine || meta.name, text: sRes.text, sources: [] };
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const r = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-api-key': key,
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({ model, max_tokens: 2048, system, messages: chat }),
            signal: controller.signal
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + ((j.error && j.error.message) || ''));
          const text = (j.content || []).map(x => x.text || '').join('');
          if (!text) throw new Error('Phản hồi rỗng');
          return { name: meta.name + ` (${model})`, text, sources: [] };
        } finally {
          clearTimeout(timer);
        }
      }

      const key = c.key || (appData.ai.thirdPartyKeys && appData.ai.thirdPartyKeys[id]);
      if (!key) throw new Error('chưa nhập API key cho ' + (meta ? meta.name : id));
      const baseUrl = (c.base || (meta && meta.base) || '').replace(/\/$/, '');
      if (!baseUrl) throw new Error('chưa có Base URL cho ' + (meta ? meta.name : id));

      const isLan = isLocalOrLanUrl(baseUrl);
      const appOnLan = typeof window !== 'undefined' && isLocalOrLanUrl(window.location.origin);

      // On HTTPS mobile/web, http:// endpoints are blocked by Mixed Content in browser
      if (isMixedContentBlocked(baseUrl)) {
        throw lanBlockedError(baseUrl);
      }

      // Skip doomed direct CORS roundtrip when backend proxy exists and provider blocks browser CORS
      if (hasBackend && !isLan && CORS_BLOCKED_DIRECT.has(id)) {
        const sRes = await callServerAi({
          contents: chat.map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
          systemInstruction: system,
          preferredProvider: id,
          strictProvider: true,
          modelOverride: model,
          customBase: baseUrl,
          customKey: key,
          timeoutMs
        }, 0);
        if (sRes && sRes.text) return { name: sRes.engine || (meta ? meta.name : id), text: sRes.text, sources: [] };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const directHeaders = {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + key
        };
        if (id === 'openrouter' || baseUrl.includes('openrouter.ai')) {
          directHeaders['HTTP-Referer'] = 'https://devic.wealth';
          directHeaders['X-Title'] = 'DEVIC Wealth AI';
        }
        const reqBody = {
          model,
          messages: [{ role: 'system', content: system }, ...chat]
        };
        if (expectJson) {
          reqBody.response_format = { type: 'json_object' };
        }
        let r = await fetch(baseUrl + '/chat/completions', {
          method: 'POST',
          headers: directHeaders,
          body: JSON.stringify(reqBody),
          signal: controller.signal
        });
        if (!r.ok && expectJson && r.status === 400) {
          delete reqBody.response_format;
          r = await fetch(baseUrl + '/chat/completions', {
            method: 'POST',
            headers: directHeaders,
            body: JSON.stringify(reqBody),
            signal: controller.signal
          });
        }
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + ((j.error && j.error.message) || ''));
        const text = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        if (!text) throw new Error('Phản hồi rỗng');
        return { name: (meta ? meta.name : id) + ` (${model})`, text, sources: [] };
      } catch (directErr) {
        if (isLan && !appOnLan) {
          if (directErr instanceof TypeError) {
            throw lanBlockedError(baseUrl);
          }
          throw directErr;
        }
        if (hasBackend) {
          try {
            const sRes = await callServerAi({
              contents: chat.map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.content }] })),
              systemInstruction: system,
              preferredProvider: id,
              strictProvider: true,
              modelOverride: model,
              customBase: baseUrl,
              customKey: key,
              timeoutMs
            }, 0);
            if (sRes && sRes.text) return { name: sRes.engine || (meta ? meta.name : id), text: sRes.text, sources: [] };
          } catch (sErr) {
            if (sErr && sErr.message && !/failed to fetch/i.test(sErr.message)) {
              throw sErr;
            }
          }
        }
        if (directErr instanceof TypeError && !hasBackend) {
          throw new Error((meta ? meta.name : id) + ' bị trình duyệt chặn CORS hoặc không có kết nối proxy. Hãy dùng Gemini, Groq, Cerebras, OpenRouter hoặc Mistral.');
        }
        throw directErr;
      } finally {
        clearTimeout(timer);
      }
    }

    async function sendMessageToGeminiAdvisor(userText) {
      if (isAiChatLoading) return;
      aiChatHistory.push({ role: 'user', text: userText });
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        aiChatHistory.push({
          role: 'assistant',
          isError: true,
          text: 'Ứng dụng đang ở chế độ Offline nên chưa thể gọi AI trực tuyến. Hãy kiểm tra WiFi/4G rồi gửi lại; mọi dữ liệu bạn nhập vẫn được lưu an toàn trong IndexedDB.'
        });
        renderAiChatMessages();
        return;
      }
      isAiChatLoading = true;
      renderAiChatMessages();

      const today = new Date().toLocaleDateString('vi-VN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
      const system = `Bạn là Cố Vấn Tài Chính Cá Nhân & Quản Lý Danh Mục DEVIC Wealth tại Việt Nam. Hôm nay: ${today}.\n\nDữ liệu thực tế của khách:\n${buildPortfolioContextSummary()}\n\nNguyên tắc: trả lời súc tích, đúng trọng tâm; tính cụ thể số tiền VNĐ cho từng lớp tài sản/mã; đối chiếu Tháp tài sản 4 tầng; ưu tiên mã cổ tức A+/A Core nếu có. Không hứa hẹn lợi nhuận.`;
      const msgs = aiChatHistory.slice(-8).filter(m => !m.isError);
      while (msgs.length && msgs[0].role !== 'user') msgs.shift();

      const useSearch = Boolean(appData.ai && appData.ai.useSearch);
      const chain = aiChain();
      const fails = [];
      try {
        if (!chain.length) {
          throw new Error('Chưa có API key nào — hãy nhập Gemini hoặc AI dự phòng ở phần Cài đặt phía trên ô chat.');
        }
        for (const id of chain) {
          try {
            const t0 = Date.now();
            const r = await callProvider(id, system, msgs, chain.length > 1 ? 0 : 1, undefined, { useSearch, timeoutMs: 22000 });
            if (!r.text) throw new Error('phản hồi rỗng');
            const ms = Date.now() - t0;
            const speedBadge = ms < 1500 ? `⚡ ${(ms / 1000).toFixed(1)}s` : `${(ms / 1000).toFixed(1)}s`;
            const replyText = r.name && (!/^Gemini/i.test(r.name) || fails.length > 0)
              ? `${r.text}\n\n🔁 Trả lời bởi ${r.name} (${speedBadge})${fails.length ? ` • Fallback từ: ${fails.join('; ')}` : ''}`
              : `${r.text}\n\n_${r.name || 'AI'} • ${speedBadge}_`;
            aiChatHistory.push({ role: 'assistant', text: replyText, sources: r.sources || [] });
            return;
          } catch (e) {
            const provMeta = AI_OTHERS.find(x => x.id === id);
            const name = provMeta ? provMeta.name : (id === 'gemini' ? 'Gemini' : id);
            const errMsg = e instanceof Error ? e.message : String(e);
            fails.push(name + ': ' + errMsg.slice(0, 100));
          }
        }
        throw new Error('Tất cả AI đều lỗi → ' + fails.join(' | '));
      } catch (err) {
        aiChatHistory.push({
          role: 'assistant',
          isError: true,
          text: 'Không gọi được AI: ' + (err instanceof Error ? err.message : String(err))
        });
      } finally {
        isAiChatLoading = false;
        renderAiChatMessages();
      }
    }

    async function listModels(id) {
      const c = aiCfg(id), meta = AI_OTHERS.find(x => x.id === id);
      if (!c.key) throw new Error('Chưa có key');

      const base = (c.base || (meta && meta.base) || '').replace(/\/$/, '');
      const isLan = isLocalOrLanUrl(base);
      const appOnLan = typeof window !== 'undefined' && isLocalOrLanUrl(window.location.origin);

      // 1. Try server proxy first for public cloud endpoints (skip for private LAN when hosted on cloud)
      if (!isLan || appOnLan) {
        try {
          const sResp = await fetch('/api/ai/models', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              providerId: id,
              apiKey: c.key,
              baseUrl: base
            })
          });
          if (sResp.ok) {
            const data = await sResp.json().catch(() => ({}));
            if (Array.isArray(data.models) && data.models.length) {
              return data.models;
            }
          }
        } catch {}
      }

      // 2. Direct browser fetch (for local NAS LAN or static export without backend)
      try {
        if (id === 'anthropic') {
          const r = await fetch('https://api.anthropic.com/v1/models?limit=100', {
            headers: {
              'x-api-key': c.key,
              'anthropic-version': '2023-06-01',
              'anthropic-dangerous-direct-browser-access': 'true'
            }
          });
          const j = await r.json().catch(() => ({}));
          if (r.ok) {
            const list = (j.data || []).map(m => m.id).filter(Boolean);
            if (list.length) return list;
          }
        } else if (base) {
          const r = await fetch(base + '/models', {
            headers: { Authorization: 'Bearer ' + c.key }
          });
          const j = await r.json().catch(() => ({}));
          if (r.ok) {
            const list = (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
            if (list.length) return list;
          }
        }
      } catch (fetchErr) {
        if (isLan && !appOnLan && fetchErr instanceof TypeError) {
          throw lanBlockedError(base);
        }
      }

      // 3. Fallback to predefined models for this provider
      if (AI_MODELS[id] && AI_MODELS[id].length) {
        return AI_MODELS[id];
      }
      return [(c.model || (meta && meta.model) || '')].filter(Boolean);
    }

    async function geminiModelIds() {
      const key = (appData.ai && appData.ai.key) || '';
      try {
        const sResp = await fetch('/api/ai/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ providerId: 'gemini', apiKey: key })
        });
        if (sResp.ok) {
          const data = await sResp.json().catch(() => ({}));
          if (Array.isArray(data.models) && data.models.length) return data.models;
        }
      } catch {}

      if (key) {
        try {
          const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=' + encodeURIComponent(key));
          const j = await r.json().catch(() => ({}));
          if (r.ok && Array.isArray(j.models)) {
            return j.models
              .filter(m => /gemini/.test(m.name || '') && (m.supportedGenerationMethods || []).includes('generateContent'))
              .map(m => (m.name || '').replace('models/', ''))
              .sort()
              .reverse();
          }
        } catch {}
      }
      return AI_MODELS.gemini || ['gemini-2.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-2.5-flash'];
    }

    function pickCandidates(id, ids) {
      const bad = /embed|whisper|tts|guard|moderation|image|rerank|audio|dall|transcribe|safety|reward|ocr|vision-preview/i;
      let l = (ids || []).filter(m => !bad.test(m));
      if (id === 'openrouter') {
        const free = l.filter(m => /:free$/.test(m));
        if (free.length) l = free;
      }
      const pref = m => /flash-lite|8b-instant|llama3\.1-8b|llama-3|gpt-oss|qwen|mistral|gemma|deepseek|claude|grok|nemotron/i.test(m) ? 1 : 0;
      return l.sort((a, b) => pref(b) - pref(a)).slice(0, 5);
    }

    window.testProvider = async function (id) {
      const out = $('ai-test-' + id);
      const set = (t, ok) => {
        if (!out) return;
        out.textContent = t;
        out.className = 'text-[11px] font-semibold ' + (ok === true ? 'text-emerald-600 dark:text-emerald-400' : ok === false ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500');
      };
      const meta = AI_OTHERS.find(x => x.id === id);
      id === 'gemini' ? saveAiSettings() : saveOtherAi();
      const c = id === 'gemini' ? appData.ai : aiCfg(id);
      if (!c.key) return set('Chưa nhập API key', false);
      const effBase = c.base || (meta && meta.base) || '';
      if (meta && meta.custom && !effBase) return set('Chưa nhập Base URL', false);
      if (effBase && isMixedContentBlocked(effBase)) {
        return set('✗ ' + lanBlockedError(effBase).message, false);
      }
      set('Đang test...');

      let ids = [];
      let listErr = null;
      try {
        ids = id === 'gemini' ? await geminiModelIds() : await listModels(id);
      } catch (e) {
        listErr = e;
        ids = AI_MODELS[id] || [];
      }
      if (!ids.length && AI_MODELS[id]) {
        ids = AI_MODELS[id];
      }
      if (ids.length) {
        AI_MODELS[id] = ids;
        if (id === 'gemini') syncGeminiModelUi(ids);
        else updateProviderModelOptions(id, ids);
      }

      if (listErr && meta && meta.localLan && /Mixed Content|nội bộ|NAS Synology/i.test(listErr.message || '')) {
        return set('✗ ' + listErr.message, false);
      }

      const model = id === 'gemini'
        ? (appData.ai.model || 'gemini-2.5-flash-lite')
        : (c.model || (meta && meta.model) || (ids[0] || ''));

      const cands = id === 'gemini'
        ? ids.filter(m => /flash/.test(m) && !/image|tts|live|embed|audio|thinking/.test(m)).slice(0, 4)
        : pickCandidates(id, ids);

      const tries = [...new Set([model, ...cands, ...ids.slice(0, 4), (meta && meta.model), ...(AI_MODELS[id] || [])].filter(Boolean))].slice(0, 5);

      if (!tries.length) {
        return set('Chưa có tên model — hãy nhập model thủ công', false);
      }

      let last = '';
      for (const m of tries) {
        try {
          const t0 = Date.now();
          const r = await callProvider(id, 'Trả lời cực ngắn.', [{ role: 'user', text: 'Trả lời đúng 1 từ: OK' }], 0, m, { timeoutMs: 10000, useSearch: false });
          if (!r.text) throw new Error('phản hồi rỗng');
          if (m !== model) {
            if (id === 'gemini') {
              appData.ai.model = m;
              syncGeminiModelUi();
            } else {
              aiCfg(id).model = m;
              updateProviderModelOptions(id, AI_MODELS[id]);
            }
            saveData(true);
          }
          return set(`✓ Dùng được • ${m} • ${Date.now() - t0}ms`, true);
        } catch (e) {
          last = m + ': ' + errText(e);
          if (/HTTP (401|403)|Mixed Content|nội bộ|NAS Synology/i.test(e.message || '')) break;
        }
      }
      if (id === 'gemini') appData.ai.model = model;
      set((/429/.test(last) ? '✗ Key đúng nhưng hết lượt/credit (429) — ' : '✗ ') + last, false);
    };

    window.selectBenchmarkAi = function (id, model, label, ms) {
      appData.ai.primary = id;
      if (id === 'gemini') {
        appData.ai.model = model;
        syncGeminiModelUi();
      } else {
        aiCfg(id).model = model;
        updateProviderModelOptions(id, AI_MODELS[id]);
      }
      if ($('ai-primary')) $('ai-primary').value = id;
      saveData(true);
      const statusEl = $('ai-fastest-status');
      if (statusEl) statusEl.textContent = `✓ Đang chọn: ${label} (${model}) • ${ms}ms`;
      document.querySelectorAll('#ai-speed-pills [data-speed-choice]').forEach(btn => {
        const active = btn.getAttribute('data-speed-choice') === `${id}::${model}`;
        btn.className = 'min-h-[36px] px-2.5 py-1.5 rounded-xl text-[11px] font-semibold transition border ' + (active
          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400');
      });
      showToast(`Đã chuyển sang ${label} (${model})`);
    };

    window.benchmarkAndPickFastestAi = async function () {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return showToast('Đang Offline — cần có mạng để đo tốc độ phản hồi AI.', 'error');
      }
      saveAiSettings();
      saveOtherAi();
      const btn = $('btn-ai-fastest');
      const statusEl = $('ai-fastest-status');
      const pillsEl = $('ai-speed-pills');
      if (btn) btn.disabled = true;
      if (statusEl) statusEl.textContent = '⏳ Đang đo tốc độ song song các AI đã nhập key...';
      if (pillsEl) { pillsEl.classList.add('hidden'); pillsEl.innerHTML = ''; }

      const probes = [];
      const gemKey = (appData.ai && appData.ai.key || '').trim();
      const hasBackend = await detectServerApi();
      if (gemKey || hasBackend) {
        const gemModels = Array.from(new Set([
          'gemini-flash-lite-latest',
          'gemini-2.5-flash-lite',
          (appData.ai && appData.ai.model) || 'gemini-flash-lite-latest'
        ].filter(m => m && !LEGACY_INVALID_GEMINI_MODELS.has(m)))).slice(0, 3);
        for (const m of gemModels) {
          probes.push({ id: 'gemini', label: 'Gemini', model: m });
        }
      }

      for (const meta of AI_OTHERS) {
        const c = aiCfg(meta.id);
        const key = (c.key || (appData.ai.thirdPartyKeys && appData.ai.thirdPartyKeys[meta.id]) || '').trim();
        const base = (c.base || meta.base || '').trim();
        if (!key || (meta.custom && !base)) continue;
        if (base && isMixedContentBlocked(base)) continue;
        const fastDefault = (AI_MODELS[meta.id] && AI_MODELS[meta.id][0]) || meta.model;
        const chosen = Array.from(new Set([c.model, fastDefault, meta.model].filter(Boolean))).slice(0, 2);
        for (const m of chosen) {
          probes.push({ id: meta.id, label: meta.name, model: m });
        }
      }

      if (!probes.length) {
        if (btn) btn.disabled = false;
        if (statusEl) statusEl.textContent = 'Chưa có AI nào được nhập key (hoặc chỉ có link http:// bị HTTPS chặn).';
        return showToast('Hãy nhập ít nhất 1 API key AI (Gemini, Groq, Cerebras, OpenRouter...) trước.', 'error');
      }

      try {
        const results = await Promise.all(probes.map(async (p) => {
          const t0 = Date.now();
          try {
            const r = await callProvider(
              p.id,
              'Trả lời đúng 1 từ: OK',
              [{ role: 'user', text: 'OK' }],
              0,
              p.model,
              { timeoutMs: 7500, useSearch: false }
            );
            if (!r || !r.text) throw new Error('empty');
            return { ...p, ok: true, ms: Date.now() - t0 };
          } catch (e) {
            return { ...p, ok: false, ms: Date.now() - t0, err: errText(e) };
          }
        }));

        const okList = results.filter(x => x.ok).sort((a, b) => a.ms - b.ms);
        if (!okList.length) {
          const sampleErr = results[0] ? results[0].err : 'Không kết nối được';
          if (statusEl) statusEl.textContent = '✗ Không AI nào phản hồi (' + sampleErr.slice(0, 70) + ')';
          return showToast('Không AI nào phản hồi: ' + sampleErr, 'error');
        }

        const best = okList[0];
        appData.ai.primary = best.id;
        if (best.id === 'gemini') {
          appData.ai.model = best.model;
          syncGeminiModelUi();
        } else {
          aiCfg(best.id).model = best.model;
          updateProviderModelOptions(best.id, AI_MODELS[best.id]);
        }
        if ($('ai-primary')) $('ai-primary').value = best.id;
        saveData(true);

        if (pillsEl) {
          const deduped = [];
          const seenId = new Set();
          for (const item of okList) {
            const key = `${item.id}::${item.model}`;
            if (!seenId.has(key)) {
              seenId.add(key);
              deduped.push(item);
            }
          }
          pillsEl.innerHTML = deduped.slice(0, 5).map((item, idx) => {
            const active = idx === 0;
            const cls = active
              ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400';
            return `<button type="button" data-speed-choice="${escHtml(item.id + '::' + item.model)}" onclick="selectBenchmarkAi('${escHtml(item.id)}','${escHtml(item.model)}','${escHtml(item.label)}',${item.ms})" class="min-h-[36px] px-2.5 py-1.5 rounded-xl text-[11px] font-semibold transition border ${cls}">
              ${idx === 0 ? '⚡ ' : ''}${escHtml(item.label.replace(/ \(free\)| \(OpenAI-compatible\)/g, ''))} · <span class="font-mono">${escHtml(item.model)}</span> (${item.ms}ms)
            </button>`;
          }).join('');
          pillsEl.classList.remove('hidden');
        }

        const summary = `⚡ Nhanh nhất: ${best.label} (${best.model}) • ${best.ms}ms`;
        if (statusEl) statusEl.textContent = summary;
        const top3 = okList.slice(0, 3).map((x, idx) => `${idx + 1}. ${x.label} (${x.model}): ${x.ms}ms`).join(' | ');
        showToast(`Đã chọn ${best.label} (${best.model}) — ${best.ms}ms! Top: ${top3}`, 'success');
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    window.testAllProviders = async function () {
      const ids = ['gemini', ...AI_OTHERS.map(x => x.id)];
      let tested = 0;
      for (const id of ids) {
        const c = id === 'gemini' ? appData.ai : aiCfg(id);
        if (c && c.key) {
          tested++;
          await window.testProvider(id);
        }
      }
      showToast(tested ? `Đã test xong ${tested} AI có key` : 'Chưa có AI nào được nhập key', tested ? 'success' : 'info');
    };
    window.testServerAiProviders = window.testAllProviders;

    function initExtras() {
      if ($('ai-key')) $('ai-key').value = appData.ai.key || '';
      if ($('ai-use-search')) $('ai-use-search').checked = Boolean(appData.ai && appData.ai.useSearch);
      syncGeminiModelUi();
      renderOtherAi();
      if ($('ai-primary')) $('ai-primary').value = (appData.ai && appData.ai.primary) || 'gemini';
      if ($('sync-url')) $('sync-url').value = appData.sync.url || '';
      if ($('sync-token')) $('sync-token').value = appData.sync.token || '';
      if ($('sync-auto')) $('sync-auto').checked = appData.sync.auto !== false;
      if ($('gas-code')) $('gas-code').textContent = GAS_CODE;
      if ($('stock-sheet-url') && appData.stockSheetUrl) $('stock-sheet-url').value = appData.stockSheetUrl;
      initStockSheetDropzone();
      updateAiSheetBackupStatus();
    }
    // Server-side Gemini AI handles key & model routing automatically.
    // ---- Hồ sơ & mục tiêu tài chính: AI luôn nhớ, đồng bộ lên Google Sheet cùng dữ liệu ----
    const PF = [['goals', 'Mục tiêu tài chính'], ['risk', 'Khẩu vị rủi ro & ràng buộc'], ['notes', 'Ghi chú khác']];
    window.saveProfile = function (manual) {
      appData.profile = appData.profile || {};
      PF.forEach(([k]) => { appData.profile[k] = $('pf-' + k).value.trim(); });
      saveData();
      if (manual) showToast('Đã lưu hồ sơ' + (appData.sync && appData.sync.url ? ' và đồng bộ lên Google Sheet' : ' (chưa kết nối Sheet nên mới lưu trên máy này)'));
    };
    function initProfile() {
      const p = appData.profile || {};
      PF.forEach(([k]) => { const e = $('pf-' + k); if (e) e.value = p[k] || ''; });
      const d = $('profile-box'); if (d) d.open = !PF.some(([k]) => p[k]);
    }
    const _initApp = initApp;
    initApp = function () { _initApp(); initProfile(); };
    const _ctx1 = buildPortfolioContextSummary;
    buildPortfolioContextSummary = function () {
      const p = appData.profile || {};
      const t = PF.filter(([k]) => p[k]).map(([k, n]) => `- ${n}: ${p[k]}`).join('\n');
      return (t ? 'HỒ SƠ & MỤC TIÊU CỦA KHÁCH (luôn bám sát khi tư vấn, nhắc lại khi liên quan):\n' + t + '\n\n' : '') + _ctx1();
    };
    // ---- Lưu câu trả lời hay của AI thành "luận điểm đầu tư" ----
    function insightBtn(msg) {
      const i = aiChatHistory.indexOf(msg);
      if (msg.isError || i < 1) return '';
      return msg.saved
        ? '<div class="mt-2 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">✓ Đã lưu vào luận điểm đầu tư</div>'
        : `<button type="button" onclick="saveInsight(${i})" class="mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/60 transition">+ Lưu vào luận điểm đầu tư</button>`;
    }
    window.saveInsight = function (i) {
      const msg = aiChatHistory[i]; if (!msg || msg.saved) return;
      const q = (aiChatHistory[i - 1] && aiChatHistory[i - 1].role === 'user') ? aiChatHistory[i - 1].text.slice(0, 160) : '';
      const text = msg.text.replace(/\n\n🔁 Trả lời bởi[\s\S]*$/, '').trim();
      appData.profile = appData.profile || {};
      const id = Date.now();
      (appData.profile.insights = appData.profile.insights || []).push({ id, date: new Date().toISOString().slice(0, 10), q, text });
      msg.saved = true; msg.insightId = id;
      saveData(); renderInsights(); renderAiChatMessages();
      showToast('Đã lưu luận điểm — AI sẽ dùng làm nền cho các lần tư vấn sau' + (appData.sync && appData.sync.url ? ' (và đồng bộ lên Sheet)' : ''));
    };
    window.editInsight = function (id, el) {
      const x = ((appData.profile || {}).insights || []).find(v => v.id === id);
      if (x) { x.text = el.value.trim(); saveData(); }
    };
    window.deleteInsight = async function (id) {
      if (!(await showPwaConfirmModal({ title: 'Xóa luận điểm', message: 'Xóa luận điểm đầu tư này?', danger: true, confirmText: 'Xóa' }))) return;
      appData.profile.insights = appData.profile.insights.filter(v => v.id !== id);
      aiChatHistory.forEach(m => { if (m.insightId === id) { m.saved = false; delete m.insightId; } });
      saveData(); renderInsights(); renderAiChatMessages();
    };
    function renderInsights() {
      const list = $('ins-list'); if (!list) return;
      const arr = (appData.profile && appData.profile.insights) || [];
      $('ins-count').textContent = arr.length;
      list.innerHTML = arr.slice().reverse().map(x => `<div class="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"><div class="flex items-start justify-between gap-2 mb-1"><span class="text-[10px] text-slate-400">${x.date}${x.q ? ' • Hỏi: ' + escHtml(x.q) : ''}</span><button type="button" onclick="deleteInsight(${x.id})" class="text-slate-400 hover:text-rose-600 shrink-0" title="Xóa">✕</button></div><textarea rows="4" onchange="editInsight(${x.id}, this)" class="w-full px-2 py-1.5 rounded-md bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-normal">${escHtml(x.text)}</textarea></div>`).join('') || '<p class="text-[11px] text-slate-400">Chưa có. Bấm "+ Lưu vào luận điểm đầu tư" dưới câu trả lời AI mà bạn thấy hợp lý.</p>';
    }
    const _initProfile = initProfile;
    initProfile = function () { _initProfile(); renderInsights(); };
    const _ctx2 = buildPortfolioContextSummary;
    buildPortfolioContextSummary = function () {
      const arr = ((appData.profile && appData.profile.insights) || []).slice(-15);
      const t = arr.map(x => `- [${x.date}]${x.q ? ' (Khi khách hỏi: ' + x.q + ')' : ''} ${x.text.slice(0, 700)}`).join('\n');
      return (t ? 'LUẬN ĐIỂM ĐẦU TƯ KHÁCH ĐÃ CHỐT TỪ CÁC LẦN TƯ VẤN TRƯỚC (giữ nhất quán; nếu số liệu mới mâu thuẫn thì nói rõ cần điều chỉnh):\n' + t + '\n\n' : '') + _ctx2();
    };
    // ---- Tab Cổ Tức: KPI tự tính từ dữ liệu cổ tức thực nhận ----
    function parseVNDate(s) { const m = /(\d+)\/(\d+)\/(\d+)/.exec(s || ''); return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null; }
    function renderDivKpis() {
      const D = appData.dividends || [], now = new Date(), from = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
      const cash = D.reduce((s, d) => s + (d.netCash || 0), 0), bonus = D.reduce((s, d) => s + (d.stockReceived || 0), 0);
      const ds = D.map(d => parseVNDate(d.date)).filter(Boolean).sort((a, b) => a - b);
      const l12 = D.filter(d => { const t = parseVNDate(d.date); return t && t >= from && t <= now; });
      const l12cash = l12.reduce((s, d) => s + (d.netCash || 0), 0);
      const fmt = d => String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
      const hasCash = new Set(D.filter(d => d.netCash > 0).map(d => d.monthNum));
      const gaps = [...Array(12).keys()].map(i => i + 1).filter(m => !hasCash.has(m));
      const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
      const range = ds.length ? `${ds[0].getFullYear()}–${ds[ds.length - 1].getFullYear()}` : '';
      set('kpi-total-dividends', formatVND(cash));
      set('kpi-div-sub', ds.length ? `Sau thuế 5% TNCN • ${D.length} đợt • ${fmt(ds[0])} → ${fmt(ds[ds.length - 1])}` : 'Chưa có đợt cổ tức nào — nhập ở form bên dưới');
      set('kpi-div-12m', formatVND(l12cash));
      set('kpi-div-12m-sub', `${l12.length} đợt trong 12 tháng gần nhất (≈ ${formatShortVND(l12cash / 12)}/tháng)`);
      set('kpi-div-bonus', bonus.toLocaleString('vi-VN') + ' cp');
      set('kpi-div-bonus-sub', 'Cổ phiếu thưởng nhận thêm — hạ giá vốn tự nhiên');
      set('kpi-div-gaps', gaps.length ? gaps.map(m => 'T' + m).join(', ') : 'Đã phủ đủ 12 tháng');
      set('kpi-div-gaps-sub', gaps.length ? 'Tháng chưa từng có cổ tức tiền mặt — mục tiêu lấp dòng tiền' : 'Mọi tháng đều có cổ tức tiền mặt');
      document.querySelectorAll('.div-count-text').forEach(e => { e.textContent = `${D.length} đợt cổ tức thực nhận${range ? ' (' + range + ')' : ''}`; });
      document.querySelectorAll('.div-count-n').forEach(e => { e.textContent = D.length; });
    }
    const _renderDiv = renderDividendsSection;
    renderDividendsSection = function () { _renderDiv(); renderDivKpis(); };
    window.renderDividendsSection = renderDividendsSection;
    // ---- Báo cáo chẩn đoán danh mục do AI lập, tự cập nhật khi dữ liệu đổi ----
    let advGenerating = false, advFailedHash = null;
    function advisorHash() {
      const d = appData.dividends || [], p = appData.profile || {};
      const str = JSON.stringify({ m: appData.monthlyAssets, p: appData.openPositions.map(x => [x.ticker, x.qty, x.divQty || 0, x.avgCost]), d: [d.length, d.reduce((s, x) => s + (x.netCash || 0) + (x.stockReceived || 0), 0)], r: appData.realizedStats, g: [p.goals, p.risk, p.notes, (p.insights || []).length] });
      let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
      return String(h);
    }
    function localReport() {
      const ms = appData.monthlyAssets, s = ms[ms.length - 1], pv = ms[ms.length - 2];
      const m = calculatePyramidMetrics(s), pm = pv && calculatePyramidMetrics(pv), d = pm ? m.total - pm.total : null;
      if (m.total <= 0) {
        return {
          score: 0,
          label: 'Chưa có dữ liệu',
          summary: `Tại kỳ ${s.label.replace(' (Hiện tại)', '')}, tài sản đang trống (0 ₫). Hãy nhập số dư tài sản hoặc nạp danh mục cổ phiếu từ Google Sheet để bắt đầu phân tích.`,
          strengths: ['Chưa có dữ liệu tài sản để đánh giá điểm mạnh.'],
          warnings: ['Chưa có dữ liệu tài sản để phát hiện cảnh báo.'],
          actions: ['Cập nhật số dư tài sản kỳ hiện tại ở tab **Tháp Tài Sản**, hoặc dán link Google Sheet / thả file ở tab **Cố Vấn AI & Báo Cáo**.']
        };
      }
      let score = 85; if (m.pct1 < 15) score -= 8; if (m.pct4 > 10) score -= 10; if (m.pct3 >= 25 && m.pct3 <= 50) score += 5;
      score = Math.min(98, Math.max(50, score));
      const strengths = [], warnings = [];
      if (d != null && d > 0) strengths.push(`**Tài sản ròng tăng:** +${formatShortVND(d)} so với kỳ trước.`);
      if (m.pct3 >= 25 && m.pct3 <= 50) strengths.push(`**Tầng 3 tăng trưởng cân đối:** ${m.pct3.toFixed(1)}% tổng tài sản.`);
      if (m.pct1 >= 15) strengths.push(`**Tầng 1 phòng thủ đủ dày:** ${m.pct1.toFixed(1)}%.`);
      if (d != null && d < 0) warnings.push(`**Tài sản ròng giảm:** -${formatShortVND(-d)} so với kỳ trước.`);
      if (m.pct1 < 15) warnings.push(`**Tầng 1 phòng thủ mỏng:** chỉ ${m.pct1.toFixed(1)}% (dưới 15%).`);
      if (m.pct4 > 10) warnings.push(`**Crypto vượt trần 10%:** đang ${m.pct4.toFixed(1)}%.`);
      return {
        score, label: score >= 85 ? 'Rất Vững Vàng' : score >= 75 ? 'Cân Đối Tốt' : 'Cần Tái Cơ Cấu',
        summary: `Tại kỳ ${s.label.replace(' (Hiện tại)', '')}, tổng tài sản ròng đạt ${formatVND(m.total)}${d == null ? '' : ` (${d >= 0 ? 'tăng' : 'giảm'} ${formatShortVND(Math.abs(d))} so với kỳ trước)`}. Cơ cấu: Tầng 1 ${m.pct1.toFixed(1)}%, Tầng 2 ${(m.pct2 || 0).toFixed(1)}%, Tầng 3 ${m.pct3.toFixed(1)}%, Crypto ${m.pct4.toFixed(1)}%.`,
        strengths: strengths.length ? strengths : ['Chưa đủ dữ liệu để rút ra điểm mạnh nổi bật.'],
        warnings: warnings.length ? warnings : ['Chưa phát hiện cảnh báo theo các ngưỡng cơ bản.'],
        actions: ['Bấm "Cập nhật báo cáo bằng AI" để AI lập khuyến nghị chi tiết theo dữ liệu mới nhất của bạn.']
      };
    }
    function advBar() {
      let b = $('advisor-report-bar');
      if (!b) { b = document.createElement('div'); b.id = 'advisor-report-bar'; b.className = 'mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400'; $('advisor-summary-text').insertAdjacentElement('afterend', b); }
      return b;
    }
    function setAdvBar(txt, btn = true) {
      advBar().innerHTML = `<span>${escHtml(txt)}</span>` + (btn ? '<button type="button" onclick="renderAdvisorReport(true)" class="min-h-[36px] px-3 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/60 transition">↻ Cập nhật báo cáo bằng AI</button>' : '');
    }
    function paintReport(r, note) {
      const li = (c, t) => `<li class="flex items-start gap-2"><span class="${c} font-bold">•</span><span>${formatChatMarkdown(t)}</span></li>`;
      $('advisor-health-score').innerHTML = `${r.score > 0 ? r.score : '—'}<span class="text-lg text-slate-300">/100</span>`;
      $('advisor-health-label').textContent = r.label || (r.score >= 85 ? 'Rất Vững Vàng' : r.score >= 75 ? 'Cân Đối Tốt' : 'Cần Tái Cơ Cấu');
      $('advisor-summary-text').textContent = r.summary;
      $('advisor-strengths-list').innerHTML = r.strengths.map(t => li('text-emerald-500', t)).join('');
      $('advisor-warnings-list').innerHTML = r.warnings.map(t => li('text-amber-500', t)).join('');
      $('advisor-actions-list').innerHTML = r.actions.map((t, i) => `<li class="flex items-start gap-2"><span class="text-blue-500 font-bold">${i + 1}.</span><span>${formatChatMarkdown(t)}</span></li>`).join('');
      setAdvBar(note || `Báo cáo do AI (${r.via}) lập lúc ${new Date(r.at).toLocaleString('vi-VN')} — dữ liệu chưa đổi nên giữ nguyên.`);
    }
    function parseReportJson(t) {
      const m = (t || '').match(/\{[\s\S]*\}/); if (!m) throw new Error('AI không trả về JSON');
      const j = JSON.parse(m[0]), arr = a => Array.isArray(a) ? a.map(String).filter(Boolean).slice(0, 6) : [];
      if (!j.summary || (!arr(j.strengths).length && !arr(j.warnings).length)) throw new Error('JSON thiếu nội dung');
      return { score: Math.min(100, Math.max(0, Math.round(+j.score) || 75)), label: String(j.label || ''), summary: String(j.summary), strengths: arr(j.strengths), warnings: arr(j.warnings), actions: arr(j.actions) };
    }
    async function generateAdvisorReport(isManual = false) {
      if (advGenerating) return;
      const keep0 = appData.monthlyAssets[appData.monthlyAssets.length - 1];
      if (!keep0 || (calculatePyramidMetrics(keep0).total <= 0 && !appData.openPositions.length)) {
        paintReport(localReport(), 'Hãy nhập tài sản hoặc danh mục cổ phiếu trước khi yêu cầu AI chẩn đoán.');
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const old = appData.advisorReport;
        old ? paintReport(old, 'Đang Offline — hiển thị báo cáo gần nhất đã lưu trên thiết bị.')
            : paintReport(localReport(), 'Đang Offline — hiển thị báo cáo tự tính từ dữ liệu cục bộ.');
        if (isManual) showToast('Đang Offline — cần kết nối mạng để AI tạo báo cáo mới.', 'info');
        return;
      }
      advGenerating = true;
      const hash = advisorHash();
      setAdvBar('⏳ AI đang phân tích dữ liệu mới nhất...', false);
      try {
        const keep = appData.selectedMonthId;
        appData.selectedMonthId = appData.monthlyAssets[appData.monthlyAssets.length - 1].id;
        let ctx; try { ctx = buildPortfolioContextSummary(); } finally { appData.selectedMonthId = keep; }
        const system = `Bạn là Cố Vấn Tài Chính DEVIC Wealth tại Việt Nam, lập báo cáo chẩn đoán danh mục. Hôm nay: ${new Date().toLocaleDateString('vi-VN')}.\n\n${ctx}\n\nChỉ trả về DUY NHẤT một JSON hợp lệ (không markdown, không giải thích) dạng {"score":số nguyên 40-98,"label":"nhãn ngắn","summary":"2-3 câu tóm tắt kỳ gần nhất, nêu thay đổi so với kỳ trước","strengths":["3-4 điểm mạnh"],"warnings":["2-4 cảnh báo"],"actions":["3-4 khuyến nghị hành động cụ thể, có số tiền/mã/tỷ trọng"]}. Mỗi mục tối đa 220 ký tự, bắt đầu bằng cụm tiêu đề in đậm dạng **Tiêu đề:**. Chỉ dựa trên dữ liệu ở trên, không bịa số liệu; bám hồ sơ, mục tiêu và luận điểm đã chốt của khách nếu có.`;
        const chain = aiChain();
        let r = null, lastErr = null;
        for (const id of chain) {
          try {
            r = await callProvider(id, system, [{ role: 'user', text: 'Lập báo cáo chẩn đoán theo dữ liệu mới nhất, chỉ trả JSON.' }], chain.length > 1 ? 0 : 1, undefined, { expectJson: true, useSearch: false, timeoutMs: 22000 });
            if (r && r.text) break;
          } catch (err) {
            lastErr = err;
          }
        }
        if (!r) throw (lastErr || new Error('Không có AI nào khả dụng để lập báo cáo'));
        appData.advisorReport = { ...parseReportJson(r.text), hash, at: Date.now(), via: r.name };
        advFailedHash = null; saveData(); paintReport(appData.advisorReport);
        if (isManual) showToast('Đã cập nhật báo cáo bằng ' + r.name + '!');
      } catch (e) {
        advFailedHash = hash;
        const old = appData.advisorReport, why = String(e.message).slice(0, 160);
        old ? paintReport(old, `⚠ Chưa cập nhật được báo cáo AI mới (${why}) — đang hiện báo cáo gần nhất, có thể đã cũ.`)
            : paintReport(localReport(), `⚠ Chưa gọi được AI (${why}) — đang hiện báo cáo tự tính từ số liệu.`);
        if (isManual) showToast('Chưa cập nhật được báo cáo AI: ' + why, 'error');
      } finally { advGenerating = false; }
    }
    function renderAdvisorReport(force) {
      const hash = advisorHash(), r = appData.advisorReport, vis = !$('tab-advisor').classList.contains('hidden');
      if (!force && r && r.hash === hash) return paintReport(r);
      if (!force && (!vis || advGenerating || advFailedHash === hash)) {
        return r ? paintReport(r, 'Dữ liệu đã thay đổi — báo cáo sẽ được AI cập nhật khi mở tab này (hoặc bấm nút bên cạnh).') : paintReport(localReport(), 'Báo cáo tự tính từ số liệu — mở tab này để AI lập báo cáo chi tiết.');
      }
      generateAdvisorReport(!!force);
    }
    window.renderAdvisorReport = renderAdvisorReport;
    updateAdvisorHealthScore = function () { renderAdvisorReport(false); };
    const _switchTab = window.switchTab;
    window.switchTab = function (id) { _switchTab(id); if (id === 'advisor') renderAdvisorReport(false); };
    // ---- Sửa / xóa nhật ký giao dịch (mua, bán, cắt lỗ) ----
    function isSeedTrade(t) { return DEFAULT_DATA.tradeLog.some(x => x.date === t.date && x.ticker === t.ticker && x.qty === t.qty && x.buyPrice === t.buyPrice && x.sellPrice === t.sellPrice); }
    function tradeInTotals(t) { return isSeedTrade(t) || t.inTotals; }
    function addRealized(pnl, inTotals, sign) {
      const r = appData.realizedStats; r.netProfit += sign * pnl;
      if (inTotals) { if (pnl > 0) r.totalWins += sign * pnl; else r.totalLosses += sign * pnl; }
    }
    function reverseTradeEffect(t) {
      const ex = appData.openPositions.find(p => p.ticker === t.ticker);
      if (t.status === 'OPEN') {
        if (!ex) return;
        const nq = ex.qty - t.qty;
        if (nq <= 0) { ex.qty = 0; if (!(ex.divQty > 0)) appData.openPositions = appData.openPositions.filter(p => p !== ex); }
        else { const c = Math.round((ex.qty * ex.avgCost - t.qty * t.buyPrice) / nq); if (c > 0) ex.avgCost = c; ex.qty = nq; }
      } else if (ex) ex.qty += t.qty;
      else appData.openPositions.unshift({ ticker: t.ticker, broker: t.broker, sector: 'Khác / Mới', qty: t.qty, divQty: 0, avgCost: t.buyPrice, marketPrice: t.sellPrice, refPrice: t.sellPrice, priceSource: 'Hoàn tác lệnh bán', reason: 'Khôi phục sau khi sửa/xóa lệnh bán' });
    }
    function applyTradeEffect(e, affect) {
      // e: {type,broker,ticker,date,price,qty,buy,note,inTotals} -> trả về dòng nhật ký mới
      const fr = e.broker === 'VPS' ? 0.002 : 0.0003, ex = appData.openPositions.find(p => p.ticker === e.ticker);
      if (e.type === 'BUY') {
        const eff = Math.round(e.price * (1 + fr));
        if (affect) {
          if (ex) { const nq = ex.qty + e.qty; ex.avgCost = Math.round((ex.qty * ex.avgCost + e.qty * eff) / nq); ex.qty = nq; ex.marketPrice = e.price; }
          else appData.openPositions.unshift({ ticker: e.ticker, broker: e.broker, sector: 'Khác / Mới', qty: e.qty, divQty: 0, avgCost: eff, marketPrice: e.price, refPrice: e.price, priceSource: 'Mới mua', reason: e.note });
        }
        return { date: e.date, broker: e.broker, ticker: e.ticker, qty: e.qty, buyPrice: eff, sellPrice: 0, netPnl: 0, status: 'OPEN', note: e.note };
      }
      const buyPrice = (affect && ex) ? ex.avgCost : (e.buy || e.price);
      const pnl = Math.round((e.price - buyPrice) * e.qty - e.price * e.qty * (fr + 0.001));
      if (affect && ex) { ex.qty = Math.max(0, ex.qty - e.qty); if (ex.qty === 0 && !(ex.divQty > 0)) appData.openPositions = appData.openPositions.filter(p => p !== ex); }
      addRealized(pnl, e.inTotals, 1);
      return { date: e.date, broker: e.broker, ticker: e.ticker, qty: e.qty, buyPrice, sellPrice: e.price, netPnl: pnl, status: pnl >= 0 ? 'WIN' : 'LOSS', note: e.note };
    }
    function tradeLabel(t) { return (t.status === 'OPEN' ? 'MUA ' : t.netPnl < 0 ? 'BÁN (cắt lỗ) ' : 'BÁN ') + t.qty + ' ' + t.ticker + ' ngày ' + t.date; }
    window.deleteTrade = async function (idx) {
      const t = appData.tradeLog[idx]; if (!t) return;
      const seed = isSeedTrade(t);
      const ok = await showPwaConfirmModal({
        title: 'Xóa lệnh giao dịch',
        message: `Xóa lệnh ${tradeLabel(t)}?\n\n` + (seed ? 'Đây là lệnh lịch sử: chỉ xóa dòng nhật ký và trừ khỏi thống kê lãi/lỗ, KHÔNG đổi danh mục đang giữ.' : 'Lệnh này do bạn nhập trong app: sẽ HOÀN TÁC cả khối lượng và giá vốn trong danh mục đang giữ.'),
        danger: true,
        confirmText: 'Xóa lệnh'
      });
      if (!ok) return;
      if (!seed) reverseTradeEffect(t);
      if (t.status !== 'OPEN') addRealized(t.netPnl, tradeInTotals(t), -1);
      appData.tradeLog.splice(idx, 1);
      saveData(); renderStocksSection(); showToast('Đã xóa lệnh ' + t.ticker);
    };
    window.closeTradeEdit = function () { const o = $('trade-edit-overlay'); if (o) o.remove(); };
    window.openTradeEdit = function (idx) {
      const t = appData.tradeLog[idx]; if (!t) return;
      const isBuy = t.status === 'OPEN', fr = t.broker === 'VPS' ? 0.002 : 0.0003, seed = isSeedTrade(t);
      const [d, m, y] = (t.date || '').split('/'), iso = y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : '';
      const price = isBuy ? Math.round(t.buyPrice / (1 + fr)) : t.sellPrice;
      const inp = 'w-full min-h-[44px] px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 mt-1';
      const o = document.createElement('div'); o.id = 'trade-edit-overlay';
      o.className = 'fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-4 bg-black/50 backdrop-blur-sm';
      o.innerHTML = `<div class="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl flex flex-col max-h-[90dvh] overflow-hidden text-xs">
        <div class="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 shrink-0">
          <h3 class="font-bold text-base text-slate-900 dark:text-white">Sửa lệnh giao dịch</h3>
          <button type="button" onclick="closeTradeEdit()" aria-label="Đóng" class="w-11 h-11 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold text-base">✕</button>
        </div>
        <div class="p-4 sm:p-5 overflow-y-auto flex-1 space-y-3">
          <div class="grid grid-cols-2 gap-3">
            <label class="font-semibold">Loại lệnh<select id="te-type" onchange="document.getElementById('te-buy-wrap').style.display=this.value==='SELL'?'':'none'" class="${inp}"><option value="BUY" ${isBuy ? 'selected' : ''}>MUA</option><option value="SELL" ${isBuy ? '' : 'selected'}>BÁN / CẮT LỖ</option></select></label>
            <label class="font-semibold">Sàn<select id="te-broker" class="${inp}"><option ${t.broker === 'VPS' ? 'selected' : ''}>VPS</option><option ${t.broker === 'TCBS' ? 'selected' : ''}>TCBS</option>${['VPS', 'TCBS'].includes(t.broker) ? '' : `<option selected>${escHtml(t.broker)}</option>`}</select></label>
            <label class="font-semibold">Mã CP<input id="te-ticker" autocapitalize="characters" autocorrect="off" spellcheck="false" value="${escHtml(t.ticker)}" class="${inp} uppercase font-bold" /></label>
            <label class="font-semibold">Ngày<input id="te-date" type="date" value="${iso}" class="${inp}" /></label>
            <label class="font-semibold">Giá khớp (đ)<input id="te-price" type="number" inputmode="numeric" min="1" value="${price}" class="${inp} num" /></label>
            <label class="font-semibold">Khối lượng<input id="te-qty" type="number" inputmode="numeric" min="1" value="${t.qty}" class="${inp} num" /></label>
            <label id="te-buy-wrap" class="font-semibold col-span-2" style="display:${isBuy ? 'none' : ''}">Giá vốn của lệnh bán (đ)<input id="te-buy" type="number" inputmode="numeric" min="0" value="${isBuy ? '' : t.buyPrice}" class="${inp} num" /></label>
            <label class="font-semibold col-span-2">Ghi chú &amp; bài học<input id="te-note" value="${escHtml(t.note)}" class="${inp}" /></label>
          </div>
          <label class="flex items-start gap-2.5 font-semibold min-h-[44px] cursor-pointer"><input id="te-affect" type="checkbox" ${seed ? '' : 'checked'} class="mt-0.5 w-5 h-5 accent-emerald-600 shrink-0" /><span>Cập nhật cả danh mục đang giữ (khối lượng, giá vốn) theo lệnh đã sửa<br><span class="font-normal text-slate-400">${seed ? 'Đây là lệnh lịch sử nên mặc định chỉ sửa nhật ký.' : 'Lệnh do bạn nhập trong app nên mặc định hoàn tác rồi áp dụng lại lên danh mục.'}</span></span></label>
        </div>
        <div class="px-4 sm:px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex justify-end gap-2 shrink-0 bg-white dark:bg-slate-900"><button type="button" onclick="closeTradeEdit()" class="min-h-[44px] px-4 py-2 rounded-xl font-semibold border border-slate-200 dark:border-slate-700">Hủy</button><button type="button" onclick="saveTradeEdit(${idx})" class="min-h-[44px] px-5 py-2 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Lưu thay đổi</button></div></div>`;
      document.body.appendChild(o);
    };
    window.saveTradeEdit = function (idx) {
      const old = appData.tradeLog[idx]; if (!old) return;
      const raw = $('te-date').value, e = {
        type: $('te-type').value, broker: $('te-broker').value, ticker: $('te-ticker').value.trim().toUpperCase(),
        date: raw ? raw.split('-').reverse().join('/') : old.date, price: Number($('te-price').value), qty: Number($('te-qty').value),
        buy: Number($('te-buy').value) || 0, note: $('te-note').value.trim() || 'Giao dịch', inTotals: tradeInTotals(old)
      };
      if (!e.ticker || !(e.price > 0) || !(e.qty > 0)) return showToast('Nhập đủ mã, giá và khối lượng hợp lệ', 'error');
      const affect = $('te-affect').checked;
      if (affect) reverseTradeEffect(old);
      if (old.status !== 'OPEN') addRealized(old.netPnl, tradeInTotals(old), -1);
      const entry = applyTradeEffect(e, affect);
      if (e.inTotals) entry.inTotals = true;
      appData.tradeLog.splice(idx, 1, entry);
      closeTradeEdit(); saveData(); renderStocksSection(); showToast('Đã cập nhật lệnh ' + entry.ticker);
    };
    function renderTradeLog() {
      const filter = ($('trade-filter-select') || {}).value || 'ALL', tbody = $('trade-log-tbody'), mob = $('trade-log-mobile');
      const rows = appData.tradeLog.map((t, i) => ({ t, i })).filter(x => filter === 'ALL' || x.t.status === filter);
      const emptyTradeMsg = 'Chưa có giao dịch nào được ghi nhận.';
      if (mob) {
        mob.innerHTML = rows.length
          ? rows.map(({ t, i }) => {
              const pc = t.netPnl > 0 ? 'text-emerald-600 dark:text-emerald-400' : t.netPnl < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400';
              return `<div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-2 text-xs">
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-extrabold text-sm text-slate-900 dark:text-white">${escHtml(t.ticker)}</span>
                    <span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">${escHtml(t.broker)}</span>
                    <span class="num text-[11px] text-slate-500">${escHtml(t.date)}</span>
                  </div>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                    <span class="num font-semibold">KL: ${t.qty.toLocaleString('vi-VN')}</span>
                    <span class="num text-slate-500">Mua: ${t.buyPrice.toLocaleString('vi-VN')}${t.sellPrice > 0 ? ' → Bán: ' + t.sellPrice.toLocaleString('vi-VN') : ''}</span>
                    <span class="num font-bold ${pc}">${t.netPnl !== 0 ? (t.netPnl > 0 ? '+' : '') + formatVND(t.netPnl) : 'Đang giữ'}</span>
                  </div>
                  ${t.note ? `<div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">${escHtml(t.note)}</div>` : ''}
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <button type="button" onclick="openTradeEdit(${i})" aria-label="Sửa lệnh ${escHtml(t.ticker)}" class="w-10 h-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-emerald-600">✎</button>
                  <button type="button" onclick="deleteTrade(${i})" aria-label="Xóa lệnh ${escHtml(t.ticker)}" class="w-10 h-10 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-500 hover:text-rose-600">🗑</button>
                </div>
              </div>`;
            }).join('')
          : `<div class="py-5 px-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-800 text-center text-xs text-slate-400">${emptyTradeMsg}</div>`;
      }
      if (!tbody) return;
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="9" class="py-6 px-3 text-center text-xs text-slate-400">${emptyTradeMsg}</td></tr>`;
        return;
      }
      tbody.innerHTML = rows.map(({ t, i }) => {
        const pc = t.netPnl > 0 ? 'text-emerald-600 dark:text-emerald-400' : t.netPnl < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400';
        return `<tr class="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"><td class="num py-2.5 px-2.5 text-slate-500">${escHtml(t.date)}</td><td class="py-2.5 px-2.5 font-semibold">${escHtml(t.broker)}</td><td class="py-2.5 px-2.5 font-extrabold">${escHtml(t.ticker)}</td><td class="num py-2.5 px-2.5 text-right">${t.qty.toLocaleString('vi-VN')}</td><td class="num py-2.5 px-2.5 text-right">${t.buyPrice.toLocaleString('vi-VN')}</td><td class="num py-2.5 px-2.5 text-right">${t.sellPrice > 0 ? t.sellPrice.toLocaleString('vi-VN') : '—'}</td><td class="num py-2.5 px-2.5 text-right font-bold ${pc}">${t.netPnl !== 0 ? (t.netPnl > 0 ? '+' : '') + formatVND(t.netPnl) : 'Đang giữ'}</td><td class="py-2.5 px-2.5 text-xs text-slate-500 dark:text-slate-400">${escHtml(t.note)}</td><td class="py-2.5 px-2.5 whitespace-nowrap text-right"><button type="button" onclick="openTradeEdit(${i})" title="Sửa lệnh" class="px-1.5 text-slate-400 hover:text-emerald-600">✎</button><button type="button" onclick="deleteTrade(${i})" title="Xóa lệnh" class="px-1.5 text-slate-400 hover:text-rose-600">🗑</button></td></tr>`;
      }).join('');
    }
    window.renderTradeLog = renderTradeLog;
    // renderOtherAi orchestrated in bootDashboardApp

    // -------------------------------------------------------------------------
    // 9. INITIALIZATION ON WINDOW LOAD
    // -------------------------------------------------------------------------
    function initApp() {
      const _coreUrl = document.getElementById('core-sheet-url');
      if (_coreUrl && appData.coreSheetUrl) _coreUrl.value = appData.coreSheetUrl;
      initMonthSelector();
      syncPriceConfigToUI();
      renderPyramidSection();
      renderNetWorthTrendChart();
      renderStocksSection();
      renderDividendsSection();
      updateAdvisorHealthScore();
      updateRebalanceSimulator();
      renderAiChatMessages();

      if (autoRefreshTimerId) {
        clearInterval(autoRefreshTimerId);
        autoRefreshTimerId = null;
      }
      const intervalMs = parseInt(appData.priceEngine?.refreshIntervalMs || 0, 10) || 0;
      if (intervalMs > 0) {
        autoRefreshTimerId = setInterval(() => window.fetchAutoStockPrices(true), intervalMs);
      }

      safeCreateIcons();
    }

// window.onload replaced by async bootDashboardApp()

    // -------------------------------------------------------------------------
    // 10. PWA BACKUP / RESTORE & OFFLINE BOOTSTRAP
    // -------------------------------------------------------------------------
    window.triggerImportBackupJSON = function triggerImportBackupJSON() {
      const inp = document.getElementById('pwa-import-json-input');
      if (inp) {
        inp.value = '';
        inp.click();
      }
    };

    window.handleImportBackupFile = async function handleImportBackupFile(inputEl) {
      const file = inputEl && inputEl.files && inputEl.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const check = validateBackupJsonText(text);
        if (!check.valid || !check.data) {
          showToast(check.error || 'File JSON không hợp lệ', 'error');
          return;
        }
        const confirmed = await showImportBackupConfirmModal(check);
        if (!confirmed) return;

        const restored = await createPreImportAndRestore(appData, check.data);
        appData = normalizeLoaded(restored);
        saveData();
        initMonthSelector();
        initApp();
        initExtras();
        renderOtherAi();
        await renderBackupSnapshotsList();
        showToast('Đã khôi phục dữ liệu từ file JSON (bản cũ đã được sao lưu dự phòng)!');
      } catch (err) {
        showToast('Không đọc được file JSON: ' + (err && err.message ? err.message : String(err)), 'error');
      } finally {
        if (inputEl) inputEl.value = '';
      }
    };

    window.createManualBackupSnapshot = async function createManualBackupSnapshot() {
      await saveBackupSnapshot(appData, 'manual', 'Sao lưu thủ công bởi người dùng');
      await renderBackupSnapshotsList();
      showToast('Đã chụp bản sao lưu vào IndexedDB trên thiết bị!');
    };

    window.restoreLocalSnapshot = async function restoreLocalSnapshot(snapshotId) {
      const ok = await showPwaConfirmModal({
        title: 'Khôi phục từ bản sao lưu cục bộ',
        message: 'Bản dữ liệu hiện tại sẽ được tự động sao lưu trước khi khôi phục về mốc đã chọn. Tiếp tục?',
        confirmText: 'Khôi phục ngay'
      });
      if (!ok) return;
      const res = await restoreFromSnapshotId(appData, snapshotId);
      if (!res) {
        showToast('Không tìm thấy bản sao lưu đã chọn', 'error');
        return;
      }
      appData = normalizeLoaded(res.restored);
      saveData();
      initMonthSelector();
      initApp();
      initExtras();
      renderOtherAi();
      await renderBackupSnapshotsList();
      showToast('Đã khôi phục dữ liệu từ bản sao lưu: ' + res.snapshot.label);
    };

    window.downloadLocalSnapshot = async function downloadLocalSnapshot(snapshotId) {
      const list = await getBackupList();
      const found = list.find(x => x.id === snapshotId);
      if (!found) return;
      const blob = new Blob([JSON.stringify(stripSecretsForBackup(found.data), null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'DEVIC_Snapshot_' + new Date(found.createdAt).toISOString().slice(0, 10) + '.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Đã tải xuống bản sao lưu JSON');
    };

    async function renderBackupSnapshotsList() {
      const container = document.getElementById('pwa-backup-snapshots-list');
      if (!container) return;
      const list = await getBackupList();
      if (!list.length) {
        container.innerHTML = '<div class="text-slate-400">Chưa có bản sao lưu tự động nào trên thiết bị này.</div>';
        return;
      }
      container.innerHTML = list.slice(0, 8).map(b => {
        const dt = new Date(b.createdAt).toLocaleString('vi-VN');
        return `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70">
            <div>
              <div class="font-bold text-slate-800 dark:text-slate-100">${escHtml(b.label)}</div>
              <div class="text-[11px] text-slate-500 dark:text-slate-400">${dt} • ${b.counts.monthlyAssets} tháng • ${b.counts.openPositions} mã • ${b.counts.tradeLog} lệnh</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button type="button" onclick="downloadLocalSnapshot('${b.id}')" class="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 font-semibold hover:bg-slate-100 dark:hover:bg-slate-800">Tải JSON</button>
              <button type="button" onclick="restoreLocalSnapshot('${b.id}')" class="min-h-[40px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">Khôi phục</button>
            </div>
          </div>
        `;
      }).join('');
    }

    export function showDashboardToast(msg, type = 'info') {
      showToast(msg, type);
    }

    export async function bootDashboardApp() {
      const boot = await bootOfflineStorage(JSON.parse(JSON.stringify(DEFAULT_DATA)));
      appData = normalizeLoaded(ensureRecordIds(boot.appData));
      if (Array.isArray(boot.chatHistory) && boot.chatHistory.length) {
        aiChatHistory = boot.chatHistory;
      }

      const backendBadge = document.getElementById('pwa-storage-backend-badge');
      if (backendBadge) {
        backendBadge.textContent = boot.storageBackend === 'indexeddb' ? 'IndexedDB Offline' : 'Lưu cục bộ (' + boot.storageBackend + ')';
      }

      syncEngine = new OfflineSyncEngine({
        getAppData: () => appData,
        applySyncedAppData: async (nextData) => {
          advFailedHash = null;
          appData = normalizeLoaded(ensureRecordIds(nextData));
          mirrorStateToLocalStorage(appData, aiChatHistory);
          await persistOfflineState(appData, aiChatHistory);
          initMonthSelector();
          initApp();
          initExtras();
          renderOtherAi();
          await renderBackupSnapshotsList();
        },
        onStatusChange: (snapshot) => {
          updateSyncStatusBar(snapshot);
        },
        onConflict: (report) => showConflictResolutionModal(report),
        onToast: (msg, type) => showToast(msg, type)
      });

      initApp();
      initExtras();
      renderOtherAi();
      await syncEngine.init();
      await renderBackupSnapshotsList();

      if (boot.migrated) {
        showToast('Đã chuyển dữ liệu sang IndexedDB để dùng offline an toàn!', 'success');
      }

      if (appData.sync && appData.sync.url && navigator.onLine) {
        void syncEngine.processQueue(true).then(() => {
          if (appData.sync && appData.sync.url) {
            return syncEngine.pullNow(false);
          }
        });
      }

      void detectServerApi();

      let lastW = window.innerWidth;
      let resizeTimer = null;
      window.addEventListener('resize', () => {
        if (Math.abs(window.innerWidth - lastW) < 40) return;
        lastW = window.innerWidth;
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          renderNetWorthTrendChart();
          renderStocksSection();
          renderDividendsSection();
        }, 200);
      });

      window.addEventListener('pagehide', () => {
        mirrorStateToLocalStorage(appData, aiChatHistory);
      });
    }
