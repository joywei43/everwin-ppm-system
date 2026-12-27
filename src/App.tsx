import Queue from './Queue';
import MemberInput from './MemberInput';
import CashOutDialog, { CashOutSeat, CashOutResult } from './CashOutDialog';
import UpdateBanner from './UpdateBanner';
import LevelDialog, { GAME_TYPES, BLINDS } from './LevelDialog';
import TableMap from './TableMap';
import { useCloudTables, CloudLogin, resolveMember, closeCheck, memberPhoto, MemberBrief, memberName, memberNameNow, memberNoOfRef, memberLabel } from './cloud';
import NameCheckDialog from './NameCheckDialog';
import CageSeatDialog from './CageSeatDialog';
import { gameOf, nextFor, removeSeated, WaitEntry } from './waitlist';
import React, { useEffect, useMemo, useRef, useState } from 'react';

type SeatStatus = 'idle' | 'seated' | 'rest';
type Lang = 'zh' | 'en';

interface SeatState {
  id: number;
  memberId: string;
  status: SeatStatus;
  activeSeconds: number;
  restSeconds: number;
  lastActiveStart: number | null;
  lastRestStart: number | null;
  buyInAmount: number;
  transferNote: string | null;
  sessionStart: string | null;
  selectedForBatch: boolean;
  // Set by the floor: the player is coming to cash out (the cage sees it).
  cashoutAsked?: { at: number; by: string } | null;
  seatedBy?: string;
}

interface SessionRow {
  date: string;
  tableId: number;
  tableName: string;
  seatId: number;
  memberId: string;
  startTime: string;
  endTime: string;
  activeSeconds: number;
  restSeconds: number;
  durationHMS: string;
  buyInDisplay: string;
  buyInAmount: number | null;
  transferNote: string | null;
  cashOutAmount?: number | null;
  busted?: boolean;
}

export interface TableState {
  gameType: string;
  id: number;
  name: string;
  blinds: string;
  openedAt: string | null;
  closedAt: string | null;
  elapsedSeconds: number;
  lastStartTime: number | null;
  isRunning: boolean;
  seats: SeatState[];
  sessions: SessionRow[];
}

const TABLE_COUNT = 4;
const SEATS_PER_TABLE = 9;
const STORAGE_KEY = 'everwin_poker_tables_v5';

