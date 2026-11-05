"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import {
  subscribeEmployees,
  type EmployeeProfile,
} from "@/lib/people";
import { useManagerOrganizationAccess } from "@/lib/useManagerOrganizationAccess";
import {
  clearShiftRequestActuals,
  getShiftRequestPositionLabel,
  subscribeShiftRequestsByMonth,
  updateShiftRequestActuals,
  type ShiftRequest,
} from "@/lib/shiftRequests";
import {
  formatShiftTimeRange,
  subscribeShiftSlotsByMonth,
  type ShiftSlot,
} from "@/lib/shiftSlots";
import {
  calculateShiftPayroll,
  calculateShiftWorkMinutes,
  defaultPayrollSettings,
  formatCurrency,
  sumShiftPay,
  subscribePayrollSettings,
  type PayrollSettings,
} from "@/lib/payroll";
import {
  BackHeader,
  Card,
  SearchIcon,
} from "../../_components/shift-ui";

const weekdays = ["日", "月", "火", "水", "木", "金", "土"];

function getMonthValue(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0")].join("-");
}

function getMonthOptions(baseDate = new Date()) {
  const months: string[] = [];
  const base = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);

  for (let offset = -12; offset <= 6; offset += 1) {
    const date = new Date(base.getFullYear(), base.getMonth() + offset, 1);
    months.push(getMonthValue(date));
  }

  return months;
}

function formatMonthLabel(month: string) {
  const [year, monthNumber] = month.split("-");
  return `${year}年${Number(monthNumber)}月`;
}
type ActualShiftForm = {
  actualStartTime: string;
  actualEndTime: string;
  actualPay: string;
  actualMemo: string;
};

function formatDateLabel(date: string) {
  const parsedDate = new Date(`${date}T00:00:00`);
  const month = parsedDate.getMonth() + 1;
  const day = parsedDate.getDate();
  const weekday = weekdays[parsedDate.getDay()];

  return `${month}月${day}日（${weekday}）`;
}

function formatSubmittedDate(date: string) {
  if (!date) return "-";
  const parsedDate = new Date(`${date}T00:00:00`);

  return `${parsedDate.getFullYear()}/${parsedDate.getMonth() + 1}/${parsedDate.getDate()}`;
}

function sortRequestsDescending(requests: ShiftRequest[]) {
  return [...requests].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.startTime.localeCompare(a.startTime);
  });
}

function parseTimeToMinutes(time: string) {
  const [hour, minute] = time.split(":").map(Number);

  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;

  return hour * 60 + minute;
}


function getRequestEndAt(request: ShiftRequest) {
  const endAt = new Date(`${request.date}T${request.endTime}:00`);

  if (parseTimeToMinutes(request.endTime) <= parseTimeToMinutes(request.startTime)) {
    endAt.setDate(endAt.getDate() + 1);
  }

  return endAt;
}

function isRequestCompleted(request: ShiftRequest) {
  const endAt = getRequestEndAt(request);

  return !Number.isNaN(endAt.getTime()) && endAt <= new Date();
}

function getStatusBadgeClass(status: ShiftRequest["status"]) {
  return status === "承認済"
    ? "bg-[#dcfce7] text-[#15803d]"
    : "bg-[#dbeafe] text-[#1d4ed8]";
}

function formatWorkHours(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;

  return `${hours}時間${remainingMinutes}分`;
}

