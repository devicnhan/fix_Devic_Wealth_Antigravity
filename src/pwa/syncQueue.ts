import {
  appendChangelog,
  deleteSyncQueueItem,
  getAllSyncQueueItems,
  getOrCreateDeviceId,
  mergeAiConfig,
  prepareStateForSheetSync,
  putSyncQueueItem,
  saveBackupSnapshot,
  stableHash,
} from './db';
import {buildConflictReport, statesDifferMeaningfully} from './conflictResolver';
import type {ConflictReport, DevicAppData, SyncQueueItem, SyncStateStatus} from './types';

export interface SyncStatusSnapshot {
  status: SyncStateStatus;
  pendingCount: number;
  lastSyncedAt: number;
  lastError: string;
  online: boolean;
  message: string;
}

export interface SyncEngineCallbacks {
  getAppData: () => DevicAppData;
  applySyncedAppData: (nextData: DevicAppData, source: 'pull' | 'merge') => Promise<void> | void;
  onStatusChange?: (snapshot: SyncStatusSnapshot) => void;
  onConflict?: (report: ConflictReport) => Promise<'merge' | 'keep_local' | 'use_remote' | 'cancel'>;
  onToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const BACKOFF_MS = [2000, 5000, 15000, 30000, 60000];

export class OfflineSyncEngine {
  private callbacks: SyncEngineCallbacks;
  private status: SyncStateStatus = 'online';
  private pendingCount = 0;
  private lastError = '';
  private lastSyncedAt = 0;
  private processing = false;
  private retryTimer: number | null = null;
  private started = false;
  private message = 'Sẵn sàng';

  constructor(callbacks: SyncEngineCallbacks) {
    this.callbacks = callbacks;
  }

  public async init(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const appData = this.callbacks.getAppData();
    this.lastSyncedAt = appData.meta?.lastSyncedAt || 0;
    await this.refreshPendingCount();

    window.addEventListener('online', () => {
      this.emitStatus();
      void this.processQueue(true);
    });
    window.addEventListener('offline', () => {
      this.emitStatus();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void this.processQueue(true);
      }
    });
    window.addEventListener('focus', () => {
      if (navigator.onLine) {
        void this.processQueue(true);
      }
    });
    window.addEventListener('pageshow', () => {
      if (navigator.onLine) {
        void this.processQueue(true);
      }
    });

    this.emitStatus();
  }

  public getStatusSnapshot(): SyncStatusSnapshot {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    let effectiveStatus: SyncStateStatus = this.status;

    if (this.status === 'conflict' || this.status === 'syncing') {
      effectiveStatus = this.status;
    } else if (!online) {
      effectiveStatus = 'offline';
    } else if (this.pendingCount > 0 && this.status === 'failed') {
      effectiveStatus = 'failed';
    } else if (this.pendingCount > 0) {
      effectiveStatus = 'pending';
    } else if (this.lastSyncedAt > 0 && !this.lastError) {
      effectiveStatus = 'synced';
    } else if (this.lastError) {
      effectiveStatus = 'failed';
    } else {
      effectiveStatus = 'online';
    }

    return {
      status: effectiveStatus,
      pendingCount: this.pendingCount,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      online,
      message: this.buildStatusText(effectiveStatus),
    };
  }

  private buildStatusText(status: SyncStateStatus): string {
    const appData = this.callbacks.getAppData();
    const hasSheet = Boolean(appData.sync?.url);
    switch (status) {
      case 'offline':
        return this.pendingCount > 0
          ? `Offline (${this.pendingCount} thay đổi chờ đồng bộ)`
          : 'Offline (Lưu an toàn trên máy)';
      case 'syncing':
        return 'Đang đồng bộ Google Sheet...';
      case 'pending':
        return hasSheet
          ? `Có ${this.pendingCount} thay đổi chờ đồng bộ`
          : 'Đã lưu trên máy (chưa gắn Google Sheet)';
      case 'failed':
        return this.lastError
          ? `Đồng bộ thất bại: ${this.lastError.slice(0, 48)}`
          : 'Đồng bộ thất bại — sẽ tự thử lại';
      case 'conflict':
        return 'Cần xử lý xung đột dữ liệu 2 thiết bị';
      case 'synced':
        return `Đã đồng bộ${this.lastSyncedAt ? ' lúc ' + new Date(this.lastSyncedAt).toLocaleTimeString('vi-VN') : ''}`;
      case 'online':
      default:
        return hasSheet ? 'Online • Đã kết nối Sheet' : 'Online • Lưu offline IndexedDB';
    }
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange?.(this.getStatusSnapshot());
  }

