export type SyncStateStatus =
  | 'online'
  | 'offline'
  | 'syncing'
  | 'synced'
  | 'pending'
  | 'failed'
  | 'conflict';

export interface RecordMetaFields {
  _id?: string;
  _updatedAt?: number;
}

export interface MonthlyAssetSnapshot extends RecordMetaFields {
  id: string;
  label: string;
  cash: number;
  gold: number;
  insurance: number;
  savings: number;
  bonds: number;
  stocks: number;
  fundTcbs: number;
  fundTopi: number;
  crypto: number;
  note: string;
}

export interface StockPosition extends RecordMetaFields {
  ticker: string;
  broker: string;
  sector: string;
  qty: number;
  divQty: number;
  avgCost: number;
  marketPrice: number;
  refPrice: number;
  priceSource: string;
  reason: string;
}

export interface TradeLogEntry extends RecordMetaFields {
  date: string;
  broker: string;
  ticker: string;
  qty: number;
  buyPrice: number;
  sellPrice: number;
  netPnl: number;
  status: string;
  note: string;
  inTotals?: boolean;
}

export interface DividendEntry extends RecordMetaFields {
  date: string;
  monthNum: number;
  ticker: string;
  broker: string;
  type: string;
  rate: string;
  shares: number;
  netCash: number;
  stockReceived: number;
  note: string;
}

export interface ScreenedCoreStock extends RecordMetaFields {
  ticker: string;
  rank: string;
  score: number;
  price: number;
  yieldPct: string;
  div5y: number;
  payouts: number;
  monthsText: string;
  roe: string;
  pe: string;
  owned: boolean;
  priority: boolean;
  note?: string;
}

export interface InsightEntry extends RecordMetaFields {
  id: number;
  date: string;
  q: string;
  text: string;
}

export interface AppMeta {
  updatedAt: number;
  revision?: number;
  baseRevision?: number;
  lastSyncedAt?: number;
  lastSyncedHash?: string;
  deviceId?: string;
  migratedFromLocalStorageAt?: number;
}

export interface DevicAppData {
  selectedMonthId: string;
  coreSheetUrl: string;
  stockSheetUrl?: string;
  ai: {
    model: string;
    key: string;
    primary?: string;
    useSearch?: boolean;
    speedMode?: 'priority' | 'fastest';
    backupToSheet?: boolean;
    others?: Record<string, {key?: string; base?: string; model?: string}>;
  };
  sync: {
    url: string;
    token: string;
    auto: boolean;
  };
  meta: AppMeta;
  priceEngine: {
    enableApi: boolean;
    corsProxy: string;
    enableFeed: boolean;
    feedUrl: string;
    refreshIntervalMs: number;
    lastUpdated: string | null;
    status: string;
    statusMessage: string;
  };
  monthlyAssets: MonthlyAssetSnapshot[];
  openPositions: StockPosition[];
  realizedStats: {
    netProfit: number;
    grossProfit: number;
    totalWins: number;
    totalLosses: number;
  };
  tradeLog: TradeLogEntry[];
  dividends: DividendEntry[];
  screenedCore: ScreenedCoreStock[] | null;
  profile?: {
    goals?: string;
    risk?: string;
    notes?: string;
    insights?: InsightEntry[];
  };
  advisorReport?: Record<string, unknown>;
}

export interface BackupSnapshot {
  id: string;
  reason: 'pre_migration' | 'pre_sync_local' | 'pre_sync_remote' | 'pre_import' | 'manual' | 'pre_reset';
  label: string;
  createdAt: number;
  deviceId?: string;
  counts: {
    monthlyAssets: number;
    openPositions: number;
    tradeLog: number;
    dividends: number;
  };
  data: DevicAppData;
}

export interface SyncQueueItem {
  id: string;
  action: 'push';
  payloadHash: string;
  stateSnapshot: DevicAppData;
  baseRevision: number;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  nextRetryAt: number;
  lastError?: string;
}

export interface ConflictReport {
  localData: DevicAppData;
  remoteData: DevicAppData;
  mergedCandidate: DevicAppData;
  summary: {
    localUpdatedAt: number;
    remoteUpdatedAt: number;
    localRevision: number;
    remoteRevision: number;
    diffs: string[];
    autoMergeSafe: boolean;
  };
}
