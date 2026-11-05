"use client";

import { useMemo, useState } from "react";
import type { ShiftSlot } from "@/lib/shiftSlots";
import { formatShiftTimeRange } from "@/lib/shiftSlots";
import type { ShiftRequest } from "@/lib/shiftRequests";
import type { OrganizationPosition } from "@/lib/managerOrganizations";

export type QuickEntryDraft = ShiftSlot & { isEmployeeGenerated?: boolean };
const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
const fieldClass = "h-11 w-full min-w-0 rounded-md border border-black/15 bg-white px-2 text-sm disabled:bg-[#f7f8fb] disabled:text-[#717182]";

export function EmployeeShiftQuickEntry({
  month, today, slots, requests, drafts, positions, allowCustom, loading,
  onMonthChange, onChange, onWithdraw,
}: {
  month: Date;
  today: string;
  slots: ShiftSlot[];
  requests: ShiftRequest[];
  drafts: QuickEntryDraft[];
  positions: OrganizationPosition[];
  allowCustom: boolean;
  loading: boolean;
  onMonthChange: (offset: number) => void;
  onChange: (drafts: QuickEntryDraft[]) => void;
  onWithdraw: (request: ShiftRequest) => void;
}) {
  const [period, setPeriod] = useState<"first" | "second" | "all">(Number(today.slice(-2)) <= 15 ? "first" : "second");
  const [showPast, setShowPast] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);
  const patterns = useMemo(() => {
    const unique = new Map<string, Pick<ShiftSlot, "startTime" | "endTime" | "positionId" | "positionName">>();
    [...slots, ...requests, ...drafts].forEach((slot) => {
      if (!slot.startTime || !slot.endTime) return;
      unique.set(JSON.stringify([slot.startTime, slot.endTime, slot.positionId]), {
        startTime: slot.startTime, endTime: slot.endTime,
        positionId: slot.positionId, positionName: slot.positionName,
      });
    });
    return [...unique.entries()].sort((a, b) => a[1].startTime.localeCompare(b[1].startTime));
  }, [slots, requests, drafts]);
  const days = Array.from({ length: new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate() }, (_, i) => {
    const day = i + 1;
    return {
      day,
      date: `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      weekday: new Date(month.getFullYear(), month.getMonth(), day).getDay(),
    };
  }).filter(({ day, date }) => (showPast || date >= today) && (period === "all" || (period === "first" ? day <= 15 : day >= 16)));

  function emptyDraft(date: string): QuickEntryDraft {
    return {
      id: `quick-entry:${date}:${crypto.randomUUID()}`, date,
      startTime: "", endTime: "",
      positionId: positions.length === 1 ? positions[0].id : "",
      positionName: positions.length === 1 ? positions[0].name : "",
      capacity: 1, requestCount: 0, approvedCount: 0,
      employeeGenerated: true, isEmployeeGenerated: true,
    };
  }

  function updateDraft(date: string, current: QuickEntryDraft | undefined, patch: Partial<QuickEntryDraft>) {
    const updated = { ...(current ?? emptyDraft(date)), ...patch };
    const matchingSlot = slots.find((slot) => slot.date === date && slot.startTime === updated.startTime && slot.endTime === updated.endTime && slot.positionId === updated.positionId);
    if (updated.startTime && updated.endTime && (drafts.some((draft) => draft !== current && draft.date === date && draft.startTime === updated.startTime && draft.endTime === updated.endTime && draft.positionId === updated.positionId) || requests.some((request) => request.date === date && request.startTime === updated.startTime && request.endTime === updated.endTime && request.positionId === updated.positionId))) {
      setEntryError(`${Number(date.slice(5, 7))}/${Number(date.slice(-2))}の同じ日時・ポジションのシフトは入力済み、または送信済みです。`);
      return;
    }
    setEntryError(null);
    const next = matchingSlot ? { ...matchingSlot, isEmployeeGenerated: false } : {
      ...updated,
      id: updated.id.startsWith("quick-entry:") ? updated.id : `quick-entry:${date}:${crypto.randomUUID()}`,
      employeeGenerated: true, isEmployeeGenerated: true,
    };
    onChange(current ? drafts.map((draft) => draft.id === current.id ? next : draft) : [...drafts, next]);
  }

  return (
    <section className="min-w-0 space-y-4" aria-label="日付ごとのシフト入力">
      <div className="rounded-lg border border-black/10 bg-white p-3 sm:p-4">
        <div className="flex items-center justify-between gap-2">
          <button type="button" aria-label="前の月へ" disabled={loading} onClick={() => onMonthChange(-1)} className="h-11 w-11 rounded-md border border-black/10 disabled:opacity-40">‹</button>
          <h2 className="font-semibold">{month.getFullYear()}年{month.getMonth() + 1}月</h2>
          <button type="button" aria-label="次の月へ" disabled={loading} onClick={() => onMonthChange(1)} className="h-11 w-11 rounded-md border border-black/10 disabled:opacity-40">›</button>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-1 rounded-lg bg-[#f1f3f7] p-1">
          {([["all", "1か月"], ["first", "前半 1〜15日"], ["second", "後半 16日〜"]] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)} className={`min-h-10 rounded-md text-xs font-semibold sm:text-sm ${period === value ? "bg-white shadow-sm" : "text-[#717182]"}`}>{label}</button>
          ))}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-[#717182]">{allowCustom ? "働ける日の時間を入力するか、勤務パターンを選んでください。" : "働ける日の募集パターンを選んでください。"} 空欄の日は送信されません。</p>
        <p className="mt-1 text-xs text-[#717182]">終了が開始より早い場合は翌日扱いです。</p>
        <label className="mt-3 inline-flex min-h-9 items-center gap-2 text-xs text-[#596074]"><input type="checkbox" checked={showPast} onChange={(event) => setShowPast(event.target.checked)} />受付終了の日付も表示</label>
      </div>

      {entryError && <p role="alert" className="sticky top-2 z-10 rounded-md border border-[#ffb3b3] bg-[#fff1f1] p-3 text-sm text-[#b00020]">{entryError}</p>}
      {!loading && days.length === 0 && <p className="rounded-lg border border-black/10 bg-white p-4 text-sm text-[#717182]">この期間に入力できる日付はありません。期間または月を切り替えてください。</p>}
      {loading ? <p role="status" className="p-4 text-sm text-[#717182]">シフト情報を読み込んでいます</p> : days.map(({ day, date, weekday }) => {
        const dayDrafts = drafts.filter((draft) => draft.date === date);
        const dayRequests = requests.filter((request) => request.date === date);
        const past = date < today;
        const availablePatterns = patterns.filter(([, pattern]) => allowCustom || slots.some((slot) => slot.date === date && slot.startTime === pattern.startTime && slot.endTime === pattern.endTime && slot.positionId === pattern.positionId));
        return (
          <div key={date} className={`min-w-0 rounded-lg border p-3 sm:p-4 ${past ? "border-black/5 bg-[#f7f8fb]" : dayDrafts.length ? "border-[#bfdbfe] bg-[#f8fbff]" : "border-black/10 bg-white"}`}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className={`text-sm font-semibold ${weekday === 0 ? "text-[#c24141]" : weekday === 6 ? "text-[#1d4ed8]" : ""}`}>{month.getMonth() + 1}/{day}（{weekdays[weekday]}）</h3>
              <span className="text-xs text-[#717182]">{past ? "受付終了" : dayDrafts.length ? `入力中 ${dayDrafts.length}件` : "未入力"}</span>
            </div>
            {dayRequests.map((request) => (
              <div key={request.id} className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md bg-[#eef0f4] px-3 py-2 text-xs text-[#475569]">
                <span>{formatShiftTimeRange(request.startTime, request.endTime)} {request.positionName} · {request.status === "承認済" ? "確定済み" : "送信済み"}</span>
                {!past && request.status !== "承認済" && <button type="button" onClick={() => onWithdraw(request)} className="min-h-9 px-2 underline">撤回</button>}
              </div>
            ))}
            {!past && (dayDrafts.length ? dayDrafts : [undefined]).map((draft, index) => (
              <div key={`${date}-${index}`} className={`mt-3 grid min-w-0 grid-cols-2 items-end gap-2 ${allowCustom ? "sm:grid-cols-4" : "sm:grid-cols-[minmax(0,1fr)_auto]"}`}>
                <label className="col-span-2 grid min-w-0 gap-1 text-xs text-[#596074] sm:col-span-2">
                  {allowCustom ? "勤務パターン" : "募集パターン"}
                  <select aria-label={`${month.getMonth() + 1}/${day} パターン ${index + 1}`} value="" onChange={(event) => {
                    const pattern = availablePatterns.find(([key]) => key === event.target.value)?.[1];
                    if (pattern) updateDraft(date, draft, pattern);
                  }} className={fieldClass}>
                    <option value="">{draft?.startTime && draft?.endTime ? `${formatShiftTimeRange(draft.startTime, draft.endTime)} ${draft.positionName}` : availablePatterns.length ? "パターンから選ぶ" : "勤務パターンなし"}</option>
                    {availablePatterns.map(([key, pattern]) => <option key={key} value={key}>{formatShiftTimeRange(pattern.startTime, pattern.endTime)} {pattern.positionName}</option>)}
                  </select>
                </label>
                {allowCustom && <>
                  <label className="grid min-w-0 gap-1 text-xs text-[#596074]">開始<input type="time" aria-label={`${month.getMonth() + 1}/${day} 開始 ${index + 1}`} value={draft?.startTime ?? ""} onChange={(event) => updateDraft(date, draft, { startTime: event.target.value })} className={fieldClass} /></label>
                  <label className="grid min-w-0 gap-1 text-xs text-[#596074]">終了<input type="time" aria-label={`${month.getMonth() + 1}/${day} 終了 ${index + 1}`} value={draft?.endTime ?? ""} onChange={(event) => updateDraft(date, draft, { endTime: event.target.value })} className={fieldClass} /></label>
                  {positions.length > 1 && <label className="col-span-2 grid min-w-0 gap-1 text-xs text-[#596074]">ポジション<select aria-label={`${month.getMonth() + 1}/${day} ポジション ${index + 1}`} value={draft?.positionId ?? ""} onChange={(event) => {
                    const position = positions.find((item) => item.id === event.target.value);
                    updateDraft(date, draft, { positionId: position?.id ?? "", positionName: position?.name ?? "" });
                  }} className={fieldClass}><option value="">選択してください</option>{positions.map((position) => <option key={position.id} value={position.id}>{position.name}</option>)}</select></label>}
                </>}
                {draft && <button type="button" aria-label={`${month.getMonth() + 1}/${day} 入力 ${index + 1} をクリア`} onClick={() => { setEntryError(null); onChange(drafts.filter((item) => item.id !== draft.id)); }} className="col-span-2 min-h-10 justify-self-end rounded-md border border-black/10 bg-white px-3 text-xs text-[#596074]">クリア</button>}
              </div>
            ))}
            {!past && dayDrafts.length > 0 && <button type="button" onClick={() => onChange([...drafts, emptyDraft(date)])} className="mt-3 min-h-10 text-xs font-semibold text-[#1d4ed8]">＋ 同じ日にもう1件</button>}
            {!past && !allowCustom && availablePatterns.length === 0 && <p className="mt-2 text-xs text-[#717182]">この日の募集枠はありません。</p>}
          </div>
        );
      })}
    </section>
  );
}