  public async refreshPendingCount(): Promise<number> {
    const items = await getAllSyncQueueItems();
    this.pendingCount = items.length;
    this.emitStatus();
    return this.pendingCount;
  }

  public async enqueuePush(appData: DevicAppData): Promise<void> {
    const sanitized = prepareStateForSheetSync(appData);
    const payloadHash = stableHash(sanitized);

    // Skip if nothing changed since last confirmed remote sync
    if (appData.meta?.lastSyncedHash && appData.meta.lastSyncedHash === payloadHash) {
      return;
    }

    const existing = await getAllSyncQueueItems();
    const now = Date.now();
    const existingPush = existing.find((item) => item.action === 'push');

    const item: SyncQueueItem = existingPush
      ? {
          ...existingPush,
          payloadHash,
          stateSnapshot: sanitized,
          updatedAt: now,
          nextRetryAt: now,
        }
      : {
          id: `sync-push-${now}`,
          action: 'push',
          payloadHash,
          stateSnapshot: sanitized,
          baseRevision: appData.meta?.baseRevision || appData.meta?.revision || 1,
          createdAt: now,
          updatedAt: now,
          attempts: 0,
          nextRetryAt: now,
        };

    await putSyncQueueItem(item);
    await this.refreshPendingCount();

    if (navigator.onLine && appData.sync?.url && appData.sync?.auto !== false) {
      this.scheduleRetry(400);
    }
  }