function AdminEmployeeListContent() {
  const {
    organizationId,
    organizationQuery,
    organization: currentOrganization,
    isCheckingOrganization,
  } = useManagerOrganizationAccess();
  const [registeredEmployees, setRegisteredEmployees] = useState<EmployeeProfile[]>([]);
  const [requests, setRequests] = useState<ShiftRequest[]>([]);
  const [shiftSlots, setShiftSlots] = useState<ShiftSlot[]>([]);
  const [payrollSettings, setPayrollSettings] = useState<PayrollSettings>(
    defaultPayrollSettings,
  );
  const [selectedEmployeeId, setSelectedEmployeeId] = useState("");
  const [selectedMonth, setSelectedMonth] = useState(() => getMonthValue());
  const [requestView, setRequestView] = useState<"upcoming" | "completed">("upcoming");
  const [searchQuery, setSearchQuery] = useState("");
  const [isEmployeesLoading, setIsEmployeesLoading] = useState(true);
  const [isRequestsLoading, setIsRequestsLoading] = useState(true);
  const [isShiftSlotsLoading, setIsShiftSlotsLoading] = useState(true);
  const [isPayrollLoading, setIsPayrollLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [editingActualRequest, setEditingActualRequest] = useState<ShiftRequest | null>(null);
  const [actualForm, setActualForm] = useState<ActualShiftForm>({
    actualStartTime: "",
    actualEndTime: "",
    actualPay: "",
    actualMemo: "",
  });
  const [isActualPayTouched, setIsActualPayTouched] = useState(false);
  const [isSavingActual, setIsSavingActual] = useState(false);
  const [actualErrorMessage, setActualErrorMessage] = useState<string | null>(null);
  const isLoading =
    isEmployeesLoading || isRequestsLoading || isShiftSlotsLoading || isPayrollLoading;
  const monthOptions = useMemo(() => getMonthOptions(), []);

  useEffect(() => {
    if (!currentOrganization) return;

    const unsubscribeEmployees = subscribeEmployees(
      (employees) => {
        setRegisteredEmployees(employees);
        setSelectedEmployeeId((currentId) => {
          if (employees.some((employee) => employee.employeeId === currentId)) {
            return currentId;
          }

          return employees[0]?.employeeId ?? "";
        });
        setIsEmployeesLoading(false);
        setErrorMessage(null);
      },
      (error) => {
        console.error(error);
        setIsEmployeesLoading(false);
        setErrorMessage("従業員一覧の読み込みに失敗しました。");
      },
      organizationId,
    );
    const unsubscribePayroll = subscribePayrollSettings(
      (settings) => {
        setPayrollSettings(settings);
        setIsPayrollLoading(false);
      },
      (error) => {
        console.error(error);
        setIsPayrollLoading(false);
        setErrorMessage("給与設定の読み込みに失敗しました。");
      },
      organizationId,
    );

    return () => {
      unsubscribeEmployees();
      unsubscribePayroll();
    };
  }, [currentOrganization, organizationId]);

  useEffect(() => {
    if (!currentOrganization) return;

    const unsubscribeShiftSlots = subscribeShiftSlotsByMonth(
      selectedMonth,
      (nextShiftSlots) => {
        setShiftSlots(nextShiftSlots);
        setIsShiftSlotsLoading(false);
      },
      (error) => {
        console.error(error);
        setIsShiftSlotsLoading(false);
        setErrorMessage("シフト枠の読み込みに失敗しました。");
      },
      organizationId,
    );

    return () => {
      unsubscribeShiftSlots();
    };
  }, [currentOrganization, organizationId, selectedMonth]);

  useEffect(() => {
    if (!currentOrganization) return;

    const unsubscribeRequests = subscribeShiftRequestsByMonth(
      selectedMonth,
      (nextRequests) => {
        setRequests(nextRequests.filter((request) => request.employeeId === selectedEmployeeId));
        setIsRequestsLoading(false);
      },
      (error) => {
        console.error(error);
        setIsRequestsLoading(false);
        setErrorMessage("シフト希望の読み込みに失敗しました。");
      },
      organizationId,
    );

    return () => {
      unsubscribeRequests();
    };
  }, [currentOrganization, organizationId, selectedEmployeeId, selectedMonth]);
  const slotPositionNameById = useMemo(() => {
    return shiftSlots.reduce<Record<string, string>>((namesById, slot) => {
      namesById[slot.id] = slot.positionName;
      return namesById;
    }, {});
  }, [shiftSlots]);

  const filteredEmployees = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    if (!normalizedQuery) return registeredEmployees;

    return registeredEmployees.filter((employee) => {
      return (
        employee.name.toLowerCase().includes(normalizedQuery) ||
        employee.email.toLowerCase().includes(normalizedQuery) ||
        employee.employeeId.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [registeredEmployees, searchQuery]);
  const selectedEmployee =
    registeredEmployees.find((employee) => employee.employeeId === selectedEmployeeId) ??
    null;
  const allSelectedRequests = useMemo(() => sortRequestsDescending(requests), [requests]);
  const selectedRequests = useMemo(
    () =>
      allSelectedRequests.filter((request) =>
        requestView === "completed"
          ? isRequestCompleted(request)
          : !isRequestCompleted(request),
      ),
    [allSelectedRequests, requestView],
  );
  const approvedSelectedRequests = useMemo(
    () => selectedRequests.filter((request) => request.status === "承認済"),
    [selectedRequests],
  );
  const totalWorkMinutes = approvedSelectedRequests.reduce(
    (total, request) => total + calculateShiftWorkMinutes(request),
    0,
  );
  const totalPay = useMemo(
    () => sumShiftPay(approvedSelectedRequests, payrollSettings),
    [approvedSelectedRequests, payrollSettings],
  );
  const editingActualPayroll = editingActualRequest
    ? calculateShiftPayroll(
        {
          ...editingActualRequest,
          actualStartTime: actualForm.actualStartTime,
          actualEndTime: actualForm.actualEndTime,
          actualPay: actualForm.actualPay.trim()
            ? Number(actualForm.actualPay)
            : null,
        },
        payrollSettings,
      )
    : null;
  const isEditingActualPayChanged = editingActualPayroll
    ? editingActualPayroll.totalPay !== editingActualPayroll.scheduledPay
    : false;
  const isEditingActualTimeChanged = editingActualRequest
    ? actualForm.actualStartTime !== editingActualRequest.startTime ||
      actualForm.actualEndTime !== editingActualRequest.endTime
    : false;

  function closeActualModal() {
    if (isSavingActual) return;

    setEditingActualRequest(null);
    setActualErrorMessage(null);
  }

  function openActualModal(request: ShiftRequest) {
    const payroll = calculateShiftPayroll(request, payrollSettings);

    setEditingActualRequest(request);
    setActualForm({
      actualStartTime: request.actualStartTime || request.startTime,
      actualEndTime: request.actualEndTime || request.endTime,
      actualPay: payroll.isPayCalculated ? String(request.actualPay ?? payroll.calculatedPay) : "",
      actualMemo: request.actualMemo,
    });
    setIsActualPayTouched(false);
    setActualErrorMessage(null);
  }

  function updateActualTime(field: "actualStartTime" | "actualEndTime", value: string) {
    setActualForm((currentForm) => {
      const nextForm = { ...currentForm, [field]: value };

      if (!editingActualRequest || isActualPayTouched) return nextForm;

      const payroll = calculateShiftPayroll(
        {
          ...editingActualRequest,
          actualStartTime: nextForm.actualStartTime,
          actualEndTime: nextForm.actualEndTime,
          actualPay: null,
        },
        payrollSettings,
      );

      return {
        ...nextForm,
        actualPay: payroll.isPayCalculated ? String(payroll.calculatedPay) : "",
      };
    });
  }

  async function saveActuals() {
    if (!editingActualRequest) return;

    const actualPay = editingActualPayroll?.isPayCalculated && actualForm.actualPay.trim()
      ? Number(actualForm.actualPay)
      : null;

    if (actualPay !== null && (!Number.isFinite(actualPay) || actualPay < 0)) {
      setActualErrorMessage("実給与は0以上の数値で入力してください。");
      return;
    }

    setIsSavingActual(true);
    setActualErrorMessage(null);

    try {
      await updateShiftRequestActuals(
        editingActualRequest.id,
        {
          actualStartTime: actualForm.actualStartTime,
          actualEndTime: actualForm.actualEndTime,
          actualPay,
          actualMemo: actualForm.actualMemo,
        },
        organizationId,
      );
      setEditingActualRequest(null);
    } catch (error) {
      console.error(error);
      setActualErrorMessage("実績の保存に失敗しました。");
    } finally {
      setIsSavingActual(false);
    }
  }

  async function clearActuals() {
    if (!editingActualRequest) return;

    setIsSavingActual(true);
    setActualErrorMessage(null);

    try {
      await clearShiftRequestActuals(editingActualRequest.id, organizationId);
      setEditingActualRequest(null);
    } catch (error) {
      console.error(error);
      setActualErrorMessage("実績補正の解除に失敗しました。");
    } finally {
      setIsSavingActual(false);
    }
  }
  if (isCheckingOrganization || !currentOrganization) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f4f7fa] text-[#717182]">
        <p>管理できる組織を確認しています</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#f4f7fa] text-[#030213]">
      <BackHeader backHref={`/admin${organizationQuery}`} />

      <div className="mx-auto grid max-w-[1248px] gap-6 px-4 py-8 sm:px-6 lg:grid-cols-2 lg:px-0">
        <Card className="min-h-[252px] p-6">
          <h1 className="text-xl font-semibold">従業員シフト表</h1>
          <p className="mt-1 text-sm text-[#717182]">
            {currentOrganization.name}
            {currentOrganization.department
              ? ` ${currentOrganization.department}`
              : ""}（{registeredEmployees.length}名）
          </p>

          <div className="relative mt-5">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#717182]" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="従業員名・IDで検索..."
              className="h-10 w-full rounded-md border border-black/10 bg-white pl-10 pr-3 text-sm shadow-sm outline-none placeholder:text-[#717182]"
            />
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <label className="block text-sm font-semibold text-[#475569]">
              表示月
              <select
                value={selectedMonth}
                onChange={(event) => {
                  setIsShiftSlotsLoading(true);
                  setIsRequestsLoading(true);
                  setSelectedMonth(event.target.value);
                }}
                className="mt-2 h-10 w-full rounded-md border border-black/10 bg-white px-3 text-sm font-normal text-[#030213] shadow-sm outline-none"
              >
                {monthOptions.map((month) => (
                  <option key={month} value={month}>
                    {formatMonthLabel(month)}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-sm font-semibold text-[#475569] md:hidden">
              従業員
              <select
                value={selectedEmployeeId}
                onChange={(event) => {
                  setIsRequestsLoading(true);
                  setSelectedEmployeeId(event.target.value);
                }}
                disabled={isEmployeesLoading || filteredEmployees.length === 0}
                className="mt-2 h-10 w-full rounded-md border border-black/10 bg-white px-3 text-sm font-normal text-[#030213] shadow-sm outline-none disabled:bg-[#f1f5f9]"
              >
                {filteredEmployees.map((employee) => (
                  <option key={employee.employeeId} value={employee.employeeId}>
                    {employee.name}（{employee.employeeId}）
                  </option>
                ))}
              </select>
            </label>
          </div>
          {errorMessage && (
            <div className="mt-5 rounded-md border border-[#ffb3b3] bg-[#fff1f1] px-4 py-3 text-sm text-[#b00020]">
              {errorMessage}
            </div>
          )}

          <div className="mt-6 hidden space-y-3 md:block">
            {isEmployeesLoading ? (
              <div className="flex min-h-32 items-center justify-center text-center text-[#717182]">
                <p>従業員を読み込んでいます</p>
              </div>
            ) : filteredEmployees.length === 0 ? (
              <div className="flex min-h-32 items-center justify-center text-center text-[#717182]">
                <p>従業員が見つかりません</p>
              </div>
            ) : (
              filteredEmployees.map((employee) => {
                const selected = employee.employeeId === selectedEmployee?.employeeId;

                return (
                  <button
                    key={employee.employeeId}
                    type="button"
                    onClick={() => {
                      setIsRequestsLoading(true);
                      setSelectedEmployeeId(employee.employeeId);
                    }}
                    className={[
                      "w-full rounded-lg border p-4 text-left transition",
                      selected
                        ? "border-[#030213] bg-[#030213] text-white"
                        : "border-black/10 bg-white hover:bg-[#f7f8fb]",
                    ].join(" ")}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-semibold">{employee.name}</p>
                        <p
                          className={[
                            "mt-2 text-sm",
                            selected ? "text-white" : "text-[#475569]",
                          ].join(" ")}
                        >
                          {employee.email}
                          <span className="ml-5">{employee.employmentType}</span>
                        </p>
                      </div>
                      <span
                        className={[
                          "rounded-md px-2 py-1 font-mono text-xs font-semibold",
                          selected ? "bg-white/15 text-white" : "bg-[#eef2ff] text-[#1d4ed8]",
                        ].join(" ")}
                      >
                        {employee.employeeId}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        <Card className="min-h-[252px] p-6">
          {selectedEmployee ? (
            <>
              <h2 className="text-xl font-semibold">
                {selectedEmployee.name}のシフト希望
              </h2>
              <p className="mt-1 text-sm text-[#717182]">
                従業員が希望したシフト一覧
              </p>

              <div className="mt-8">
                <p className="text-sm text-[#717182]">従業員情報</p>
                <p className="mt-2 font-semibold">{selectedEmployee.name}</p>
                <p className="mt-1 text-sm text-[#475569]">
                  {selectedEmployee.email}
                  <span className="ml-5">{selectedEmployee.employmentType}</span>
                  <span className="ml-5 font-mono">{selectedEmployee.employeeId}</span>
                </p>
              </div>

              <div className="my-6 h-px bg-black/10" />

              <section className="grid gap-4 sm:grid-cols-3">
                <div className="rounded-lg bg-[#eaf3ff] p-5 text-center">
                  <p className="text-2xl font-semibold text-[#1763ff]">
                    {selectedRequests.length}
                  </p>
                  <p className="mt-1 text-sm text-[#1763ff]">希望件数</p>
                </div>
                <div className="rounded-lg bg-[#eafbf0] p-5 text-center">
                  <p className="text-2xl font-semibold text-[#00a63e]">
                    {formatWorkHours(totalWorkMinutes)}
                  </p>
                  <p className="mt-1 text-sm text-[#00a63e]">承認済み合計時間</p>
                </div>
                <div className="rounded-lg bg-[#fff7ed] p-5 text-center">
                  <p className="text-2xl font-semibold text-[#c2410c]">
                    {formatCurrency(totalPay, selectedEmployee.payrollMode !== "disabled")}
                  </p>
                  <p className="mt-1 text-sm text-[#c2410c]">承認済み給与合計</p>
                </div>
              </section>

              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-[#717182]">シフト希望一覧</p>
                <div className="inline-flex rounded-md border border-black/10 bg-white p-1 shadow-sm">
                  <button
                    type="button"
                    onClick={() => setRequestView("upcoming")}
                    className={[
                      "h-8 rounded px-3 text-xs font-semibold transition",
                      requestView === "upcoming"
                        ? "bg-[#030213] text-white"
                        : "text-[#475569] hover:bg-[#f7f8fb]",
                    ].join(" ")}
                  >
                    勤務予定
                  </button>
                  <button
                    type="button"
                    onClick={() => setRequestView("completed")}
                    className={[
                      "h-8 rounded px-3 text-xs font-semibold transition",
                      requestView === "completed"
                        ? "bg-[#030213] text-white"
                        : "text-[#475569] hover:bg-[#f7f8fb]",
                    ].join(" ")}
                  >
                    勤務済み
                  </button>
                </div>
              </div>

              {isLoading ? (
                <div className="flex min-h-28 items-center justify-center text-center text-[#717182]">
                  <p>読み込んでいます</p>
                </div>
              ) : selectedRequests.length === 0 ? (
                <div className="flex min-h-28 items-center justify-center text-center text-[#717182]">
                  <p>{requestView === "upcoming" ? "勤務予定のシフト希望はありません" : "勤務済みのシフト希望はありません"}</p>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  {selectedRequests.map((request) => {
                    const payroll =
                      request.status === "承認済"
                        ? calculateShiftPayroll(request, payrollSettings)
                        : null;
                    const positionLabel = getShiftRequestPositionLabel({
                      positionName:
                        request.positionName || slotPositionNameById[request.slotId] || "",
                    });
                    const canEditActuals = requestView === "completed" && request.status === "承認済";
                    const hasActualTime = payroll?.usesActualTime ?? false;
                    const hasActualPay = payroll
                      ? payroll.totalPay !== payroll.scheduledPay
                      : false;

                    return (
                      <div key={request.id} className="rounded-lg bg-[#f7f8fb] p-4">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div className="min-w-0">
                            <p className="font-semibold">
                              {formatDateLabel(request.date)}
                            </p>
                            <p className="mt-1 truncate text-sm font-semibold text-[#1d4ed8]">
                              {positionLabel}
                            </p>
                            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[#475569]">
                              {hasActualTime ? (
                                <>
                                  <span className="text-[#94a3b8] line-through">
                                    {formatShiftTimeRange(
                                      request.startTime,
                                      request.endTime,
                                    )}
                                  </span>
                                  <span className="font-semibold text-[#030213]">
                                    {formatShiftTimeRange(
                                      request.actualStartTime,
                                      request.actualEndTime,
                                    )}
                                  </span>
                                </>
                              ) : (
                                <span>
                                  {formatShiftTimeRange(
                                    request.startTime,
                                    request.endTime,
                                  )}
                                </span>
                              )}
                              {(request.employeeGenerated || !request.slotId) && (
                                <span className="rounded-md bg-[#fff7ed] px-2 py-0.5 text-xs font-semibold text-[#c2410c]">
                                  従業員追加枠
                                </span>
                              )}
                            </p>
                            <p className="mt-2 text-xs text-[#717182]">
                              提出: {formatSubmittedDate(request.submittedDate)}
                            </p>
                          </div>
                          <div className="shrink-0 text-left sm:text-right">
                            {payroll ? (
                              <div>
                                {hasActualPay && (
                                  <p className="text-xs font-semibold text-[#94a3b8] line-through">
                                    {formatCurrency(payroll.scheduledPay)}
                                  </p>
                                )}
                                <p className="text-sm font-semibold text-[#00a63e]">
                                  {formatCurrency(payroll.totalPay, payroll.isPayCalculated)}
                                </p>
                              </div>
                            ) : (
                              <p className="text-xs font-semibold text-[#717182]">
                                {selectedEmployee.payrollMode === "disabled" ? "給与未設定" : "承認後に給与計算"}
                              </p>
                            )}
                            <span
                              className={[
                                "mt-2 inline-flex rounded-md px-2.5 py-1 text-xs font-semibold",
                                getStatusBadgeClass(request.status),
                              ].join(" ")}
                            >
                              {request.status}
                            </span>
                            {canEditActuals && (
                              <button
                                type="button"
                                onClick={() => openActualModal(request)}
                                className="mt-2 block rounded-md border border-black/10 bg-white px-3 py-1.5 text-xs font-semibold text-[#030213] shadow-sm transition hover:bg-[#f7f8fb] sm:ml-auto"
                              >
                                編集
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="flex min-h-[204px] items-center justify-center text-center text-[#717182]">
              <p>従業員を登録すると、ここにシフト希望が表示されます</p>
            </div>
          )}
        </Card>
      </div>
      {editingActualRequest && editingActualPayroll && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 px-4 py-6 sm:items-center">
          <div className="max-h-[calc(100vh-48px)] w-full max-w-[560px] overflow-y-auto rounded-lg bg-white p-5 shadow-xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-lg font-semibold">実績給与の編集</h3>
                <p className="mt-1 text-sm text-[#717182]">
                  {formatDateLabel(editingActualRequest.date)} / {getShiftRequestPositionLabel({
                    positionName:
                      editingActualRequest.positionName ||
                      slotPositionNameById[editingActualRequest.slotId] ||
                      "",
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={closeActualModal}
                className="rounded-md px-2 py-1 text-sm font-semibold text-[#717182] transition hover:bg-[#f7f8fb]"
              >
                閉じる
              </button>
            </div>

            <div className="mt-5 rounded-md bg-[#f7f8fb] px-4 py-3 text-sm text-[#475569]">
              <p>
                元の時間: {formatShiftTimeRange(editingActualRequest.startTime, editingActualRequest.endTime)}
              </p>
              <p className="mt-1">
                元の給与: {formatCurrency(editingActualPayroll.scheduledPay)}
              </p>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold">
                実開始時刻
                <input
                  type="time"
                  value={actualForm.actualStartTime}
                  onChange={(event) => updateActualTime("actualStartTime", event.target.value)}
                  className="mt-2 h-10 w-full rounded-md border border-black/10 bg-white px-3 text-sm shadow-sm outline-none"
                />
              </label>
              <label className="text-sm font-semibold">
                実終了時刻
                <input
                  type="time"
                  value={actualForm.actualEndTime}
                  onChange={(event) => updateActualTime("actualEndTime", event.target.value)}
                  className="mt-2 h-10 w-full rounded-md border border-black/10 bg-white px-3 text-sm shadow-sm outline-none"
                />
              </label>
            </div>

            {editingActualPayroll.isPayCalculated && <label className="mt-4 block text-sm font-semibold">
              実給与
              <input
                type="number"
                min="0"
                step="1"
                value={actualForm.actualPay}
                onChange={(event) => {
                  setIsActualPayTouched(true);
                  setActualForm((currentForm) => ({
                    ...currentForm,
                    actualPay: event.target.value,
                  }));
                }}
                className="mt-2 h-10 w-full rounded-md border border-black/10 bg-white px-3 text-sm shadow-sm outline-none"
              />
            </label>}

            <label className="mt-4 block text-sm font-semibold">
              メモ
              <textarea
                value={actualForm.actualMemo}
                onChange={(event) =>
                  setActualForm((currentForm) => ({
                    ...currentForm,
                    actualMemo: event.target.value,
                  }))
                }
                rows={3}
                className="mt-2 w-full resize-none rounded-md border border-black/10 bg-white px-3 py-2 text-sm shadow-sm outline-none"
              />
            </label>

            <div className="mt-5 rounded-md border border-black/10 px-4 py-3 text-sm">
              <p className="text-[#717182]">保存後の表示</p>
              <div className="mt-2 space-y-2">
                <p>
                  <span className="mr-3 text-[#717182]">時間</span>
                  {isEditingActualTimeChanged && (
                    <span className="text-[#94a3b8] line-through">
                      {formatShiftTimeRange(
                        editingActualRequest.startTime,
                        editingActualRequest.endTime,
                      )}
                    </span>
                  )}
                  <span className={[
                    "font-semibold text-[#030213]",
                    isEditingActualTimeChanged ? "ml-3" : "",
                  ].join(" ")}>
                    {formatShiftTimeRange(
                      actualForm.actualStartTime,
                      actualForm.actualEndTime,
                    )}
                  </span>
                </p>
                <p>
                  <span className="mr-3 text-[#717182]">給与</span>
                  {isEditingActualPayChanged && (
                    <span className="text-[#94a3b8] line-through">
                      {formatCurrency(editingActualPayroll.scheduledPay)}
                    </span>
                  )}
                  <span className={[
                    "font-semibold text-[#00a63e]",
                    isEditingActualPayChanged ? "ml-3" : "",
                  ].join(" ")}>
                    {formatCurrency(editingActualPayroll.totalPay, editingActualPayroll.isPayCalculated)}
                  </span>
                </p>
              </div>
            </div>

            {actualErrorMessage && (
              <p className="mt-4 rounded-md border border-[#ffb3b3] bg-[#fff1f1] px-4 py-3 text-sm text-[#b00020]">
                {actualErrorMessage}
              </p>
            )}

            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
              <button
                type="button"
                onClick={clearActuals}
                disabled={isSavingActual}
                className="h-10 rounded-md border border-black/10 bg-white px-4 text-sm font-semibold text-[#b00020] shadow-sm transition hover:bg-[#fff1f1] disabled:opacity-60"
              >
                補正を解除
              </button>
              <div className="flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={closeActualModal}
                  disabled={isSavingActual}
                  className="h-10 rounded-md border border-black/10 bg-white px-4 text-sm font-semibold shadow-sm transition hover:bg-[#f7f8fb] disabled:opacity-60"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={saveActuals}
                  disabled={isSavingActual}
                  className="h-10 rounded-md bg-[#030213] px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-[#1f2937] disabled:opacity-60"
                >
                  {isSavingActual ? "保存中" : "保存"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

export default function AdminEmployeeListPage() {
  return (
    <Suspense>
      <AdminEmployeeListContent />
    </Suspense>
  );
}
