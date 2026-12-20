import type {ConflictReport} from './types';
import type {ImportValidationResult} from './backupRestore';

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function showPwaConfirmModal(opts: {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const existing = document.getElementById('pwa-confirm-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'pwa-confirm-overlay';
    overlay.className = 'fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm';

    const btnColor = opts.danger
      ? 'bg-rose-600 hover:bg-rose-700 text-white'
      : 'bg-emerald-600 hover:bg-emerald-700 text-white';

    overlay.innerHTML = `
      <div class="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4 max-h-[90dvh] overflow-y-auto">
        <h3 class="font-bold text-base text-slate-900 dark:text-white">${escapeHtml(opts.title)}</h3>
        <p class="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">${escapeHtml(opts.message)}</p>
        <div class="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" data-action="cancel" class="min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">${escapeHtml(opts.cancelText || 'Hủy')}</button>
          <button type="button" data-action="confirm" class="min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold ${btnColor}">${escapeHtml(opts.confirmText || 'Xác nhận')}</button>
        </div>
      </div>
    `;

    const finish = (val: boolean) => {
      overlay.remove();
      resolve(val);
    };
    overlay.querySelector('[data-action="cancel"]')?.addEventListener('click', () => finish(false));
    overlay.querySelector('[data-action="confirm"]')?.addEventListener('click', () => finish(true));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(false);
    });
    document.body.appendChild(overlay);
  });
}

export function showPwaPromptModal(opts: {
  title: string;
  label: string;
  defaultValue?: string;
  placeholder?: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const existing = document.getElementById('pwa-prompt-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'pwa-prompt-overlay';
    overlay.className = 'fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm';

    overlay.innerHTML = `
      <form class="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4 max-h-[90dvh] overflow-y-auto">
        <h3 class="font-bold text-base text-slate-900 dark:text-white">${escapeHtml(opts.title)}</h3>
        <label class="block text-xs font-semibold text-slate-600 dark:text-slate-300">
          ${escapeHtml(opts.label)}
          <input id="pwa-prompt-input" type="text" value="${escapeHtml(opts.defaultValue || '')}" placeholder="${escapeHtml(opts.placeholder || '')}" class="mt-1.5 w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base sm:text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500" />
        </label>
        <div class="flex justify-end gap-2">
          <button type="button" data-action="cancel" class="min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">Hủy</button>
          <button type="submit" class="min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Tiếp tục</button>
        </div>
      </form>
    `;

    const input = overlay.querySelector<HTMLInputElement>('#pwa-prompt-input');
    const finish = (val: string | null) => {
      overlay.remove();
      resolve(val);
    };
    overlay.querySelector('[data-action="cancel"]')?.addEventListener('click', () => finish(null));
    overlay.querySelector('form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      finish(input ? input.value : '');
    });
    document.body.appendChild(overlay);
    input?.focus();
    input?.select();
  });
}

export function showConflictResolutionModal(
  report: ConflictReport
): Promise<'merge' | 'keep_local' | 'use_remote' | 'cancel'> {
  return new Promise((resolve) => {
    const existing = document.getElementById('pwa-conflict-overlay');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'pwa-conflict-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm';

    const locDate = report.summary.localUpdatedAt
      ? new Date(report.summary.localUpdatedAt).toLocaleString('vi-VN')
      : 'Chưa ghi';
    const remDate = report.summary.remoteUpdatedAt
      ? new Date(report.summary.remoteUpdatedAt).toLocaleString('vi-VN')
      : 'Chưa ghi';

    overlay.innerHTML = `
      <div class="w-full max-w-xl rounded-2xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 shadow-2xl flex flex-col max-h-[90dvh] overflow-hidden">
        <div class="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-start gap-3 shrink-0">
          <div class="p-2.5 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 shrink-0">
            <span class="font-extrabold text-sm">!</span>
          </div>
          <div>
            <h3 class="font-bold text-base text-slate-900 dark:text-white">Phát hiện dữ liệu thay đổi ở cả thiết bị này và Google Sheet</h3>
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Hệ thống đã tự động sao lưu an toàn cả 2 bản trước khi xử lý để bạn không bao giờ mất lịch sử đầu tư.
            </p>
          </div>
        </div>

        <div class="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div class="font-bold text-emerald-600 dark:text-emerald-400">Bản trên thiết bị này</div>
              <div class="mt-1 text-slate-500">Cập nhật: ${escapeHtml(locDate)}</div>
              <div class="mt-0.5 font-semibold">${report.localData.monthlyAssets.length} tháng • ${report.localData.openPositions.length} mã • ${report.localData.tradeLog.length} lệnh</div>
            </div>
            <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div class="font-bold text-blue-600 dark:text-blue-400">Bản trên Google Sheet</div>
              <div class="mt-1 text-slate-500">Cập nhật: ${escapeHtml(remDate)}</div>
              <div class="mt-0.5 font-semibold">${report.remoteData.monthlyAssets.length} tháng • ${report.remoteData.openPositions.length} mã • ${report.remoteData.tradeLog.length} lệnh</div>
            </div>
          </div>

          <div class="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs space-y-1">
            <div class="font-bold text-amber-800 dark:text-amber-300">Tóm tắt điểm khác biệt:</div>
            <ul class="list-disc ml-4 text-slate-600 dark:text-slate-300 space-y-0.5">
              ${report.summary.diffs.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}
            </ul>
          </div>
        </div>

        <div class="p-4 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:justify-end gap-2 shrink-0 text-xs">
          <button type="button" data-choice="cancel" class="min-h-[44px] px-3.5 py-2.5 rounded-xl font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">Để sau</button>
          <button type="button" data-choice="use_remote" class="min-h-[44px] px-3.5 py-2.5 rounded-xl font-semibold bg-blue-600 hover:bg-blue-700 text-white">Tải bản Sheet (vẫn giữ sao lưu máy)</button>
          <button type="button" data-choice="keep_local" class="min-h-[44px] px-3.5 py-2.5 rounded-xl font-semibold bg-slate-800 hover:bg-slate-700 text-white">Giữ bản máy & Đẩy lên Sheet</button>
          <button type="button" data-choice="merge" class="min-h-[44px] px-3.5 py-2.5 rounded-xl font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Gộp thông minh 2 bản (Khuyên dùng)</button>
        </div>
      </div>
    `;

    const finish = (choice: 'merge' | 'keep_local' | 'use_remote' | 'cancel') => {
      overlay.remove();
      resolve(choice);
    };

    overlay.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const choice = btn.dataset.choice as 'merge' | 'keep_local' | 'use_remote' | 'cancel';
        finish(choice || 'cancel');
      });
    });

    document.body.appendChild(overlay);
  });
}

