import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Exercise the real calculation/export modules without a Firebase connection.
const modules = new Map();
let csvBlob;
function load(name) {
  if (modules.has(name)) return modules.get(name);
  const source = fs.readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const testModule = { exports: {} };
  const context = {
    module: testModule, exports: testModule.exports,
    require(id) {
      if (id === "firebase/firestore" || id === "./firebase") return {};
      if (id === "./people") return { defaultOrganizationId: "test-only" };
      if (id === "./shiftRequests") return { getShiftRequestPositionLabel: (request) => request.positionName || "未設定" };
      if (id.startsWith("./")) return load(id.slice(2));
      throw new Error("Unexpected dependency: " + id);
    },
    Blob, TextEncoder, Uint8Array, Uint32Array, DataView,
    URL: { createObjectURL: (blob) => { csvBlob = blob; return "blob:test-only"; }, revokeObjectURL() {} },
    document: { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } },
    setTimeout: (callback) => callback(),
  };
  vm.runInNewContext(compiled, context, { filename: `${name}.ts` });
  modules.set(name, testModule.exports);
  return testModule.exports;
}

const payroll = load("payroll");
const employeePayroll = load("employeePayroll");
const exports = load("shiftExports");
const settings = payroll.defaultPayrollSettings;
const employee = { payrollMode: "hourly", hourlyRate: 1200 };
const snapshot = payroll.createPayrollSnapshot("アルバイト", settings, employee);
const request = {
  id: "paid", employeeId: "paid-employee", employeeName: "給与あり", employeeEmail: "paid@example.test",
  employmentType: "アルバイト", date: "2026-11-20", startTime: "21:00", endTime: "23:00",
  positionName: "テスト", status: "承認済", payrollSnapshot: snapshot,
};
assert.equal(snapshot.hourlyRate, 1200);
assert.equal(payroll.calculateShiftPayroll(request, settings).totalPay, 2700);
assert.equal(payroll.calculateShiftPayroll(request, { ...settings, hourlyRates: { アルバイト: 9000 } }).totalPay, 2700);
const actualRequest = { ...request, actualStartTime: "21:00", actualEndTime: "00:00" };
assert.equal(payroll.calculateShiftPayroll(actualRequest, settings).totalPay, 4200);
assert.equal(payroll.calculateShiftPayroll({ ...actualRequest, actualPay: 0 }, settings).totalPay, 0);

const disabledSettings = { ...settings, employeePayroll: { "paid-employee": { payrollMode: "disabled", hourlyRate: null } } };
const disabled = payroll.calculateShiftPayroll({ ...actualRequest, actualPay: 99999 }, disabledSettings);
assert.equal(disabled.isPayCalculated, false);
assert.equal(disabled.totalPay, 0);
assert.equal(disabled.actualPay, null);
assert.equal(disabled.totalMinutes, 180);
assert.equal(disabled.usesActualTime, true);
assert.equal(payroll.formatCurrency(disabled.totalPay, disabled.isPayCalculated), "—");
const zero = payroll.createPayrollSnapshot("アルバイト", settings, { payrollMode: "hourly", hourlyRate: 0 });
assert.equal(payroll.calculateShiftPayroll({ ...request, payrollSnapshot: zero }, settings).isPayCalculated, true);
assert.equal(payroll.calculateShiftPayroll({ ...request, payrollSnapshot: zero }, settings).totalPay, 0);
const unconfigured = payroll.createPayrollSnapshot("アルバイト", settings, { payrollMode: "disabled" });
assert.equal(payroll.calculateShiftPayroll({ ...request, payrollSnapshot: unconfigured }, settings).isPayCalculated, false);
assert.equal(payroll.createPayrollSnapshot("アルバイト", settings).hourlyRate, 1000);
assert.equal(payroll.calculateShiftPayroll({ ...request, payrollSnapshot: undefined }, {
  ...settings, employeePayroll: { "paid-employee": employee },
}).totalPay, 2700);
for (const hourlyRate of ["", " ", -1, Infinity, NaN, 1.5]) {
  assert.throws(() => employeePayroll.validateEmployeePayrollInput({ payrollMode: "hourly", hourlyRate }), /時給/);
}
assert.equal(employeePayroll.validateEmployeePayrollInput({ payrollMode: "disabled", hourlyRate: 9999 }).hourlyRate, null);
assert.equal(employeePayroll.validateEmployeePayrollInput({ payrollMode: "hourly", hourlyRate: "0" }).hourlyRate, 0);

const unpaidRequest = { ...request, id: "unpaid", employeeId: "unpaid-employee", employeeName: "給与なし", payrollSnapshot: unconfigured };
const data = exports.buildMonthlyShiftExportData({
  organizationName: "給与テスト", month: "2026-11", employees: [],
  requests: [request, unpaidRequest], payrollSettings: settings,
});
assert.equal(data.rows.length, 2);
assert.equal(data.rows.find((row) => row.request.id === "unpaid").payroll.totalMinutes, 120);
exports.downloadCsv(data);
let csv = await csvBlob.text();
assert.ok(csv.split("\r\n").find((row) => row.includes("給与なし")).endsWith(","));
assert.ok(csv.split("\r\n").find((row) => row.includes("給与あり")).endsWith(",2700"));
exports.downloadDailyCsv({ ...data, date: request.date });
csv = await csvBlob.text();
assert.ok(csv.split("\r\n").find((row) => row.includes("給与なし")).endsWith(","));
assert.ok(csv.split("\r\n").find((row) => row.includes("給与あり")).endsWith(",2700"));
console.log("[test:payroll] individual rates, history, disabled payroll, night pay, validation, CSV: PASS");