  private scheduleRetry(delayMs: number): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      void this.processQueue(true);
    }, delayMs);
  }

  private async callGas(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const appData = this.callbacks.getAppData();
    const url = appData.sync?.url?.trim();
    if (!url) throw new Error('Chưa cấu hình URL Google Apps Script');
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && /^http:\/\//i.test(url)) {
      throw new Error('URL Apps Script đang dùng http:// bị trình duyệt chặn (Mixed Content). Hãy dùng link https://script.google.com/.../exec.');
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({
          token: appData.sync?.token || '',
          ...body,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Google Apps Script trả về HTTP ${response.status} — kiểm tra lại quyền truy cập "Bất kỳ ai" khi triển khai Web App.`);
      }
      return (await response.json()) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Kết nối Google Sheet quá thời gian (15s) — kiểm tra mạng di động hoặc thử lại.');
      }
      if (err instanceof TypeError) {
        throw new Error('Không kết nối được Google Apps Script (kiểm tra mạng, URL /exec hoặc quyền triển khai "Bất kỳ ai").');
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  public async processQueue(silent = true): Promise<boolean> {
    if (this.processing) return false;
    const appData = this.callbacks.getAppData();
    if (!appData.sync?.url) {
      await this.refreshPendingCount();
      return false;
    }
    if (!navigator.onLine) {
      this.emitStatus();
      return false;
    }

    const items = await getAllSyncQueueItems();
    if (items.length === 0) {
      this.pendingCount = 0;
      this.emitStatus();
      return true;
    }

    this.processing = true;
    this.status = 'syncing';
    this.emitStatus();

    try {
      for (const item of items) {
        if (!navigator.onLine) break;
        if (silent && item.nextRetryAt > Date.now()) {
          const wait = Math.max(500, item.nextRetryAt - Date.now());
          this.scheduleRetry(wait);
          continue;
        }

        try {
          // Pull-check before pushing to avoid silently clobbering edits from another device
          const remoteCheck = await this.callGas({action: 'pull'});
          if (remoteCheck && remoteCheck.ok && remoteCheck.state) {
            const remoteState = remoteCheck.state as DevicAppData;
            const remoteRev = remoteState.meta?.revision || 0;
            const remoteTs = remoteState.meta?.updatedAt || 0;
            const localBaseRev = item.baseRevision || appData.meta?.baseRevision || 0;
            const remoteDevice = remoteState.meta?.deviceId;
            const localDevice = getOrCreateDeviceId();

            const remoteChangedByOtherDevice =
              remoteDevice &&
              remoteDevice !== localDevice &&
              (remoteRev > localBaseRev || remoteTs > (appData.meta?.lastSyncedAt || 0) + 1500) &&
              statesDifferMeaningfully(item.stateSnapshot, remoteState);

            if (remoteChangedByOtherDevice) {
              const report = buildConflictReport(item.stateSnapshot, remoteState);
              await saveBackupSnapshot(item.stateSnapshot, 'pre_sync_local', 'Sao lưu bản trên máy trước khi xử lý xung đột');
              await saveBackupSnapshot(remoteState, 'pre_sync_remote', 'Sao lưu bản Google Sheet trước khi xử lý xung đột');

              this.status = 'conflict';
              this.emitStatus();

              const choice = this.callbacks.onConflict
                ? await this.callbacks.onConflict(report)
                : report.summary.autoMergeSafe
                  ? 'merge'
                  : 'cancel';

              if (choice === 'cancel') {
                this.status = 'conflict';
                this.emitStatus();
                return false;
              }

              if (choice === 'use_remote') {
                const mergedAi = mergeAiConfig(appData.ai, remoteState.ai, true);
                const adopted = {
                  ...remoteState,
                  ai: mergedAi,
                  sync: appData.sync,
                  meta: {
                    ...remoteState.meta,
                    lastSyncedAt: Date.now(),
                    lastSyncedHash: stableHash(prepareStateForSheetSync(remoteState)),
                    baseRevision: remoteState.meta?.revision || 1,
                    revision: remoteState.meta?.revision || 1,
                  },
                };
                await deleteSyncQueueItem(item.id);
                await this.callbacks.applySyncedAppData(adopted, 'pull');
                this.lastSyncedAt = Date.now();
                this.lastError = '';
                this.status = 'synced';
                await appendChangelog('conflict_use_remote', 'User selected Google Sheet snapshot');
                continue;
              }

              if (choice === 'merge') {
                item.stateSnapshot = prepareStateForSheetSync(report.mergedCandidate);
                item.payloadHash = stableHash(item.stateSnapshot);
                item.baseRevision = Math.max(remoteRev, report.localData.meta?.revision || 1);
                await putSyncQueueItem(item);
                await this.callbacks.applySyncedAppData(report.mergedCandidate, 'merge');
                await appendChangelog('conflict_merged', report.summary.diffs.join('; '));
              } else if (choice === 'keep_local') {
                item.baseRevision = remoteRev;
                item.stateSnapshot.meta = {
                  ...item.stateSnapshot.meta,
                  updatedAt: Date.now(),
                  revision: Math.max(remoteRev, item.stateSnapshot.meta?.revision || 1) + 1,
                  baseRevision: remoteRev,
                  deviceId: localDevice,
                };
                await appendChangelog('conflict_keep_local', 'User forced local version to Google Sheet');
              }
            }
          }

          const stateToPush = prepareStateForSheetSync(item.stateSnapshot);
          const pushRes = await this.callGas({action: 'push', state: stateToPush});
          if (!pushRes || !pushRes.ok) {
            throw new Error(String((pushRes && pushRes.error) || 'Apps Script không xác nhận ok'));
          }

          await deleteSyncQueueItem(item.id);
          const syncedAt = Date.now();
          this.lastSyncedAt = syncedAt;
          this.lastError = '';
          this.status = 'synced';

          const current = this.callbacks.getAppData();
          current.meta = {
            ...current.meta,
            lastSyncedAt: syncedAt,
            lastSyncedHash: item.payloadHash,
            baseRevision: stateToPush.meta?.revision || current.meta?.revision || 1,
            revision: stateToPush.meta?.revision || current.meta?.revision || 1,
          };
          await this.callbacks.applySyncedAppData(current, 'merge');
          await appendChangelog('sync_push_ok', `Synced revision ${current.meta.revision}`);
        } catch (err) {
          const attempts = (item.attempts || 0) + 1;
          const backoff = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)];
          const errMsg = err instanceof Error ? err.message : String(err);
          item.attempts = attempts;
          item.nextRetryAt = Date.now() + backoff;
          item.lastError = errMsg;
          await putSyncQueueItem(item);
          this.lastError = errMsg;
          this.status = 'failed';
          this.scheduleRetry(backoff);
          if (!silent) {
            this.callbacks.onToast?.(`Chưa đồng bộ được lên Sheet (${errMsg}). Dữ liệu vẫn an toàn trên máy và sẽ tự thử lại.`, 'error');
          }
          break;
        }
      }
    } finally {
      this.processing = false;
      await this.refreshPendingCount();
    }

    return this.pendingCount === 0 && !this.lastError;
  }

  public async pullNow(interactive: boolean): Promise<'pulled' | 'pushed' | 'uptodate' | 'conflict' | 'error'> {
    const appData = this.callbacks.getAppData();
    if (!appData.sync?.url) {
      if (interactive) this.callbacks.onToast?.('Chưa nhập URL Google Apps Script ở tab Dữ Liệu', 'error');
      return 'error';
    }
    if (!navigator.onLine) {
      if (interactive) this.callbacks.onToast?.('Đang Offline — dùng dữ liệu đã lưu trong IndexedDB trên máy.', 'info');
      return 'error';
    }

    this.status = 'syncing';
    this.emitStatus();

    try {
      const pendingItems = await getAllSyncQueueItems();
      const res = await this.callGas({action: 'pull'});
      if (!res || !res.ok) {
        throw new Error(String((res && res.error) || 'Lỗi phản hồi Apps Script'));
      }

      const remoteState = res.state as DevicAppData | null;
      if (!remoteState) {
        await this.enqueuePush(appData);
        const ok = await this.processQueue(!interactive);
        return ok ? 'pushed' : 'error';
      }

      const localTs = appData.meta?.updatedAt || 0;
      const remoteTs = remoteState.meta?.updatedAt || 0;
      const differs = statesDifferMeaningfully(appData, remoteState);

      if (!differs && pendingItems.length === 0) {
        this.lastSyncedAt = Date.now();
        this.lastError = '';
        this.status = 'synced';
        this.emitStatus();
        if (interactive) this.callbacks.onToast?.('Dữ liệu trên máy đã khớp với Google Sheet.', 'info');
        return 'uptodate';
      }

      // If local has queued offline edits AND remote also differs, run non-destructive conflict handler
      if (pendingItems.length > 0 && differs) {
        const report = buildConflictReport(appData, remoteState);
        await saveBackupSnapshot(appData, 'pre_sync_local', 'Sao lưu bản máy trước khi xử lý xung đột pull');
        await saveBackupSnapshot(remoteState, 'pre_sync_remote', 'Sao lưu bản Sheet trước khi xử lý xung đột pull');

        this.status = 'conflict';
        this.emitStatus();

        const choice = this.callbacks.onConflict
          ? await this.callbacks.onConflict(report)
          : 'merge';

        if (choice === 'cancel') {
          this.status = 'conflict';
          this.emitStatus();
          return 'conflict';
        }
        if (choice === 'merge') {
          await this.callbacks.applySyncedAppData(report.mergedCandidate, 'merge');
          await this.enqueuePush(report.mergedCandidate);
          await this.processQueue(false);
          if (interactive) this.callbacks.onToast?.('Đã gộp dữ liệu an toàn từ 2 thiết bị và sao lưu bản cũ.', 'success');
          return 'pulled';
        }
        if (choice === 'keep_local') {
          await this.enqueuePush(appData);
          await this.processQueue(false);
          return 'pushed';
        }
      }

      // Remote newer (auto) or manual pull without pending edits: still warn if localTs > remoteTs
      if (!interactive && remoteTs <= localTs) {
        if (localTs > remoteTs && differs) {
          await this.enqueuePush(appData);
          await this.processQueue(true);
          return 'pushed';
        }
        this.lastSyncedAt = Date.now();
        this.status = 'synced';
        this.emitStatus();
        return 'uptodate';
      }

      if ((localTs > remoteTs && differs) || (!interactive && localTs > 0 && remoteTs > localTs && differs)) {
        const report = buildConflictReport(appData, remoteState);
        await saveBackupSnapshot(appData, 'pre_sync_local', 'Sao lưu tự động trước khi đồng bộ từ Google Sheet');
        const choice = this.callbacks.onConflict
          ? await this.callbacks.onConflict(report)
          : 'use_remote';

        if (choice === 'cancel') {
          this.status = 'conflict';
          this.emitStatus();
          return 'conflict';
        }
        if (choice === 'keep_local') {
          await this.enqueuePush(appData);
          await this.processQueue(false);
          return 'pushed';
        }
        if (choice === 'merge') {
          await this.callbacks.applySyncedAppData(report.mergedCandidate, 'merge');
          await this.enqueuePush(report.mergedCandidate);
          await this.processQueue(false);
          return 'pulled';
        }
      }

      await saveBackupSnapshot(appData, 'pre_sync_local', 'Sao lưu trước khi tải bản mới từ Google Sheet');
      const adopted: DevicAppData = {
        ...remoteState,
        ai: mergeAiConfig(appData.ai, remoteState.ai, true),
        sync: appData.sync,
        meta: {
          ...remoteState.meta,
          lastSyncedAt: Date.now(),
          lastSyncedHash: stableHash(prepareStateForSheetSync(remoteState)),
          baseRevision: remoteState.meta?.revision || 1,
          revision: remoteState.meta?.revision || 1,
        },
      };
      await this.callbacks.applySyncedAppData(adopted, 'pull');
      this.lastSyncedAt = Date.now();
      this.lastError = '';
      this.status = 'synced';
      this.emitStatus();
      if (interactive) this.callbacks.onToast?.('Đã tải dữ liệu mới nhất từ Google Sheet!', 'success');
      return 'pulled';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.status = 'failed';
      this.emitStatus();
      if (interactive) this.callbacks.onToast?.('Lỗi đồng bộ Google Sheet: ' + msg, 'error');
      return 'error';
    }
  }
}