export function showImportBackupConfirmModal(validation: ImportValidationResult): Promise<boolean> {
  return new Promise((resolve) => {
    const existing = document.getElementById('pwa-import-overlay');
    if (existing) existing.remove();

    const s = validation.summary!;
    const overlay = document.createElement('div');
    overlay.id = 'pwa-import-overlay';
    overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm';

    overlay.innerHTML = `
      <div class="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4">
        <h3 class="font-bold text-base text-slate-900 dark:text-white">Xác nhận khôi phục dữ liệu từ file JSON</h3>
        <div class="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs space-y-1">
          <div class="font-bold text-emerald-700 dark:text-emerald-300">File hợp lệ — Sẵn sàng nhập:</div>
          <div>• <strong>${s.months}</strong> kỳ tài sản tháng</div>
          <div>• <strong>${s.positions}</strong> mã cổ phiếu nắm giữ</div>
          <div>• <strong>${s.trades}</strong> lệnh trong nhật ký giao dịch</div>
          <div>• <strong>${s.dividends}</strong> đợt cổ tức</div>
          <div class="text-slate-500">Thời gian file: ${escapeHtml(s.updatedAtLabel)}</div>
        </div>
        <p class="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 p-3 rounded-xl border border-amber-200 dark:border-amber-900">
          Dữ liệu hiện tại trên máy sẽ được <strong>tự động sao lưu một bản dự phòng</strong> trước khi thay thế bằng file này. Cấu hình API key & URL Google Sheet được giữ nguyên.
        </p>
        <div class="flex flex-wrap justify-end gap-2">
          <button type="button" data-action="cancel" class="min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">Hủy</button>
          <button type="button" data-action="confirm" class="min-h-[44px] px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Sao lưu bản cũ & Khôi phục ngay</button>
        </div>
      </div>
    `;

    const finish = (ok: boolean) => {
      overlay.remove();
      resolve(ok);
    };
    overlay.querySelector('[data-action="cancel"]')?.addEventListener('click', () => finish(false));
    overlay.querySelector('[data-action="confirm"]')?.addEventListener('click', () => finish(true));
    document.body.appendChild(overlay);
  });
}

export function showIosInstallGuideModal(): void {
  const existing = document.getElementById('pwa-ios-install-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'pwa-ios-install-overlay';
  overlay.className = 'fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm';

  overlay.innerHTML = `
    <div class="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-5 space-y-4 max-h-[90dvh] overflow-y-auto">
      <div class="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
        <h3 class="font-bold text-base text-slate-900 dark:text-white">Cài DEVIC Wealth lên iPhone / Mac Safari</h3>
        <button type="button" data-close aria-label="Đóng" class="w-10 h-10 inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 text-base font-bold">✕</button>
      </div>
      <ol class="list-decimal ml-5 space-y-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        <li>Mở đúng địa chỉ app bằng trình duyệt <strong>Safari</strong> trên iPhone (không dùng trình duyệt trong Zalo/Facebook).</li>
        <li>Chạm vào biểu tượng <strong>Chia sẻ (Share)</strong> hình ô vuông có mũi tên hướng lên ở thanh dưới cùng Safari.</li>
        <li>Cuộn xuống và chọn <strong>Thêm vào MH chính (Add to Home Screen)</strong>.</li>
        <li>Chạm <strong>Thêm (Add)</strong>. Từ giờ bạn mở app từ màn hình chính như ứng dụng độc lập và dùng được cả khi mất mạng.</li>
      </ol>
      <div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 text-[11px] text-slate-500 dark:text-slate-400">
        Trên macOS / Windows dùng Chrome hoặc Edge: bấm biểu tượng <strong>Cài đặt (+)</strong> trên thanh địa chỉ hoặc nút <strong>Cài App</strong> trên thanh tiêu đề.
      </div>
      <div class="flex justify-end">
        <button type="button" data-close class="min-h-[44px] px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white">Đã hiểu</button>
      </div>
    </div>
  `;

  overlay.querySelectorAll('[data-close]').forEach((el) => {
    el.addEventListener('click', () => overlay.remove());
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  document.body.appendChild(overlay);
}