function formatHMS(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

function formatDateTime(d: Date): string {
  const y = d.getFullYear();
  const m = (d.getMonth() + 1).toString().padStart(2, '0');
  const day = d.getDate().toString().padStart(2, '0');
  const h = d.getHours().toString().padStart(2, '0');
  const min = d.getMinutes().toString().padStart(2, '0');
  const sec = d.getSeconds().toString().padStart(2, '0');
  return `${y}-${m}-${day} ${h}:${min}:${sec}`;
}

function formatToday(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = (d.getMonth() + 1).toString().padStart(2, '0');
  const day = d.getDate().toString().padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createInitialSeat(id: number): SeatState {
  return {
    id,
    memberId: '',
    status: 'idle',
    activeSeconds: 0,
    restSeconds: 0,
    lastActiveStart: null,
    lastRestStart: null,
    buyInAmount: 0,
    transferNote: null,
    sessionStart: null,
    selectedForBatch: false,
  };
}

function createInitialTable(id: number): TableState {
  return {
    id,
    name: `T${[1,2,3,5][id-1]}`,
    gameType: 'NLH',
    blinds: '50 / 100',
    openedAt: null,
    closedAt: null,
    elapsedSeconds: 0,
    lastStartTime: null,
    isRunning: false,
    seats: Array.from({ length: SEATS_PER_TABLE }, (_, i) => createInitialSeat(i + 1)),
    sessions: [],
  };
}

function loadInitialTables(): TableState[] {
  if (typeof window === 'undefined') {
    return Array.from({ length: TABLE_COUNT }, (_, i) => createInitialTable(i + 1));
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return Array.from({ length: TABLE_COUNT }, (_, i) => createInitialTable(i + 1));
    }
    const parsed = JSON.parse(raw) as TableState[];
    return parsed.map((t, idx) => ({
      ...createInitialTable(idx + 1),
      ...t,
      id: idx + 1,
      seats: t.seats
        ? t.seats.map((s, seatIdx) => ({
            ...createInitialSeat(seatIdx + 1),
            ...s,
            id: seatIdx + 1,
          }))
        : Array.from({ length: SEATS_PER_TABLE }, (_, i) => createInitialSeat(i + 1)),
      sessions: Array.isArray(t.sessions) ? t.sessions : [],
    }));
  } catch {
    return Array.from({ length: TABLE_COUNT }, (_, i) => createInitialTable(i + 1));
  }
}


function getTableElapsedSeconds(table: TableState, nowMs: number): number {
  if (table.isRunning && table.lastStartTime != null) {
    const delta = Math.floor((nowMs - table.lastStartTime) / 1000);
    return table.elapsedSeconds + Math.max(0, delta);
  }
  return table.elapsedSeconds;
}

function getSeatActiveSeconds(seat: SeatState, nowMs: number): number {
  if (seat.status === 'seated' && seat.lastActiveStart != null) {
    const delta = Math.floor((nowMs - seat.lastActiveStart) / 1000);
    return seat.activeSeconds + Math.max(0, delta);
  }
  return seat.activeSeconds;
}

function getSeatRestSeconds(seat: SeatState, nowMs: number): number {
  if (seat.status === 'rest' && seat.lastRestStart != null) {
    const delta = Math.floor((nowMs - seat.lastRestStart) / 1000);
    return seat.restSeconds + Math.max(0, delta);
  }
  return seat.restSeconds;
}

const zhTexts = {
  tableLabel: '桌號',
  running: '運行中',
  stopped: '未開桌',
  startOrResume: '開桌 / 繼續',
  pause: '暫停牌桌',
  stop: '關桌（輸出本局）',
  exportCsv: '手動匯出 CSV',
  resetTable: 'Reset 本桌（匯出後清除）',
  today: '今天',
  currentTableTime: '牌桌時間',
  openedAt: '開桌時間',
  closedAt: '關桌時間',
  blinds: '盲注級別',
  blindsPlaceholder: '例如 25-50 / 50-100',
  seat: '席次',
  statusIdle: '空位 / 未上桌',
  statusSeated: '上桌中',
  statusRest: '休息中',
  todayTotal: '本局上桌時間',
  todayCount: '本局上桌次數',
  restSeconds: '休息秒數',
  buyIn: '買碼總額',
  memberId: '會員號碼或暱稱',
  batchLabel: '批次',
  btnSeat: '上桌',
  btnRest: '休息',
  btnLeave: '下桌',
  btnAddBuyIn: '+ 加買',
  btnChangeSeat: '換位',
  btnChangeLevel: '換級別',
  promptChangeSeat: (who: string, here: string) => `${who} 目前在 ${here}。\n要換到幾號位？輸入 1–9。\n換到別桌請輸入桌號加位號，例如 T3 5`,
  badSeat: '請輸入 1–9 的位號，換桌請輸入例如 T3 5。',
  noSuchTable: (n: string) => `找不到 ${n} 這張桌。`,
  targetNotRunning: (n: string) => `${n} 還沒開桌，請先開桌再換過去。`,
  seatTaken: (where: string, who: string) => `${where} 已經有人（${who}），請選其他位置。`,
  confirmSwap: (a: string, ha: string, b: string, hb: string) => `${hb} 有人（${b}）。\n要把 ${a}（${ha}）和 ${b}（${hb}）對調位置嗎？\n兩人的時數和買碼都不變。`,
  promptMoveChips: (where: string) => `換到 ${where}。\n請輸入帶過去的總碼（玩家目前的籌碼）。`,
  btnBatchSeat: '批次上桌',
  btnBatchLeave: '批次下桌',
  tableHasPlayers: '仍有玩家在遊戲中。請先讓他們休息或按 Cash Out Request。',
  resetHasPlayers: '還有玩家坐在本桌，不能 Reset。請先在帳房 Cash-out（或按下桌）讓他們離開：',
  tableNotRunning: '請先運行開桌，再為玩家上桌。',
  needMemberId: '請先輸入名稱或會員號碼再上桌。',
  duplicateMember: '同一位會員已在本桌其他位置上桌，請先處理座位移動。',
  batchNoSelection: '請先勾選要批次操作的席次。',
  batchMissingMember: '批次上桌的每個席次都必須先輸入會員號。',
  batchPromptChips: '請輸入本次上桌每位玩家的買入籌碼（金額，可為 0）',
  invalidNumber: '請輸入正確的數字。',
  confirmMove: (memberId: string, fromSeat: number, toSeat: number) =>
    `⚠ ${memberId} 已經坐在 ${fromSeat} 號位。\n確定要把他移到 ${toSeat} 號位嗎？\n\n如果 ${toSeat} 號位是另一位客人，請按取消，確認名字後再上桌。`,
  confirmReset: '確定要重置本桌所有資料嗎？系統會先自動匯出一份 CSV。',
  closeCheckTitle: (tb: string) => `${tb} 關桌前請先確認：`,
  closeUnmatched: '沒有對到會員（請到後台 Unmatched PPM 連結）：',
  closeMissingCash: '還沒有結碼金額：',
  closeAnyway: '\n按「確定」照樣關桌，按「取消」先去處理。',
  batchUnknown: (names: string) => `下面的名字對不到會員：\n${names}\n\n按「確定」以訪客身分上桌，按「取消」回去改名字。`,
  confirmBatchLeave: '確定要將勾選的席次全部下桌並寫入紀錄嗎？',
  csvHeaderDate: '日期',
  csvHeaderTable: '桌號',
  csvHeaderSeat: '席次',
  csvHeaderMember: '會員 ID',
  csvHeaderStart: '上桌時間',
  csvHeaderEnd: '下桌時間',
  csvHeaderActiveSec: '上桌秒數',
  csvHeaderRestSec: '休息秒數',
  csvHeaderDuration: '上桌時間(HH:MM:SS)',
  csvHeaderBuyIn: '買碼',
  csvHeaderTransfer: '轉席註記',
  csvHeaderCashOut: '結碼金額',
  csvHeaderWinLoss: '輸贏',
  csvSummaryTotalBuyIn: '本局總買碼',
  csvSummaryUniquePlayers: '不重複會員數',
  csvSummaryTotalSessions: '本局紀錄筆數',
};

const enTexts = {
  tableLabel: 'Table',
  running: 'Running',
  stopped: 'Stopped',
  startOrResume: 'Start / Resume',
  pause: 'Pause Table',
  stop: 'Close Table (Export)',
  exportCsv: 'Export CSV (manual)',
  resetTable: 'Reset Table (export & clear)',
  today: 'Today',
  currentTableTime: 'Table Time',
  openedAt: 'Opened At',
  closedAt: 'Closed At',
  blinds: 'Blinds',
  blindsPlaceholder: 'e.g. 25-50 / 50-100',
  seat: 'Seat',
  statusIdle: 'Empty / Idle',
  statusSeated: 'Seated',
  statusRest: 'Resting',
  todayTotal: 'Session Time',
  todayCount: 'Seat Count',
  restSeconds: 'Rest Seconds',
  buyIn: 'Total Buy-in',
  memberId: 'Member no. or nickname',
  batchLabel: 'Batch',
  btnSeat: 'Seat',
  btnRest: 'Rest',
  btnLeave: 'Leave',
  btnAddBuyIn: '+ Chips',
  btnChangeSeat: 'Change Seat',
  btnChangeLevel: 'Change level',
  promptChangeSeat: (who: string, here: string) => `${who} is at ${here}.\nMove to which seat? Enter 1–9.\nFor another table, enter the table and seat, e.g. T3 5`,
  badSeat: 'Enter a seat 1–9, or a table and seat such as T3 5.',
  noSuchTable: (n: string) => `There is no table ${n}.`,
  targetNotRunning: (n: string) => `${n} is not open yet. Open it first.`,
  seatTaken: (where: string, who: string) => `${where} is taken (${who}). Choose another seat.`,
  confirmSwap: (a: string, ha: string, b: string, hb: string) => `${hb} is taken by ${b}.\nSwap ${a} (${ha}) and ${b} (${hb})?\nBoth keep their time and buy-in.`,
  promptMoveChips: (where: string) => `Moving to ${where}.\nEnter the total chips the player brings (their current stack).`,
  btnBatchSeat: 'Batch Seat',
  btnBatchLeave: 'Batch Leave',
  tableHasPlayers: 'Some players are still playing. Put them on Rest or press Cash Out Request first.',
  resetHasPlayers: 'Players are still seated at this table, so it cannot be reset. Cash them out at the cage (or Leave) first:',
  tableNotRunning: 'Please start the table clock before seating players.',
  needMemberId: 'Please enter a name or member ID before seating.',
  duplicateMember: 'This member is already seated at another position. Please handle seat move first.',
  batchNoSelection: 'Please select seats for batch operation first.',
  batchMissingMember: 'Every batch seat must have a member ID.',
  batchPromptChips: 'Enter buy-in amount for each selected player (can be 0).',
  invalidNumber: 'Please enter a valid number.',
  confirmMove: (memberId: string, fromSeat: number, toSeat: number) =>
    `⚠ ${memberId} is already at Seat ${fromSeat}.\nMove them to Seat ${toSeat}?\n\nIf Seat ${toSeat} is a different player, press Cancel and check the name.`,
  confirmReset: 'Reset this table and clear all data? A CSV will be exported first.',
  closeCheckTitle: (tb: string) => `Before closing ${tb}, please check:`,
  closeUnmatched: 'Not matched to a member (link them in Unmatched PPM):',
  closeMissingCash: 'No cash-out yet:',
  closeAnyway: '\nOK = close anyway, Cancel = fix first.',
  batchUnknown: (names: string) => `These names are not members:\n${names}\n\nOK = seat them as guests, Cancel = fix the names.`,
  confirmBatchLeave: 'Leave all selected seats and write their sessions?',
  csvHeaderDate: 'Date',
  csvHeaderTable: 'Table',
  csvHeaderSeat: 'Seat',
  csvHeaderMember: 'Member ID',
  csvHeaderStart: 'Start Time',
  csvHeaderEnd: 'End Time',
  csvHeaderActiveSec: 'Active Seconds',
  csvHeaderRestSec: 'Rest Seconds',
  csvHeaderDuration: 'Duration (HH:MM:SS)',
  csvHeaderBuyIn: 'Buy-in',
  csvHeaderTransfer: 'Transfer Note',
  csvHeaderCashOut: 'Cash-out',
  csvHeaderWinLoss: 'Win/Loss',
  csvSummaryTotalBuyIn: 'Total Buy-in',
  csvSummaryUniquePlayers: 'Unique Members',
  csvSummaryTotalSessions: 'Total Sessions',
};

const App: React.FC = () => {
  const cloud = useCloudTables(() => Array.from({length:4},(_,i)=>createInitialTable(i+1)));
  const { tables, setTables } = cloud;
  const [currentTableId, setCurrentTableId] = useState(1);
  const [lang, setLang] = useState<Lang>('en');
  const [nowMs, setNowMs] = useState(Date.now());
  const [names, setNames] = useState<Record<string,string>>({});
  const [levelOpen, setLevelOpen] = useState(false);
  // Waiting list: a seat opened → tell the floor whom to call; a player sat down → take them off the waiting list.
  const [waitNotice, setWaitNotice] = useState<null | { table: string; game: string; next: WaitEntry | null }>(null);
  const seatedNames = useMemo(() => tables.flatMap((tb) => tb.seats.filter((s) => s.status !== 'idle' && s.memberId.trim()).map((s) => s.memberId.trim())), [tables]);
  const seatedKey = seatedNames.slice().sort().join('|');
  useEffect(() => { if (seatedNames.length && sessionStorage.getItem('ppm-session')) removeSeated(seatedNames).catch(() => {}); }, [seatedKey]);
  const [cashOut, setCashOut] = useState<null | { seats: CashOutSeat[]; onConfirm: (r: Record<number, CashOutResult>) => void }>(null);
  // Cage buy-ins waiting for a seat: the oldest one pops up; "Later" hides it until it is opened from the list.
  const [later, setLater] = useState<number[]>([]);
  const [seatFor, setSeatFor] = useState<number | null>(null);
  // Players with chips on hold never pop up: they come back when they want; seat them from the list.
  const seatEntry = cloud.waiting.find((w) => w.id === seatFor && !w.cashout_at) || (seatFor == null ? cloud.waiting.find((w) => !later.includes(w.id) && !w.hold_amount && !w.cashout_at) : undefined);
  const withNames = (tbl: TableState): TableState => ({...tbl,seats:tbl.seats.map(seat=>seat.status === 'idle' ? {...seat,memberId:names[tbl.id+':'+seat.id] ?? seat.memberId}:seat)});

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const t = lang === 'zh' ? zhTexts : enTexts;
  const todayText = formatToday();
  const langToggleLabel = lang === 'zh' ? 'English' : '中文';

  const currentTableIndex = useMemo(
    () => tables.findIndex((tbl) => tbl.id === currentTableId),
    [tables, currentTableId],
  );
  const currentTable = withNames(tables[currentTableIndex] ?? tables[0]);
  // On sign-in or page reload, open the table that is running (the first one if several), so staff never start on an idle table by mistake.
  const autoPicked = useRef(false);
  useEffect(() => {
    if (!cloud.ready) { autoPicked.current = false; return; }
    if (autoPicked.current) return;
    autoPicked.current = true;
    const running = tables.filter((tbl) => tbl.isRunning);
    if (running.length && !running.some((tbl) => tbl.id === currentTableId)) setCurrentTableId(running[0].id);
  }, [cloud.ready, tables, currentTableId]);

  const updateTable = (tableId: number, updater: (t: TableState) => TableState) => {
    setTables((prev) => prev.map((tbl) => (tbl.id === tableId ? updater(withNames(tbl)) : tbl)));
  };

  // Only players still in play block Pause / Close. Rest and Cash Out Request (clock already stopped) do not;
  // their seats stay until the cage cashes them out.
  const hasActivePlayers = (tbl: TableState): boolean =>
    tbl.seats.some((s) => s.status === 'seated' && !s.cashoutAsked);

  const handleStartOrResume = () => {
    if (!currentTable) return;
    const now = Date.now();
    updateTable(currentTable.id, (tbl) => {
      if (tbl.isRunning) return tbl;
      const openedAt = tbl.openedAt ?? formatDateTime(new Date());
      return {
        ...tbl,
        openedAt,
        isRunning: true,
        lastStartTime: now,
        closedAt: null,
      };
    });
  };

  const handlePause = () => {
    if (!currentTable) return;
    if (hasActivePlayers(currentTable)) {
      window.alert(t.tableHasPlayers);
      return;
    }
    const now = Date.now();
    updateTable(currentTable.id, (tbl) => {
      if (!tbl.isRunning || tbl.lastStartTime == null) return tbl;
      const elapsedSeconds = getTableElapsedSeconds(tbl, now);
      return {
        ...tbl,
        isRunning: false,
        lastStartTime: null,
        elapsedSeconds,
      };
    });
  };

  const computeTableSummary = (tbl: TableState, nowMsSnapshot: number) => {
    const elapsed = getTableElapsedSeconds(tbl, nowMsSnapshot);
    const totalBuyIn = tbl.sessions.reduce((sum, s) => (s.buyInAmount ?? 0) + sum, 0);
    const uniqueMembers = Array.from(new Set(tbl.sessions.map((s) => s.memberId))).filter(
      (id) => id.trim() !== '',
    ).length;
    return { elapsed, totalBuyIn, uniqueMembers, totalSessions: tbl.sessions.length };
  };

  const exportCsvForTable = (tbl: TableState, nowMsSnapshot: number, closedAtOverride?: string) => {
    const closedAt = closedAtOverride ?? tbl.closedAt ?? '';
    const { elapsed, totalBuyIn, uniqueMembers, totalSessions } = computeTableSummary(
      tbl,
      nowMsSnapshot,
    );

    const headerLines: string[][] = [
      ['Table', tbl.name],
      ['Date', todayText],
      ['Blinds', tbl.blinds ?? ''],
      [t.openedAt, tbl.openedAt ?? ''],
      [t.closedAt, closedAt],
      [t.currentTableTime, formatHMS(elapsed)],
      [t.csvSummaryTotalBuyIn, totalBuyIn.toString()],
      [t.csvSummaryUniquePlayers, uniqueMembers.toString()],
      [t.csvSummaryTotalSessions, totalSessions.toString()],
      [''],
    ];

    const columns = [
      t.csvHeaderDate,
      t.csvHeaderTable,
      t.csvHeaderSeat,
      t.csvHeaderMember,
      t.csvHeaderStart,
      t.csvHeaderEnd,
      t.csvHeaderActiveSec,
      t.csvHeaderRestSec,
      t.csvHeaderDuration,
      t.csvHeaderBuyIn,
      t.csvHeaderTransfer,
      t.csvHeaderCashOut,
      t.csvHeaderWinLoss,
    ];

    const rows = tbl.sessions.map((row) => [
      row.date,
      row.tableName,
      row.seatId.toString(),
      row.memberId,
      row.startTime,
      row.endTime,
      row.activeSeconds.toString(),
      row.restSeconds.toString(),
      row.durationHMS,
      row.buyInDisplay,
      row.transferNote ?? '',
      row.cashOutAmount == null ? '' : (row.busted ? '0 (Busted)' : row.cashOutAmount.toString()),
      row.cashOutAmount == null || row.buyInAmount == null ? '' : (row.cashOutAmount - row.buyInAmount).toString(),
    ]);

    const allLines = [...headerLines, columns, ...rows];
    const csvContent = allLines
      .map((line) => line.map((v) => `"${(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const fileName = `PokerSessions_${todayText.replace(/-/g, '')}_${tbl.name.replace(
      /\s+/g,
      '',
    )}.csv`;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleStop = async () => {
    if (!currentTable) return;
    if (hasActivePlayers(currentTable)) {
      window.alert(t.tableHasPlayers);
      return;
    }
    const check = await closeCheck(currentTable.name);
    if (check && (check.unmatched.length || check.missing_cash_out.length)) {
      const lines = [t.closeCheckTitle(currentTable.name)];
      if (check.unmatched.length) lines.push('', t.closeUnmatched, ...check.unmatched.map((x) => `· ${t.seat} ${x.seat}: ${x.ref}`));
      if (check.missing_cash_out.length) lines.push('', t.closeMissingCash, ...check.missing_cash_out.map((x) => `· ${t.seat} ${x.seat}: ${x.ref}`));
      lines.push(t.closeAnyway);
      if (!window.confirm(lines.join('\n'))) return;
    }
    const now = Date.now();
    const closedAtStr = formatDateTime(new Date());
    const snapshot: TableState = {
      ...currentTable,
      elapsedSeconds: getTableElapsedSeconds(currentTable, now),
      closedAt: closedAtStr,
    };
    exportCsvForTable(snapshot, now, closedAtStr);

    updateTable(currentTable.id, (tbl) => {
      const elapsedSeconds = getTableElapsedSeconds(tbl, now);
      return {
        ...tbl,
        isRunning: false,
        lastStartTime: null,
        elapsedSeconds,
        closedAt: closedAtStr,
      };
    });
  };

  const handleExportCsv = () => {
    if (!currentTable) return;
    const now = Date.now();
    const snapshot: TableState = {
      ...currentTable,
      elapsedSeconds: getTableElapsedSeconds(currentTable, now),
    };
    exportCsvForTable(snapshot, now);
  };

  const handleResetTable = () => {
    if (!currentTable) return;
    // Reset clears every seat. Anyone still sitting (in play, on a break or waiting for cash-out) must leave first,
    // or their game is lost (no session row, no cash-out link).
    const still = currentTable.seats.filter((s) => s.status !== 'idle' && s.memberId.trim());
    if (still.length) {
      window.alert([t.resetHasPlayers, '', ...still.map((s) => `· ${t.seat} ${s.id}: ${memberLabel(s.memberId)}`)].join('\n'));
      return;
    }
    if (!window.confirm(t.confirmReset)) return;
    const now = Date.now();
    if (currentTable.sessions.length > 0) {
      const snapshot: TableState = {
        ...currentTable,
        elapsedSeconds: getTableElapsedSeconds(currentTable, now),
      };
      exportCsvForTable(snapshot, now);
    }
    updateTable(currentTable.id, (tbl) => {
      const fresh = createInitialTable(tbl.id);
      return {
        ...fresh,
        name: tbl.name,
      };
    });
  };

  const handleBlindsChange = (value: string) => {
    if (!currentTable) return;
    updateTable(currentTable.id, (tbl) => ({
      ...tbl,
      blinds: value.trim().replace(/\s*[-/]\s*/g, ' / '),
    }));
  };

  const handleToggleBatchSeat = (seatId: number) => {
    if (!currentTable) return;
    updateTable(currentTable.id, (tbl) => ({
      ...tbl,
      seats: tbl.seats.map((s) =>
        s.id === seatId ? { ...s, selectedForBatch: !s.selectedForBatch } : s,
      ),
    }));
  };

  const handleMemberChange = (seatId: number, value: string) => {
    setNames(prev=>({...prev,[currentTableId+':'+seatId]:value}));
  };

  const findSeatByMember = (tbl: TableState, memberId: string): SeatState | undefined => {
    const id = memberId.trim();
    if (!id) return undefined;
    return tbl.seats.find(
      (s) => s.memberId === id && (s.status === 'seated' || s.status === 'rest'),
    );
  };

  const appendSessionRow = (
    tbl: TableState,
    seat: SeatState,
    endTimeStr: string,
    nowMsSnapshot: number,
    cashOut?: CashOutResult,
  ): SessionRow | null => {
    if (!seat.memberId || !seat.sessionStart) return null;
    const activeSeconds = getSeatActiveSeconds(seat, nowMsSnapshot);
    const restSeconds = getSeatRestSeconds(seat, nowMsSnapshot);
    const durationHMS = formatHMS(activeSeconds);
    const buyInDisplay = seat.transferNote
      ? seat.transferNote
      : seat.buyInAmount.toString();
    const buyInAmount = seat.transferNote ? null : seat.buyInAmount;
    return {
      date: formatToday(),
      tableId: tbl.id,
      tableName: tbl.name,
      seatId: seat.id,
      memberId: seat.memberId,
      startTime: seat.sessionStart,
      endTime: endTimeStr,
      activeSeconds,
      restSeconds,
      durationHMS,
      buyInDisplay,
      buyInAmount,
      transferNote: seat.transferNote,
      ...(cashOut ? { cashOutAmount: cashOut.amount, busted: cashOut.busted } : {}),
    };
  };

  const clearSeat = (seat: SeatState): SeatState => ({
    ...seat,
    status: 'idle',
    activeSeconds: 0,
    restSeconds: 0,
    lastActiveStart: null,
    lastRestStart: null,
    buyInAmount: 0,
    transferNote: null,
    sessionStart: null,
    selectedForBatch: false,
    memberId: '',
    cashoutAsked: null,
  });

  // Seat-up asks first when the typed name is not a member (typos like "NSH" for NASH).
  const [nameCheck, setNameCheck] = useState<null | { ref: string; where: string; suggestions: MemberBrief[]; done: (v: string | null) => void }>(null);
  const askName = (ref: string, where: string, suggestions: MemberBrief[]) => new Promise<string | null>((done) => setNameCheck({ ref, where, suggestions, done }));
  const handleSeatUp = async (seatId: number) => {
    if (!currentTable) return;
    const tbl = currentTable;
    const seat = tbl.seats.find((s) => s.id === seatId);
    if (!seat || seat.status !== 'idle' || !tbl.isRunning || !seat.memberId.trim()) { seatUp(seatId); return; }
    let name = seat.memberId.trim();
    const r = await resolveMember(name);
    if (r && !r.member) {
      const choice = await askName(name, `${tbl.name || 'T' + tbl.id} #${seatId}`, r.suggestions);
      if (choice === null) return;
      if (choice !== '\u0000guest') { name = choice; setNames((prev) => ({ ...prev, [tbl.id + ':' + seatId]: choice })); }
    }
    seatUp(seatId, name);
  };
  const seatUp = (seatId: number, nameOverride?: string) => {
    if (!currentTable) return;
    const tbl = currentTable;

    if (!tbl.isRunning) {
      window.alert(t.tableNotRunning);
      return;
    }

    const seat = tbl.seats.find((s) => s.id === seatId);
    if (!seat) return;

    const memberId = (nameOverride ?? seat.memberId).trim();
    if (!memberId) {
      window.alert(t.needMemberId);
      return;
    }

    if (seat.status === 'seated') return;
    let buyIn = seat.buyInAmount;
    if (seat.status === 'idle') {
      const raw = window.prompt(lang === 'zh' ? '請輸入買碼金額（PHP，可為 0）' : 'Enter buy-in amount (PHP, can be 0)', '0');
      if (raw === null) return;
      if (!raw.trim() || !Number.isFinite(Number(raw)) || Number(raw) < 0) { window.alert(t.invalidNumber); return; }
      buyIn = Number(raw);
    }
    const existing = findSeatByMember(tbl, memberId);
    const now = Date.now();

    if (existing && existing.id !== seatId) {
      const ok = window.confirm(t.confirmMove(memberLabel(memberId), existing.id, seatId));
      if (!ok) return;

      updateTable(tbl.id, (prevTbl) => {
        const closedAtStr = formatDateTime(new Date());
        const nowSnap = now;
        const sessions: SessionRow[] = [...prevTbl.sessions];
        const newSeats = prevTbl.seats.map((s) => {
          if (s.id === existing.id) {
            const session = appendSessionRow(prevTbl, s, closedAtStr, nowSnap);
            if (session) sessions.push(session);
            return clearSeat(s);
          }
          return s;
        });

        const updatedSeats = newSeats.map((s) => {
          if (s.id !== seatId) return s;
          return {
            ...s,
            status: 'seated' as SeatStatus,
            lastActiveStart: nowSnap,
            lastRestStart: null,
            activeSeconds: 0,
            restSeconds: 0,
            sessionStart: formatDateTime(new Date()),
            memberId,
            transferNote: `Transfer-Seat${existing.id}`,
          };
        });

        return {
          ...prevTbl,
          seats: updatedSeats,
          sessions,
        };
      });
      return;
    }

    updateTable(tbl.id, (prevTbl) => {
      const nowSnap = now;
      const seats = prevTbl.seats.map((s) => {
        if (s.id !== seatId) return s;
        if (s.status === 'seated') return s;
        let activeSeconds = s.activeSeconds;
        let restSeconds = s.restSeconds;
        let sessionStart = s.sessionStart;
        if (s.status === 'rest' && s.lastRestStart != null) {
          const delta = Math.floor((nowSnap - s.lastRestStart) / 1000);
          restSeconds += Math.max(0, delta);
        }
        if (s.status === 'idle') {
          activeSeconds = 0;
          restSeconds = 0;
          sessionStart = formatDateTime(new Date());
        }
        return {
          ...s,
          status: 'seated' as SeatStatus,
          lastActiveStart: nowSnap,
          lastRestStart: null,
          activeSeconds,
          restSeconds,
          sessionStart,
          memberId,
          buyInAmount: buyIn,
          transferNote: s.transferNote,
        };
      });
      return { ...prevTbl, seats };
    });
  };

  const handleRest = (seatId: number) => {
    if (!currentTable) return;
    const now = Date.now();
    updateTable(currentTable.id, (tbl) => {
      const seats = tbl.seats.map((s) => {
        if (s.id !== seatId) return s;
        if (s.status !== 'seated' || s.lastActiveStart == null) return s;
        const delta = Math.floor((now - s.lastActiveStart) / 1000);
        const activeSeconds = s.activeSeconds + Math.max(0, delta);
        return {
          ...s,
          status: 'rest' as SeatStatus,
          lastActiveStart: null,
          lastRestStart: now,
          activeSeconds,
        };
      });
      return { ...tbl, seats };
    });
  };

  const handleAskCashOut = (seatId: number) => {
    if (!currentTable) return;
    const by = sessionStorage.getItem('ppm-user') || '';
    const now = Date.now();
    // Cash Out Request = the player is up collecting chips: the clock stops like Rest. Cancel puts them back in play.
    updateTable(currentTable.id, (tbl) => ({ ...tbl, seats: tbl.seats.map((s) => {
      if (s.id !== seatId || s.status === 'idle') return s;
      if (s.cashoutAsked) {
        if (s.status !== 'rest') return { ...s, cashoutAsked: null };
        const rested = s.lastRestStart != null ? Math.max(0, Math.floor((now - s.lastRestStart) / 1000)) : 0;
        return { ...s, cashoutAsked: null, status: 'seated' as SeatStatus, lastActiveStart: now, lastRestStart: null, restSeconds: s.restSeconds + rested };
      }
      const asked = { at: now, by };
      if (s.status !== 'seated' || s.lastActiveStart == null) return { ...s, cashoutAsked: asked };
      const played = Math.max(0, Math.floor((now - s.lastActiveStart) / 1000));
      return { ...s, cashoutAsked: asked, status: 'rest' as SeatStatus, lastActiveStart: null, lastRestStart: now, activeSeconds: s.activeSeconds + played };
    }) }));
  };

  // Leaving asks for the cash-out amount (or Busted) before the session is written.
  const leaveSeats = (tableId: number, results: Record<number, CashOutResult>) => {
    const now = Date.now();
    const endTimeStr = formatDateTime(new Date());
    setNames(prev => { const next = { ...prev }; Object.keys(results).forEach((id) => { next[tableId + ':' + id] = ''; }); return next; });
    updateTable(tableId, (tbl) => {
      const sessions: SessionRow[] = [...tbl.sessions];
      const seats = tbl.seats.map((s) => {
        const r = results[s.id];
        if (!r || s.status === 'idle') return s;
        const session = appendSessionRow(tbl, s, endTimeStr, now, r);
        if (session) sessions.push(session);
        return clearSeat(s);
      });
      return { ...tbl, seats, sessions };
    });
    const tb = tables.find((x) => x.id === tableId);
    if (tb && tb.isRunning) {
      const game = gameOf(tb), table = tb.name || 'T' + tb.id;
      nextFor(game).then((next) => setWaitNotice({ table, game, next })).catch(() => {});
    }
  };

  const handleLeave = (seatId: number) => {
    if (!currentTable) return;
    const leaving = currentTable.seats.find(s=>s.id===seatId);
    if (!leaving || leaving.status === 'idle') return;
    const tableId = currentTable.id;
    setCashOut({ seats: [{ id: leaving.id, memberId: leaving.memberId, buyInAmount: leaving.buyInAmount }], onConfirm: (r) => leaveSeats(tableId, r) });
  };

  // Undo a Leave / Busted pressed by mistake: within 30 minutes, before the cage pays him out.
  const UNDO_MS = 30 * 60e3;
  const ppmMs = (txt: string) => { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(txt || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN; };
  const recentLeaves = (tbl: TableState | undefined) => (tbl?.sessions || [])
    .filter((r) => r && (r as any).closedBy !== 'cage' && nowMs - ppmMs(r.endTime) <= UNDO_MS && nowMs - ppmMs(r.endTime) >= -60e3)
    .slice().reverse();
  const handleUndoLeave = async (r: SessionRow) => {
    if (!currentTable) return;
    const zh = lang === 'zh', who = memberLabel(r.memberId), how = r.busted ? 'Busted' : (zh ? '下桌' : 'Leave');
    if (!window.confirm(zh ? `復原 ${who} 的${how}？\n\n他會回到 ${currentTable.name} #${r.seatId}，原本的開始時間和買碼保留，下桌後這段時間照算在打。` : `Undo ${how} for ${who}?\n\nHe goes back to ${currentTable.name} #${r.seatId} with the same start time and buy-in; the time since leaving counts as play.`)) return;
    let e = await cloud.undoLeave(currentTable.id, r.memberId, r.endTime);
    if (e && e.code === 'seat_taken') {
      const free = currentTable.seats.filter((s) => s.status === 'idle').map((s) => s.id);
      if (!free.length) { window.alert(zh ? '這桌沒有空位。' : 'No free seat at this table.'); return; }
      const raw = window.prompt(zh ? `#${r.seatId} 已有人坐。要讓 ${who} 坐哪個空位？（${free.join(', ')}）` : `#${r.seatId} is taken. Which free seat for ${who}? (${free.join(', ')})`, String(free[0]));
      if (raw == null) return;
      const n = Number(raw.trim());
      if (!free.includes(n)) { window.alert(zh ? '請輸入空位號碼。' : 'Enter a free seat number.'); return; }
      e = await cloud.undoLeave(currentTable.id, r.memberId, r.endTime, n);
    }
    if (e) window.alert(e.error);
  };

  // Hold chips: the player stands up for a while; his chips go to the cage hold tray and he waits for a seat (HOLD).
  const handleHold = async (seatId: number) => {
    if (!currentTable) return;
    const s = currentTable.seats.find((x) => x.id === seatId);
    if (!s || s.status === 'idle') return;
    const zh = lang === 'zh';
    const raw = window.prompt(zh ? `${memberLabel(s.memberId)} 離桌暫存：籌碼多少？（籌碼交給帳房放暫存盤）` : `${memberLabel(s.memberId)} stands up · chips on hold: how much? (chips go to the cage hold tray)`, '');
    if (raw == null) return;
    const amount = Math.round(Number(String(raw).replace(/[^0-9.]/g, '')));
    if (!amount || amount <= 0) { window.alert(zh ? '請輸入籌碼金額。' : 'Enter the chips.'); return; }
    if (!window.confirm(zh ? `${memberLabel(s.memberId)} 暫存 ${amount.toLocaleString('en-US')}，釋出座位並放進等候名單（HOLD）？` : `Hold ${amount.toLocaleString('en-US')} for ${memberLabel(s.memberId)}, free the seat and put him on the waiting list (HOLD)?`)) return;
    const e = await cloud.holdSeat(currentTable.id, seatId, amount);
    if (e) window.alert(e);
  };

  // Change Seat: the session continues at the new seat (same start time, play time and buy-in), on this table or another open table.
  const handleChangeSeat = (seatId: number) => {
    if (!currentTable) return;
    const from = currentTable;
    const seat = from.seats.find((s) => s.id === seatId);
    if (!seat || seat.status === 'idle') return;
    const here = `${from.name} #${seat.id}`;
    const raw = window.prompt(t.promptChangeSeat(seat.memberId, here), '');
    if (raw == null || !raw.trim()) return;
    const m = /^\s*(?:([A-Za-z]*\d+)\s*[-#\s/]\s*)?(\d)\s*$/.exec(raw);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 9) { window.alert(t.badSeat); return; }
    const tableKey = m[1] ? m[1].toUpperCase() : '';
    const to = !tableKey ? from : tables.find((tb) => tb.name.toUpperCase() === tableKey || tb.name.toUpperCase() === 'T' + tableKey);
    if (!to) { window.alert(t.noSuchTable(tableKey)); return; }
    const toSeatId = Number(m[2]);
    if (to.id === from.id && toSeatId === seat.id) return;
    if (!to.isRunning) { window.alert(t.targetNotRunning(to.name)); return; }
    const target = to.seats.find((s) => s.id === toSeatId)!;
    const there = `${to.name} #${toSeatId}`;
    const sameTable = to.id === from.id;
    if (target.status !== 'idle') {
      // Same table: offer to swap the two players; each keeps their own time and buy-in.
      if (!sameTable) { window.alert(t.seatTaken(there, memberLabel(target.memberId))); return; }
      if (!window.confirm(t.confirmSwap(memberLabel(seat.memberId), here, memberLabel(target.memberId), there))) return;
      setNames((prev) => ({ ...prev, [from.id + ':' + seat.id]: '', [from.id + ':' + toSeatId]: '' }));
      setTables((prev) => prev.map((tb) => {
        if (tb.id !== from.id) return tb;
        const a = tb.seats.find((x) => x.id === seat.id), b = tb.seats.find((x) => x.id === toSeatId);
        if (!a || !b || a.status === 'idle' || b.status === 'idle') return tb;
        return { ...tb, seats: tb.seats.map((x) => x.id === seat.id ? { ...b, id: seat.id, selectedForBatch: false } : x.id === toSeatId ? { ...a, id: toSeatId, selectedForBatch: false } : x) };
      }));
      return;
    }
    // Another table: the player cashes out here with their stack and buys in there with the same chips,
    // so each table's records are right and the member's overall W/L still adds up.
    let stack = 0;
    if (!sameTable) {
      const chipsRaw = window.prompt(t.promptMoveChips(there), '');
      if (chipsRaw == null) return;
      stack = Number(chipsRaw.replace(/[,\s]/g, ''));
      if (!chipsRaw.trim() || !Number.isFinite(stack) || stack < 0) { window.alert(t.invalidNumber); return; }
      stack = Math.round(stack);
    }
    setNames((prev) => ({ ...prev, [to.id + ':' + toSeatId]: '', [from.id + ':' + seat.id]: '' }));
    setTables((prev) => {
      const fromTbl = prev.find((tb) => tb.id === from.id);
      const live = fromTbl?.seats.find((s) => s.id === seat.id);
      const dest = prev.find((tb) => tb.id === to.id)?.seats.find((s) => s.id === toSeatId);
      if (!fromTbl || !live || live.status === 'idle' || !dest || dest.status !== 'idle') return prev;
      const now = Date.now();
      let closed: SessionRow | null = null;
      let moved: SeatState;
      if (sameTable) {
        moved = { ...live, id: toSeatId, selectedForBatch: false };
      } else {
        closed = appendSessionRow(fromTbl, live, formatDateTime(new Date(now)), now, { amount: stack, busted: false });
        moved = { ...clearSeat(dest), id: toSeatId, memberId: live.memberId, status: 'seated', lastActiveStart: now, buyInAmount: stack, sessionStart: formatDateTime(new Date(now)) };
      }
      return prev.map((tb) => {
        if (tb.id !== from.id && tb.id !== to.id) return tb;
        return { ...tb, sessions: tb.id === from.id && closed ? [...tb.sessions, closed] : tb.sessions, seats: tb.seats.map((s) => {
          if (tb.id === to.id && s.id === toSeatId) return moved;
          if (tb.id === from.id && s.id === seat.id) return clearSeat(s);
          return s;
        }) };
      });
    });
  };

  const handleAddBuyIn = (seatId: number) => {
    if (!currentTable) return;
    const seat = currentTable.seats.find((s) => s.id === seatId);
    if (!seat) return;
    const raw = window.prompt(
      lang === 'zh'
        ? '請輸入加買籌碼數量（金額，可為 0）'
        : 'Enter additional buy-in amount (can be 0)',
      '0',
    );
    if (raw == null) return;
    const amt = Number(raw);
    if (!Number.isFinite(amt)) {
      window.alert(t.invalidNumber);
      return;
    }
    updateTable(currentTable.id, (tbl) => ({
      ...tbl,
      seats: tbl.seats.map((s) =>
        s.id === seatId ? { ...s, buyInAmount: s.buyInAmount + Math.max(0, amt) } : s,
      ),
    }));
  };

  const handleBatchSeat = async () => {
    if (!currentTable) return;
    const tbl = currentTable;
    if (!tbl.isRunning) {
      window.alert(t.tableNotRunning);
      return;
    }
    const selected = tbl.seats.filter((s) => s.selectedForBatch);
    if (selected.length === 0) {
      window.alert(t.batchNoSelection);
      return;
    }
    if (selected.some((s) => !s.memberId.trim())) {
      window.alert(t.batchMissingMember);
      return;
    }
    for (const s of selected) {
      const existing = findSeatByMember(tbl, s.memberId);
      if (existing && existing.id !== s.id) {
        window.alert(t.duplicateMember);
        return;
      }
    }
    const idleNames = selected.filter((s) => s.status === 'idle').map((s) => ({ seat: s.id, name: s.memberId.trim() }));
    const unknown: string[] = [];
    for (const x of idleNames) {
      const r = await resolveMember(x.name);
      if (r && !r.member) unknown.push(`${t.seat} ${x.seat}: ${x.name}${r.suggestions[0] ? ` → ${r.suggestions[0].nickname || r.suggestions[0].name} (${r.suggestions[0].member_no})?` : ''}`);
    }
    if (unknown.length && !window.confirm(t.batchUnknown(unknown.join('\n')))) return;
    const raw = window.prompt(t.batchPromptChips, '0');
    if (raw == null) return;
    const amt = Number(raw);
    if (!Number.isFinite(amt)) {
      window.alert(t.invalidNumber);
      return;
    }
    const buyInDelta = Math.max(0, amt);
    const now = Date.now();
    updateTable(tbl.id, (prevTbl) => {
      const nowSnap = now;
      const seats = prevTbl.seats.map((s) => {
        if (!s.selectedForBatch) return s;
        if (s.status === 'seated') {
          return {
            ...s,
            buyInAmount: s.buyInAmount + buyInDelta,
          };
        }
        let activeSeconds = s.activeSeconds;
        let restSeconds = s.restSeconds;
        let sessionStart = s.sessionStart;
        if (s.status === 'rest' && s.lastRestStart != null) {
          const delta = Math.floor((nowSnap - s.lastRestStart) / 1000);
          restSeconds += Math.max(0, delta);
        }
        if (s.status === 'idle') {
          activeSeconds = 0;
          restSeconds = 0;
          sessionStart = formatDateTime(new Date());
        }
        return {
          ...s,
          status: 'seated' as SeatStatus,
          lastActiveStart: nowSnap,
          lastRestStart: null,
          activeSeconds,
          restSeconds,
          sessionStart,
          buyInAmount: s.buyInAmount + buyInDelta,
          transferNote: s.transferNote,
        };
      });
      return { ...prevTbl, seats };
    });
  };

  const handleBatchLeave = () => {
    if (!currentTable) return;
    const tbl = currentTable;
    const selected = tbl.seats.filter((s) => s.selectedForBatch && s.status !== 'idle');
    if (selected.length === 0) {
      window.alert(t.batchNoSelection);
      return;
    }
    setCashOut({ seats: selected.map((s) => ({ id: s.id, memberId: s.memberId, buyInAmount: s.buyInAmount })), onConfirm: (r) => leaveSeats(tbl.id, r) });
  };

  const tableElapsed = currentTable ? getTableElapsedSeconds(currentTable, nowMs) : 0;

  if (!cloud.ready) return <CloudLogin cloud={cloud} />;
  return (
    <div className="app-root">
      <div role="status">{cloud.message} <button onClick={cloud.logout}>Sign out</button></div>
      <UpdateBanner lang={lang} />
      {cloud.notice && <div className={'sync-notice ' + cloud.notice.kind} role="status">{cloud.notice.text}</div>}
      {levelOpen && currentTable && <LevelDialog table={currentTable.name} gameType={currentTable.gameType} blinds={currentTable.blinds} lang={lang} onCancel={() => setLevelOpen(false)}
        onConfirm={(g, b) => { const id = currentTable.id; setLevelOpen(false); updateTable(id, (tb) => ({ ...tb, gameType: g, blinds: b })); }} />}
      {nameCheck && <NameCheckDialog refName={nameCheck.ref} where={nameCheck.where} suggestions={nameCheck.suggestions} lang={lang}
        onPick={(label) => { const d = nameCheck.done; setNameCheck(null); d(label); }} onGuest={() => { const d = nameCheck.done; setNameCheck(null); d('\u0000guest'); }} onCancel={() => { const d = nameCheck.done; setNameCheck(null); d(null); }} />}
      {waitNotice && (
        <div className="cash-backdrop" role="dialog" aria-modal="true" aria-label="Waiting list">
          <div className="cash-dialog" style={{ maxWidth: 420 }}>
            <h3 style={{ marginTop: 0 }}>{lang === 'zh' ? '有空位了' : 'A seat is open'} · {waitNotice.table} {waitNotice.game}</h3>
            {waitNotice.next ? (<>
              <p>{lang === 'zh' ? '請通知下一位等候會員：' : 'Please call the next waiting member:'}</p>
              <p style={{ fontSize: '1.5em', fontWeight: 700, margin: '8px 0 16px' }}>#{waitNotice.next.num} {waitNotice.next.name}</p>
            </>) : <p>{lang === 'zh' ? '這個級別目前沒有人在等候。' : 'No one is waiting for this game.'}</p>}
            <div className="cash-actions"><button type="button" className="seat-btn" autoFocus onClick={() => setWaitNotice(null)}>{lang === 'zh' ? '確認' : 'OK'}</button></div>
          </div>
        </div>
      )}
      {seatEntry && !cashOut && !nameCheck && <CageSeatDialog key={seatEntry.id} entry={seatEntry} tables={tables} preferTableId={currentTableId} lang={lang} busy={cloud.busy}
        onSeat={async (tableId, seatId) => { const e = await cloud.seatWaiting(seatEntry.id, tableId, seatId); if (!e) { setSeatFor(null); setCurrentTableId(tableId); } return e; }}
        onLater={() => { setLater((l) => [...l, seatEntry.id]); setSeatFor(null); }}
        onNotPlaying={() => { if (window.confirm(lang === 'zh' ? `${seatEntry.name} 不玩了，通知帳房出金 ${seatEntry.amount.toLocaleString('en-US')}？` : `${seatEntry.name} is not playing. Ask the cage to cash out ${seatEntry.amount.toLocaleString('en-US')}?`)) { cloud.notPlaying(seatEntry.id); setSeatFor(null); } }} />}
      {cashOut && <CashOutDialog seats={cashOut.seats} lang={lang} onCancel={() => setCashOut(null)} onConfirm={(r) => { const done = cashOut.onConfirm; setCashOut(null); done(r); }} />}
      <fieldset disabled={cloud.busy} style={{border:0,padding:0,margin:0}}>
      <div className="app-shell">
        <header className="app-header">
          <div className="app-header-main">
            <div className="app-title">
              <span>EVERWIN 撲克桌邊管理系統</span>
              <span className="app-title-badge">Poker Table Manager · Online</span>
            </div>
            <div className="app-subtitle">
              多桌中央牌桌時間 + 9 座位上桌計時，適用於現場牌桌經理玩家時數與買碼紀錄。雲端同步 · Live Update 自動更新。
            </div>
          </div>
          <div className="app-header-right">
            <button
              type="button"
              className="lang-toggle-btn"
              onClick={() => setLang((prev) => (prev === 'zh' ? 'en' : 'zh'))}
            >
              {langToggleLabel}
            </button>
            <div className="today-text">
              {t.today}：{todayText}
            </div>
          </div>
        </header>

        <main className="app-body">
          <section className="left-panel">
            <div className="left-top-row">
              <div className="table-selector-group">
                <span className="label-pill">{t.tableLabel}</span>
                <select
                  className="table-select"
                  value={currentTableId}
                  onChange={(e) => setCurrentTableId(Number(e.target.value))}
                >
                  {tables.map((tbl) => (
                    <option key={tbl.id} value={tbl.id}>
                      {tbl.name}
                    </option>
                  ))}
                </select>

                <div className="table-tabs">
                  {tables.map((tbl) => (
                    <button
                      key={tbl.id}
                      type="button"
                      className={
                        'table-tab ' + (tbl.id === currentTableId ? 'table-tab-active' : '')
                      }
                      onClick={() => setCurrentTableId(tbl.id)}
                    >
                      {tbl.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <TableMap tables={tables} currentId={currentTableId} onPick={setCurrentTableId} />
            {cloud.waiting.length > 0 && (
              <div className="cage-wait">
                <div className="cage-wait-title">{lang === 'zh' ? `等候入座（帳房已買入）· ${cloud.waiting.filter((w) => !w.cashout_at).length}` : `Waiting for a seat (bought in at the cage) · ${cloud.waiting.filter((w) => !w.cashout_at).length}`}</div>
                {cloud.waiting.map((w) => (
                  <div className="cage-wait-row" key={w.id}>
                    <span><b>{w.name}</b> #{w.member_no} · {w.amount.toLocaleString('en-US')}{w.hold_amount ? <span className="hold-tag">🗄 HOLD</span> : null}</span>
                    {w.cashout_at
                      ? <span className="cage-wait-out">{lang === 'zh' ? '等帳房出金' : 'Cash out at the cage'} <button type="button" className="seat-btn" onClick={() => cloud.notPlaying(w.id, true)}>{lang === 'zh' ? '復原' : 'Undo'}</button></span>
                      : <button type="button" className="seat-btn btn-xs-green" onClick={() => { setLater((l) => l.filter((x) => x !== w.id)); setSeatFor(w.id); }}>{lang === 'zh' ? '入座' : 'Seat'}</button>}
                  </div>
                ))}
              </div>
            )}

            {recentLeaves(currentTable).length > 0 && (
              <div className="undo-leave">
                <div className="undo-leave-title">{lang === 'zh' ? '最近下桌（30 分鐘內可復原）' : 'Recent leaves (undo within 30 min)'}</div>
                {recentLeaves(currentTable).map((r) => (
                  <div className="undo-leave-row" key={r.memberId + r.endTime}>
                    <span><b>{memberLabel(r.memberId)}</b> #{r.seatId} · {r.endTime.slice(11, 16)} · {r.busted ? <span className="undo-busted">Busted</span> : (r.cashOutAmount != null ? (lang === 'zh' ? '結碼 ' : 'cash-out ') + r.cashOutAmount.toLocaleString('en-US') : (lang === 'zh' ? '下桌' : 'left'))}</span>
                    <button type="button" className="seat-btn btn-xs-yellow" onClick={() => handleUndoLeave(r)}>{lang === 'zh' ? '復原' : 'Undo'}</button>
                  </div>
                ))}
              </div>
            )}

            <div className="table-clock-wrapper">
              <div className="clock-title-row">
                <div className="clock-title">{currentTable?.name ?? 'Table 1'}</div>
                <div
                  className={
                    'clock-status-text ' + (currentTable?.isRunning ? '' : 'stopped')
                  }
                >
                  {currentTable?.isRunning ? t.running : t.stopped}
                </div>
              </div>
              <div className="clock-display">{formatHMS(tableElapsed)}</div>
              <div className="clock-meta-row">
                <span>
                  {t.openedAt}：{currentTable?.openedAt ?? '-'}
                </span>
                <span>
                  {t.closedAt}：{currentTable?.closedAt ?? '-'}
                </span>
                <span>
                  {t.currentTableTime}：{formatHMS(tableElapsed)}
                </span>
              </div>

              <div className="left-info-extra">
                <div className="info-row">
                  <span className="info-label">{t.blinds}</span>
                  <select className="info-input" aria-label={t.blinds} disabled={currentTable.isRunning} value={currentTable.gameType} onChange={e=>updateTable(currentTable.id,t=>({...t,gameType:e.target.value}))}>{GAME_TYPES.map(v=><option key={v}>{v}</option>)}</select>
                  <select className="info-input" aria-label={t.blinds} disabled={currentTable.isRunning} value={currentTable.blinds} onChange={e=>handleBlindsChange(e.target.value)}>{BLINDS.map(v=><option key={v}>{v}</option>)}</select>
                  <button type="button" className="seat-btn btn-xs-yellow level-btn" onClick={()=>setLevelOpen(true)}>{t.btnChangeLevel}</button>
                </div>
              </div>

              <div className="clock-actions">
                <button
                  type="button"
                  className="btn-pill btn-green"
                  onClick={handleStartOrResume}
                >
                  {t.startOrResume}
                </button>
                <button
                  type="button"
                  className="btn-pill btn-yellow"
                  onClick={handlePause}
                >
                  {t.pause}
                </button>
                <button type="button" className="btn-pill btn-red" onClick={handleStop}>
                  {t.stop}
                </button>
              </div>

              <div className="csv-reset-row">
                <button
                  type="button"
                  className="btn-pill btn-outline"
                  onClick={handleExportCsv}
                >
                  {t.exportCsv}
                </button>
                <button
                  type="button"
                  className="btn-pill btn-outline"
                  onClick={handleResetTable}
                >
                  {t.resetTable}
                </button>
              </div>
            </div>
          </section>

          <section className="right-panel">
            <div className="seat-grid">
              {currentTable?.seats.map((seat) => {
                const activeSeconds = getSeatActiveSeconds(seat, nowMs);
                const restSeconds = getSeatRestSeconds(seat, nowMs);
                const statusLabel =
                  seat.status === 'idle'
                    ? t.statusIdle
                    : seat.status === 'seated'
                    ? t.statusSeated
                    : t.statusRest;
                const statusClass =
                  seat.status === 'idle'
                    ? 'status-idle'
                    : seat.status === 'seated'
                    ? 'status-seated'
                    : 'status-rest';

                return (
                  <div key={seat.id} className="seat-card">
                    <div className="seat-header">
                      <div>
                        <span className="seat-id">
                          {t.seat} {seat.id}
                        </span>
                      </div>
                      {seat.status !== 'idle' && <SeatPhoto memberId={seat.memberId} rest={seat.status === 'rest'} />}
                      <div className={`seat-status-tag ${seat.cashoutAsked && seat.status !== 'idle' ? 'status-asked' : statusClass}`}>{seat.cashoutAsked && seat.status !== 'idle' ? 'Cash Out Request' : statusLabel}</div>
                    </div>
                    {seat.status !== 'idle' && <SeatWho memberId={seat.memberId} />}
                    <div className="seat-timer">{formatHMS(activeSeconds)}</div>
                    <div className="seat-meta">
                      <div>
                        <div className="meta-label">{t.todayTotal}</div>
                        <div className="meta-value">{formatHMS(activeSeconds)}</div>
                      </div>
                      <div>
                        <div className="meta-label">{t.restSeconds}</div>
                        <div className="meta-value">{restSeconds}</div>
                      </div>
                      <div>
                        <div className="meta-label">{t.buyIn}</div>
                        <div className="meta-value">{seat.buyInAmount}</div>
                      </div>
                    </div>
                    {seat.status === 'idle' ? (
                      <div className="seat-open-text">{lang === 'zh' ? '空位 · 由帳房買入名單入座' : 'Open · seat players from the cage list'}</div>
                    ) : (<>
                      <div className="seat-actions-row">
                        <div className="seat-actions">
                          {seat.cashoutAsked ? null : seat.status === 'rest'
                            ? <button type="button" className="seat-btn btn-xs-green" onClick={() => seatUp(seat.id)}>{lang === 'zh' ? '回座' : 'Back'}</button>
                            : <button type="button" className="seat-btn btn-xs-yellow" onClick={() => handleRest(seat.id)}>{t.btnRest}</button>}
                          <button type="button" className={'seat-mini' + (seat.cashoutAsked ? ' asked' : '')} onClick={() => handleAskCashOut(seat.id)}>
                            {seat.cashoutAsked ? (lang === 'zh' ? '取消 Cash Out Request' : 'Cancel Cash Out Request') : 'Cash Out Request'}
                          </button>
                        </div>
                      </div>
                      <div className="seat-mini-row">
                        <button type="button" className="seat-mini" onClick={() => handleChangeSeat(seat.id)}>
                          ⇄ {t.btnChangeSeat}
                        </button>
                        <button type="button" className="seat-mini hold" title={lang === 'zh' ? '客人暫時離桌：籌碼交帳房暫存，回來時從等候名單入座' : 'Stands up for a while: chips on hold at the cage; seat him again from the waiting list'} onClick={() => handleHold(seat.id)}>
                          🗄 {lang === 'zh' ? '暫存離桌 Hold' : 'Hold chips'}
                        </button>
                        <button type="button" className="seat-mini" title={lang === 'zh' ? '只用在客人沒到帳房結帳就離開' : 'Only when the player left without cashing out at the cage'} onClick={() => handleLeave(seat.id)}>
                          {lang === 'zh' ? '離桌（未經帳房）' : 'Left (no cage)'}
                        </button>
                      </div>
                    </>)}
                  </div>
                );
              })}
            </div>
            <div className="seat-open-text" style={{ marginTop: 10 }}>{lang === 'zh' ? '買入、加碼、結出都在帳房處理；帳房結出時自動離桌。' : 'Buy-in, add-on and cash-out are done at the cage; a cage cash-out frees the seat.'}</div>
          </section>
        </main>
        <Queue seated={seatedNames} />
      </div>
      </fieldset>
    </div>
  );
};

export default App;

// Member photo on an occupied seat card, so staff can match the face to the seat.
function SeatPhoto(props: { memberId: string; rest: boolean }) {
  const m = /\((?:EV-?)?(\d{6})\)\s*$/i.exec(props.memberId) || /^(?:EV-?)?(\d{6})$/i.exec(props.memberId.trim());
  const no = m ? 'EV-' + m[1] : '';
  const [src, setSrc] = React.useState<string | null>(null);
  React.useEffect(() => { let live = true; setSrc(null); if (no) memberPhoto(no).then((p) => { if (live) setSrc(p); }); return () => { live = false; }; }, [no]);
  if (!src) return null;
  return <img className={'seat-photo' + (props.rest ? ' rest' : '')} src={src} alt="" />;
}

// Nickname and member number on an occupied seat card.
function SeatWho(props: { memberId: string }) {
  const no = memberNoOfRef(props.memberId);
  const [name, setName] = React.useState(() => memberNameNow(props.memberId));
  React.useEffect(() => { let live = true; setName(memberNameNow(props.memberId)); memberName(props.memberId).then((n) => { if (live && n) setName(n); }); return () => { live = false; }; }, [props.memberId]);
  if (!no) return <div className="seat-who"><span className="seat-who-name">{props.memberId.trim() || '-'}</span></div>;
  return <div className="seat-who"><span className="seat-who-name">{name || '…'}</span><span className="seat-who-no">{no}</span></div>;
}
