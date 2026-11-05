export type EmployeePayrollMode = "hourly" | "disabled";

export type EmployeePayrollSettings = {
  payrollMode: EmployeePayrollMode;
  hourlyRate: number | null;
};

export function normalizeEmployeePayroll(
  data?: { payrollMode?: unknown; hourlyRate?: unknown },
): EmployeePayrollSettings {
  if (data?.payrollMode === "disabled") {
    return { payrollMode: "disabled", hourlyRate: null };
  }
  const rate = data?.hourlyRate;
  return {
    // Existing employees without these fields keep their organization rate.
    payrollMode: "hourly",
    hourlyRate:
      typeof rate === "number" && Number.isSafeInteger(rate) && rate >= 0
        ? rate
        : null,
  };
}

export function validateEmployeePayrollInput(input: {
  payrollMode?: EmployeePayrollMode;
  hourlyRate?: number | string | null;
}): EmployeePayrollSettings {
  if (input.payrollMode === "disabled") {
    return { payrollMode: "disabled", hourlyRate: null };
  }
  if (input.payrollMode === undefined && input.hourlyRate == null) {
    return normalizeEmployeePayroll();
  }
  if (
    input.payrollMode !== "hourly" ||
    input.hourlyRate == null ||
    String(input.hourlyRate).trim() === ""
  ) {
    throw new Error("給与を設定する場合は時給を入力してください。");
  }
  const hourlyRate = Number(input.hourlyRate);
  if (!Number.isSafeInteger(hourlyRate) || hourlyRate < 0) {
    throw new Error("時給は0以上の整数で入力してください。");
  }
  return { payrollMode: "hourly", hourlyRate };
}
