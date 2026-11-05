import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(root);

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099";
const appHost = process.env.SECURITY_APP_HOST ?? "127.0.0.1";
const appPort = Number(process.env.SECURITY_APP_PORT ?? 3099);
const timeoutMs = 60_000;
const requestTimeoutMs = 5_000;

class DeferredError extends Error {
  constructor(message) {
    super(message);
    this.name = "DeferredError";
  }
}

const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1"]);

function parseHost(value, label) {
  const normalized = String(value).trim().replace(/^https?:\/\//, "");
  const match = normalized.match(/^((?:\[[^\]]+\])|(?:[^:]+)):(\d+)$/);
  const host = match?.[1]?.replace(/^\[|\]$/g, "");
  const port = Number(match?.[2]);

  if (!host || !Number.isInteger(port) || !loopbackHosts.has(host)) {
    throw new DeferredError(
      label + " はループバックのhost:portで指定してください。外部Firebaseには接続しません。",
    );
  }

  return { host, port };
}

function urlFor(endpoint) {
  const host = endpoint.host.includes(":") ? "[" + endpoint.host + "]" : endpoint.host;
  return "http://" + host + ":" + endpoint.port;
}

function projectId() {
  if (process.env.FIREBASE_ADMIN_PROJECT_ID) return process.env.FIREBASE_ADMIN_PROJECT_ID;

  try {
    const config = JSON.parse(readFileSync(join(root, ".firebaserc"), "utf8"));
    if (typeof config?.projects?.default === "string") return config.projects.default;
  } catch {
    // The error below gives the actionable prerequisite.
  }

  throw new DeferredError("Firebase project IDが見つかりません。");
}

function commandName(name) {
  return process.platform === "win32" && !name.includes(".") ? name + ".cmd" : name;
}

async function reachable(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
    return true;
  } catch {
    return false;
  }
}

async function waitFor(description, check) {
  const deadline = Date.now() + timeoutMs;
  let detail = "";

  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }

  throw new DeferredError(
    description + "を確認できませんでした。" + (detail ? "\n" + detail : ""),
  );
}

function tail(value, length = 3000) {
  return value.length > length ? value.slice(-length) : value;
}

function managed(command, args, env) {
  let child;
  try {
    child = spawn(command, args, {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: process.platform === "win32",
    });
  } catch (error) {
    throw new DeferredError(
      command +
        " の子プロセス起動が拒否されました: " +
        (error instanceof Error ? error.message : String(error)),
    );
  }

  const state = { output: "", code: null, error: null };
  child.stdout?.on("data", (chunk) => (state.output += chunk.toString()));
  child.stderr?.on("data", (chunk) => (state.output += chunk.toString()));
  child.on("error", (error) => (state.error = error));
  child.on("close", (code) => (state.code = code));
  return { child, state };
}
function stop(handle) {
  if (!handle || handle.child.exitCode !== null) return;
  if (process.platform === "win32" && handle.child.pid) {
    spawnSync("taskkill.exe", ["/pid", String(handle.child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    handle.child.kill("SIGTERM");
  }
}

function run(command, args, env) {
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: process.platform === "win32",
      });
    } catch (error) {
      rejectPromise(
        new DeferredError(
          command +
            " の子プロセス起動が拒否されました: " +
            (error instanceof Error ? error.message : String(error)),
        ),
      );
      return;
    }

    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk) => (output += chunk.toString()));
    child.on("error", (error) =>
      rejectPromise(
        new DeferredError(
          command +
            " の子プロセス起動に失敗しました: " +
            (error instanceof Error ? error.message : String(error)),
        ),
      ),
    );
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(command + " failed with code " + code + "\n" + tail(output)));
    });
  });
}
function assert(condition, message) {
  if (!condition) throw new Error("検証失敗: " + message);
}

async function json(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("JSONではないレスポンスです。status=" + response.status + " body=" + tail(text, 1000));
  }
}

async function ensureEmulator(project, firestore, auth) {
  const firestoreReady = await reachable(urlFor(firestore));
  const authReady = await reachable(urlFor(auth));

  if (firestoreReady && authReady) return null;
  if (firestoreReady || authReady) {
    throw new DeferredError("Firestore/Auth Emulatorの片方だけが起動しています。");
  }
  if (process.env.SECURITY_EMULATOR_AUTOSTART === "0") {
    throw new DeferredError("Emulator未起動かつ自動起動が無効です。");
  }

  const handle = managed(
    process.env.FIREBASE_CLI || commandName("firebase"),
    ["emulators:start", "--only", "firestore,auth", "--project", project, "--config", "firebase.json"],
    { ...process.env, CI: "true" },
  );

  try {
    await waitFor("Firestore/Auth Emulator", async () => {
      if (handle.state.error || handle.state.code !== null) {
        throw new Error(
          (handle.state.error?.message || "終了コード" + handle.state.code) +
            "\n" +
            tail(handle.state.output),
        );
      }
      return (await reachable(urlFor(firestore))) && (await reachable(urlFor(auth)));
    });
  } catch (error) {
    stop(handle);
    throw new DeferredError(
      "Emulator自動起動に失敗しました。Java、Firebase CLI、子プロセス権限、一時フォルダを確認してください。\n" +
        (error instanceof Error ? error.message : String(error)) +
        "\n" +
        tail(handle.state.output),
    );
  }

  return handle;
}

async function ensureApp(appUrl, env) {
  if (process.env.SECURITY_SKIP_BUILD !== "1") {
    console.log("[security:emulator] next buildを実行します。");
    await run(commandName("npm"), ["run", "build"], env);
  }

  const handle = managed(
    commandName("npm"),
    ["run", "start", "--", "--hostname", appHost, "--port", String(appPort)],
    env,
  );

  try {
    await waitFor("Next.js API", async () => {
      if (handle.state.error || handle.state.code !== null) {
        throw new Error(
          (handle.state.error?.message || "終了コード" + handle.state.code) +
            "\n" +
            tail(handle.state.output),
        );
      }
      const response = await fetch(appUrl + "/api/employee/compatibility", {
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      return response.status === 401;
    });
  } catch (error) {
    stop(handle);
    throw new Error(
      "Next.jsアプリの起動確認に失敗しました。\n" +
        (error instanceof Error ? error.message : String(error)) +
        "\n" +
        tail(handle.state.output),
    );
  }

  return handle;
}

async function verifyManagerLoginForm(appUrl) {
  const response = await fetch(appUrl + "/login/manager", {
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
  const html = await response.text();
  assert(response.status === 200, "管理者ログイン画面を取得できません。");
  const form = html.match(/<form\b[^>]*>/i)?.[0] ?? "";
  const submitButton = (html.match(/<button\b[^>]*>/gi) ?? [])
    .find((button) => /type="submit"/i.test(button)) ?? "";
  assert(/method="post"/i.test(form), "JavaScriptが動かない場合に認証情報がURLへ送信されます。");
  assert(/\bdisabled(?:[\s=>])/i.test(submitButton), "JavaScript準備前にログインを送信できます。");
  assert(html.includes("ログイン画面を準備しています"), "準備中の案内が表示されません。");
  console.log("[security:emulator] manager login without JavaScript: PASS");
}

async function verifyCompatibility(db, appUrl) {
  const organizationId = "security-dynamic-" + Date.now();
  const ownerId = "employee-owner";
  const duplicateIds = ["employee-duplicate-1", "employee-duplicate-2"];
  const organization = db.collection("organizations").doc(organizationId);
  const employees = [
    {
      id: ownerId,
      employeeId: ownerId,
      email: "owner@example.test",
      name: "山本一郎",
      firstName: "一郎",
      lastName: "山本",
      employmentType: "正社員",
      department: "秘密部署",
      workScore: 5,
      authVersion: "security-auth-version",
    },
    {
      id: duplicateIds[0],
      employeeId: duplicateIds[0],
      email: "duplicate-1@example.test",
      name: "佐藤花子",
      firstName: "花子",
      lastName: "佐藤",
      employmentType: "アルバイト",
      department: "秘密部署",
      workScore: -5,
      authVersion: "security-auth-version",
    },
    {
      id: duplicateIds[1],
      employeeId: duplicateIds[1],
      email: "duplicate-2@example.test",
      name: "佐藤花子",
      firstName: "花子",
      lastName: "佐藤",
      employmentType: "契約社員",
      department: "秘密部署",
      workScore: 4,
      authVersion: "security-auth-version",
    },
  ];

  try {
    await organization.set({ name: "Security verification organization" });
    await Promise.all(
      employees.map(({ id, ...data }) =>
        organization.collection("employees").doc(id).set(data),
      ),
    );
    await organization.collection("compatibilities").doc(ownerId).set({
      employeeId: ownerId,
      organizationId,
      scores: { [duplicateIds[0]]: -2, [duplicateIds[1]]: 4 },
    });

    const login = await fetch(appUrl + "/api/employee/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId, email: "owner@example.test" }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(login.status === 200, "従業員ログインがstatus=" + login.status);
    const setCookie = login.headers.getSetCookie?.()[0] ?? login.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0];
    assert(cookie.startsWith("chess-employee-session="), "セッションCookieが発行されていません。");

    const getResponse = await fetch(appUrl + "/api/employee/compatibility", {
      headers: { cookie },
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(getResponse.status === 200, "compatibility GETがstatus=" + getResponse.status);
    const getBody = await json(getResponse);
    assert(
      JSON.stringify(getBody.employees) ===
        JSON.stringify([{ name: "佐藤花子 (1)" }, { name: "佐藤花子 (2)" }]),
      "従業員レスポンスが名前のみ、かつ重複名を識別できる形式ではありません。",
    );
    assert(
      JSON.stringify(getBody.scores) === JSON.stringify({ "佐藤花子 (1)": -2, "佐藤花子 (2)": 4 }),
      "既存スコアの表示名変換に失敗しています。",
    );
    assert(
      getBody.employees.every(
        (entry) => Object.keys(entry).length === 1 && typeof entry.name === "string",
      ),
      "従業員レスポンスに不要なフィールドがあります。",
    );

    const postResponse = await fetch(appUrl + "/api/employee/compatibility", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        scores: {
          "佐藤花子 (1)": 1,
          "佐藤花子 (2)": -3,
          [duplicateIds[0]]: 5,
          "佐藤花子": 4,
        },
      }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(postResponse.status === 200, "compatibility POSTがstatus=" + postResponse.status);
    const postBody = await json(postResponse);
    assert(
      JSON.stringify(postBody.scores) ===
        JSON.stringify({ "佐藤花子 (1)": 1, "佐藤花子 (2)": -3 }),
      "表示名から内部IDへの変換に失敗しています。",
    );

    const stored = (
      await organization.collection("compatibilities").doc(ownerId).get()
    ).data()?.scores ?? {};
    assert(stored[duplicateIds[0]] === 1, "1人目の内部ID保存に失敗しています。");
    assert(stored[duplicateIds[1]] === -3, "2人目の内部ID保存に失敗しています。");
    assert(!Object.hasOwn(stored, "佐藤花子 (1)"), "表示名がFirestoreキーになっています。");
    assert(!Object.hasOwn(stored, "佐藤花子 (2)"), "表示名がFirestoreキーになっています。");

    const settingsRef = organization.collection("settings").doc("compatibility");
    async function readShiftData() {
      const response = await fetch(appUrl + "/api/employee/shift-data", {
        headers: { cookie }, signal: AbortSignal.timeout(requestTimeoutMs),
      });
      assert(response.status === 200, "相互評価設定付きshift-dataの取得に失敗しました。");
      return json(response);
    }
    assert((await readShiftData()).compatibilitySettings.employeeEvaluationEnabled === true,
      "設定未保存の既存組織で相互評価が有効になりません。");

    await settingsRef.set({ employeeEvaluationEnabled: false });
    assert((await readShiftData()).compatibilitySettings.employeeEvaluationEnabled === false,
      "従業員ホームに無効設定が返っていません。");
    for (const method of ["GET", "POST"]) {
      const response = await fetch(appUrl + "/api/employee/compatibility", {
        method,
        headers: { cookie, "content-type": "application/json" },
        ...(method === "POST" ? { body: JSON.stringify({
          scores: { "佐藤花子 (1)": 5 },
          employeeEvaluationEnabled: true,
          organizationId: "another-organization",
        }) } : {}),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      const body = await json(response);
      assert(response.status === 403 && body.code === "COMPATIBILITY_DISABLED",
        "相互評価オフ時の" + method + "を拒否していません。");
      assert(!Object.hasOwn(body, "employees") && !Object.hasOwn(body, "scores"),
        "相互評価オフ時に評価データを返しています。");
    }
    assert(JSON.stringify((await organization.collection("compatibilities").doc(ownerId).get()).data()?.scores) === JSON.stringify(stored),
      "相互評価オフ時に既存スコアが変更されています。");

    await settingsRef.set({ employeeEvaluationEnabled: true });
    const reenabledResponse = await fetch(appUrl + "/api/employee/compatibility", {
      headers: { cookie }, signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const reenabledBody = await json(reenabledResponse);
    assert(reenabledResponse.status === 200 &&
      Object.keys(reenabledBody.scores ?? {}).length === Object.keys(postBody.scores).length &&
      Object.entries(postBody.scores).every(([name, score]) => reenabledBody.scores[name] === score),
      "相互評価を再度オンにしたときに既存スコアが復元されません。status=" +
        reenabledResponse.status + " body=" + JSON.stringify(reenabledBody));
    const reenabledPost = await fetch(appUrl + "/api/employee/compatibility", {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ scores: { "佐藤花子 (1)": 2 } }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(reenabledPost.status === 200 && (await json(reenabledPost)).scores["佐藤花子 (1)"] === 2,
      "相互評価を再度オンにした後の保存に失敗しました。");

    console.log("[security:emulator] compatibility feature toggle: PASS");
    console.log("[security:emulator] compatibility dynamic verification: PASS");
  } finally {
    await Promise.all([
      ...employees.map(({ id }) => organization.collection("employees").doc(id).delete()),
      organization.collection("compatibilities").doc(ownerId).delete(),
      organization.collection("settings").doc("compatibility").delete(),
    ]);
    await organization.delete();
  }
}

async function verifyPayroll(db, appUrl) {
  const organizationId = "security-payroll-" + Date.now();
  const employeeId = "employee-payroll";
  const firstSlotId = "payroll-slot-before";
  const secondSlotId = "payroll-slot-after";
  const positionId = "position-payroll";
  const date = (() => {
    const value = new Date();
    value.setDate(value.getDate() + 7);
    return [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, "0"),
      String(value.getDate()).padStart(2, "0"),
    ].join("-");
  })();
  const organization = db.collection("organizations").doc(organizationId);
  const payrollSettings = {
    hourlyRates: { 正社員: 4000, アルバイト: 1000 },
    nightStartTime: "22:00",
    nightEndTime: "05:00",
    nightMultiplier: 1.25,
  };

  async function fetchShiftData(cookie) {
    const response = await fetch(
      appUrl + "/api/employee/shift-data?month=" + date.slice(0, 7),
      {
        headers: { cookie },
        signal: AbortSignal.timeout(requestTimeoutMs),
      },
    );
    assert(response.status === 200, "shift-dataがstatus=" + response.status);
    return json(response);
  }

  try {
    await organization.set({ name: "Security payroll verification organization" });
    await organization.collection("settings").doc("payroll").set(payrollSettings);
    await organization.collection("settings").doc("shiftRequests").set({
      employeeGeneratedRequestsEnabled: false,
    });
    await organization.collection("positions").doc(positionId).set({
      name: "検証ポジション",
    });
    await organization.collection("employees").doc(employeeId).set({
      employeeId,
      email: "payroll@example.test",
      name: "給与検証従業員",
      firstName: "従業員",
      lastName: "給与検証",
      employmentType: "アルバイト",
      department: "検証部門",
      workScore: 0,
      authVersion: "security-payroll-auth-version",
    });
    await organization.collection("shiftSlots").doc(firstSlotId).set({
      date,
      startTime: "09:00",
      endTime: "11:00",
      positionId,
      positionName: "検証ポジション",
      capacity: 1,
      requestCount: 0,
    });

    const login = await fetch(appUrl + "/api/employee/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationId,
        email: "payroll@example.test",
      }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(login.status === 200, "給与検証用ログインがstatus=" + login.status);
    const setCookie = login.headers.getSetCookie?.()[0] ?? login.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0];
    assert(cookie.startsWith("chess-employee-session="), "給与検証用セッションCookieが発行されていません。");

    const firstSubmit = await fetch(appUrl + "/api/employee/shift-requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slotIds: [firstSlotId] }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(firstSubmit.status === 200, "初回シフト希望がstatus=" + firstSubmit.status);

    const firstRequestSnapshot = await organization
      .collection("shiftRequests")
      .where("employeeId", "==", employeeId)
      .get();
    assert(firstRequestSnapshot.size === 1, "初回シフト希望が1件作成されていません。");
    const firstRequestData = firstRequestSnapshot.docs[0].data();
    assert(firstRequestData.payrollSnapshot?.employmentType === "アルバイト", "給与スナップショットの雇用区分が不正です。");
    assert(firstRequestData.payrollSnapshot?.hourlyRate === 1000, "給与スナップショットの時給が不正です。");

    const initialBody = await fetchShiftData(cookie);
    assert(!Object.hasOwn(initialBody, "payrollSettings"), "従業員APIが組織の給与設定を返しています。");
    const initialRequest = initialBody.requests.find((request) => request.slotId === firstSlotId);
    assert(initialRequest, "初回シフト希望が従業員APIに含まれていません。");
    const allowedPayrollKeys = [
      "isPayCalculated",
      "actualPay",
      "calculatedPay",
      "scheduledPay",
      "totalMinutes",
      "totalPay",
      "usesActualPay",
      "usesActualTime",
    ].sort();
    assert(
      JSON.stringify(Object.keys(initialRequest.employeePayroll).sort()) ===
        JSON.stringify(allowedPayrollKeys),
      "従業員向け給与結果に不要なキーがあります。",
    );
    assert(initialRequest.employeePayroll.totalPay === 2000, "初回給与が申請時点の時給で計算されていません。");

    await organization.collection("settings").doc("payroll").set({
      hourlyRates: { 正社員: 4000, アルバイト: 3000 },
    }, { merge: true });
    await organization.collection("employees").doc(employeeId).set({
      employmentType: "正社員",
    }, { merge: true });

    const afterChangeBody = await fetchShiftData(cookie);
    const unchangedRequest = afterChangeBody.requests.find((request) => request.slotId === firstSlotId);
    assert(unchangedRequest, "設定変更後に既存シフト希望が見つかりません。");
    assert(unchangedRequest.employeePayroll.totalPay === 2000, "既存シフトの給与が後から変更されています。");

    await organization.collection("shiftSlots").doc(secondSlotId).set({
      date,
      startTime: "13:00",
      endTime: "15:00",
      positionId,
      positionName: "検証ポジション",
      capacity: 1,
      requestCount: 0,
    });
    const secondSubmit = await fetch(appUrl + "/api/employee/shift-requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slotIds: [secondSlotId] }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(secondSubmit.status === 200, "設定変更後の新規シフト希望がstatus=" + secondSubmit.status);

    const finalBody = await fetchShiftData(cookie);
    const newRequest = finalBody.requests.find((request) => request.slotId === secondSlotId);
    assert(newRequest, "設定変更後の新規シフト希望が従業員APIに含まれていません。");
    assert(newRequest.employeePayroll.totalPay === 8000, "新規シフトに変更後の給与条件が適用されていません。");

    const employeeRef = organization.collection("employees").doc(employeeId);
    await employeeRef.set({ payrollMode: "hourly", hourlyRate: 1800 }, { merge: true });
    await organization.collection("settings").doc("shiftRequests").set({ employeeGeneratedRequestsEnabled: true });
    async function submitGenerated(startTime, endTime) {
      const response = await fetch(appUrl + "/api/employee/shift-requests", {
        method: "POST", headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          employeeGeneratedRequests: [{ date, startTime, endTime, positionId }],
          hourlyRate: 999999, payrollMode: "hourly",
          payrollSnapshot: { hourlyRate: 999999, payrollEnabled: true },
        }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      assert(response.status === 200, "個別給与のシフト申請がstatus=" + response.status);
      const body = await fetchShiftData(cookie);
      return body.requests.find((request) => request.startTime === startTime);
    }
    const customRequest = await submitGenerated("21:00", "23:00");
    assert(customRequest?.employeePayroll.totalPay === 4050 && customRequest.employeePayroll.isPayCalculated,
      "個別時給と深夜割増が適用されていません。従業員入力の給与条件も無視する必要があります。");
    await employeeRef.set({ hourlyRate: 2500 }, { merge: true });
    assert((await fetchShiftData(cookie)).requests.find((request) => request.id === customRequest.id)?.employeePayroll.totalPay === 4050,
      "時給変更で登録済みシフトの給与が変化しました。");
    await firstRequestSnapshot.docs[0].ref.set({ actualPay: 12345 }, { merge: true });
    await employeeRef.set({ payrollMode: "disabled", hourlyRate: null }, { merge: true });
    const disabledBody = await fetchShiftData(cookie);
    assert(disabledBody.payrollEnabled === false && disabledBody.requests.every((request) =>
      request.employeePayroll.isPayCalculated === false && request.employeePayroll.totalPay === 0 &&
      request.employeePayroll.actualPay === null && request.actualPay === null &&
      !Object.hasOwn(request, "payrollSnapshot")),
      "給与未設定時に過去の給与・実給与が返っています。");
    assert(disabledBody.requests.find((request) => request.id === customRequest.id)?.employeePayroll.totalMinutes === 120,
      "給与未設定時に勤務時間が失われました。");
    const disabledRequest = await submitGenerated("16:00", "17:00");
    assert(disabledRequest?.employeePayroll.isPayCalculated === false,
      "給与未設定を従業員の申請内容で回避できました。");
    await employeeRef.set({ payrollMode: "hourly", hourlyRate: 0 }, { merge: true });
    const zeroRequest = await submitGenerated("18:00", "19:00");
    assert(zeroRequest?.employeePayroll.isPayCalculated === true && zeroRequest.employeePayroll.totalPay === 0,
      "0円の時給が給与未設定として扱われています。");
    const restoredBody = await fetchShiftData(cookie);
    assert(restoredBody.payrollEnabled && restoredBody.requests.find((request) => request.id === customRequest.id)?.employeePayroll.totalPay === 4050,
      "給与設定の再開後に既存の給与記録が復元されません。");
    assert(restoredBody.requests.find((request) => request.id === disabledRequest.id)?.employeePayroll.isPayCalculated === false,
      "給与未設定時に登録したシフトへ後から金額が付いています。");
    console.log("[security:emulator] individual hourly rates and disabled payroll: PASS");
    console.log("[security:emulator] payroll snapshot and employee payroll minimization: PASS");
  } finally {
    const requestSnapshots = await organization.collection("shiftRequests").get();
    const keySnapshots = await organization.collection("shiftRequestKeys").get();
    await Promise.all([
      ...requestSnapshots.docs.map((snapshot) => snapshot.ref.delete()),
      ...keySnapshots.docs.map((snapshot) => snapshot.ref.delete()),
      organization.collection("employees").doc(employeeId).delete(),
      organization.collection("shiftSlots").doc(firstSlotId).delete(),
      organization.collection("shiftSlots").doc(secondSlotId).delete(),
      organization.collection("positions").doc(positionId).delete(),
      organization.collection("settings").doc("payroll").delete(),
      organization.collection("settings").doc("shiftRequests").delete(),
    ]);
    await organization.delete();
  }
}
async function verifyShiftAtomicity(db, appUrl) {
  const organizationId = "security-atomicity-" + Date.now();
  const employeeId = "employee-atomicity";
  const slotId = "atomicity-slot";
  const payloadSlotId = "atomicity-payload-slot";
  const positionId = "position-atomicity";
  const organization = db.collection("organizations").doc(organizationId);
  const date = (() => {
    const value = new Date();
    value.setDate(value.getDate() + 7);
    return [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, "0"),
      String(value.getDate()).padStart(2, "0"),
    ].join("-");
  })();
  const generatedDate = (() => {
    const value = new Date();
    value.setDate(value.getDate() + 8);
    return [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, "0"),
      String(value.getDate()).padStart(2, "0"),
    ].join("-");
  })();

  async function submit(cookie, body) {
    return fetch(appUrl + "/api/employee/shift-requests", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  }

  try {
    await organization.set({
      name: "Security shift atomicity verification organization",
    });
    await organization.collection("settings").doc("payroll").set({
      hourlyRates: { 正社員: 3000, アルバイト: 1200 },
      nightStartTime: "22:00",
      nightEndTime: "05:00",
      nightMultiplier: 1.25,
    });
    await organization.collection("settings").doc("shiftRequests").set({
      employeeGeneratedRequestsEnabled: true,
    });
    await organization.collection("positions").doc(positionId).set({
      name: "原子性検証ポジション",
    });
    await organization.collection("employees").doc(employeeId).set({
      employeeId,
      email: "atomicity@example.test",
      name: "原子性検証従業員",
      firstName: "原子性",
      lastName: "検証",
      employmentType: "アルバイト",
      department: "検証部門",
      workScore: 0,
      authVersion: "security-atomicity-auth-version",
    });
    await Promise.all([
      organization.collection("shiftSlots").doc(slotId).set({
        date,
        startTime: "09:00",
        endTime: "10:00",
        positionId,
        positionName: "原子性検証ポジション",
        capacity: 1,
        requestCount: 0,
        approvedCount: 0,
      }),
      organization.collection("shiftSlots").doc(payloadSlotId).set({
        date,
        startTime: "11:00",
        endTime: "12:00",
        positionId,
        positionName: "原子性検証ポジション",
        capacity: 1,
        requestCount: 0,
        approvedCount: 0,
      }),
    ]);

    const login = await fetch(appUrl + "/api/employee/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        organizationId,
        email: "atomicity@example.test",
      }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(login.status === 200, "原子性検証用ログインがstatus=" + login.status);
    const setCookie =
      login.headers.getSetCookie?.()[0] ??
      login.headers.get("set-cookie") ??
      "";
    const cookie = setCookie.split(";")[0];

    const concurrentResponses = await Promise.all([
      submit(cookie, { slotIds: [slotId] }),
      submit(cookie, { slotIds: [slotId] }),
    ]);
    assert(
      concurrentResponses.every((response) => response.status === 200),
      "同時申請のどちらかがstatus=" +
        concurrentResponses.map((response) => response.status).join(","),
    );

    const firstRequests = await organization
      .collection("shiftRequests")
      .where("employeeId", "==", employeeId)
      .get();
    assert(firstRequests.size === 1, "同一枠への同時申請が重複しました。");
    assert(
      (await organization.collection("shiftSlots").doc(slotId).get()).data()
        ?.requestCount === 1,
      "同一枠のrequestCountが1へ収束していません。",
    );
    assert(
      (await organization.collection("shiftSlots").doc(slotId).get()).data()
        ?.approvedCount === 1,
      "従業員入力が自動承認されていません。",
    );
    assert(
      firstRequests.docs[0].data().status === "承認済",
      "従業員入力が管理者シフトへ自動反映されていません。",
    );
    assert(
      (await organization.collection("shiftRequestKeys").get()).size === 1,
      "同時申請の一意キーが1件へ収束していません。",
    );

    const duplicatePayloadResponse = await submit(cookie, {
      slotIds: [payloadSlotId, payloadSlotId],
    });
    assert(
      duplicatePayloadResponse.status === 200,
      "同一payload内の重複申請がstatus=" + duplicatePayloadResponse.status,
    );

    const generatedPayloadResponse = await submit(cookie, {
      employeeGeneratedRequests: [
        {
          date: generatedDate,
          startTime: "13:00",
          endTime: "14:00",
          positionId,
        },
        {
          date: generatedDate,
          startTime: "13:00",
          endTime: "14:00",
          positionId,
        },
      ],
    });
    assert(
      generatedPayloadResponse.status === 200,
      "同一payload内の募集枠なし重複がstatus=" +
        generatedPayloadResponse.status,
    );

    const finalRequests = await organization
      .collection("shiftRequests")
      .where("employeeId", "==", employeeId)
      .get();
    assert(finalRequests.size === 3, "重複排除後の申請件数が3件ではありません。");
    assert(
      (await organization.collection("shiftSlots").doc(payloadSlotId).get())
        .data()?.requestCount === 1,
      "同一payload内の重複slotIdsが1件へ収束していません。",
    );
    assert(
      (await organization.collection("shiftSlots").doc(payloadSlotId).get())
        .data()?.approvedCount === 1,
      "同一payload内のシフトが自動承認されていません。",
    );
    assert(
      finalRequests.docs.every((snapshot) => snapshot.data().status === "承認済"),
      "提出したシフトの一部が管理者シフトへ自動反映されていません。",
    );
    assert(
      (await organization.collection("shiftRequestKeys").get()).size === 3,
      "申請3件に対する一意キー3件が作成されていません。",
    );

    console.log("[security:emulator] shift request atomic deduplication: PASS");

    await organization.collection("positions").doc(positionId).delete();
    const unassignedBody = {
      employeeGeneratedRequests: [
        { date: generatedDate, startTime: "15:00", endTime: "16:00" },
        { date, startTime: "22:00", endTime: "05:00", positionId: "" },
      ],
    };
    const unassignedResponses = await Promise.all([
      submit(cookie, unassignedBody),
      submit(cookie, unassignedBody),
    ]);
    assert(
      unassignedResponses.every((response) => response.status === 200),
      "ポジション未登録時の単日・複数日希望が送信できません。",
    );
    const unassignedRequests = await organization.collection("shiftRequests")
      .where("employeeId", "==", employeeId).where("positionId", "==", "").get();
    assert(unassignedRequests.size === 2, "ポジションなし希望の重複排除に失敗しました。");
    assert(
      unassignedRequests.docs.every((snapshot) => {
        const data = snapshot.data();
        return data.positionName === "" && data.employeeGenerated === true &&
          data.status === "承認済" && data.autoApproved === true &&
          data.approvedAt && data.slotId === "";
      }),
      "ポジションなしシフトの自動反映内容が不正です。",
    );
    const shiftDataResponse = await fetch(appUrl + "/api/employee/shift-data", {
      headers: { cookie }, signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const shiftData = await json(shiftDataResponse);
    assert(
      shiftDataResponse.status === 200 &&
        shiftData.requests.filter((request) => request.positionId === "").length === 2,
      "ポジションなし希望が従業員一覧に反映されません。",
    );

    const invalidPositionResponse = await submit(cookie, {
      employeeGeneratedRequests: [{
        date, startTime: "17:00", endTime: "18:00", positionId: "missing-position",
      }],
    });
    assert(invalidPositionResponse.status === 404, "存在しないポジションを受け付けました。");

    const invalidTimeResponse = await submit(cookie, {
      employeeGeneratedRequests: [{ date, startTime: "25:00", endTime: "18:00" }],
    });
    assert(invalidTimeResponse.status === 400, "ポジションなし希望の不正な時間を受け付けました。");

    await organization.collection("settings").doc("shiftRequests").set({
      employeeGeneratedRequestsEnabled: false,
    });
    assert((await submit(cookie, unassignedBody)).status === 403,
      "募集枠なし希望の無効設定を回避できました。");
    await organization.collection("settings").doc("shiftRequests").set({
      employeeGeneratedRequestsEnabled: true,
    });
    await organization.collection("positions").doc(positionId).set({ name: "登録済みポジション" });
    assert((await submit(cookie, unassignedBody)).status === 400,
      "ポジション登録済み組織で未選択の希望を受け付けました。");

    const withdrawnRequest = unassignedRequests.docs[0];
    const withdrawResponse = await fetch(appUrl + "/api/employee/shift-requests", {
      method: "DELETE", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ requestId: withdrawnRequest.id }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    assert(withdrawResponse.status === 409 && (await withdrawnRequest.ref.get()).exists,
      "自動確定済みシフトを従業員が撤回できました。");
    console.log("[security:emulator] auto-approved shift requests: PASS");
  } finally {
    const requestSnapshots = await organization.collection("shiftRequests").get();
    const keySnapshots = await organization.collection("shiftRequestKeys").get();
    await Promise.all([
      ...requestSnapshots.docs.map((snapshot) => snapshot.ref.delete()),
      ...keySnapshots.docs.map((snapshot) => snapshot.ref.delete()),
      organization.collection("employees").doc(employeeId).delete(),
      organization.collection("shiftSlots").doc(slotId).delete(),
      organization.collection("shiftSlots").doc(payloadSlotId).delete(),
      organization.collection("positions").doc(positionId).delete(),
      organization.collection("settings").doc("payroll").delete(),
      organization.collection("settings").doc("shiftRequests").delete(),
    ]);
    await organization.delete();
  }
}


async function verifyCalendarSubscriptionCleanup(db, adminAuth, appUrl, authUrl) {
  const organizationId = "security-calendar-cleanup-" + Date.now();
  const employeeId = "employee-calendar-delete";
  const otherEmployeeId = "employee-calendar-keep";
  const otherOrganizationId = organizationId + "-other";
  const managerEmail = "security-manager-" + Date.now() + "@example.test";
  const managerPassword = "SecurityPassw0rd!";
  const organization = db.collection("organizations").doc(organizationId);
  const otherOrganization = db.collection("organizations").doc(otherOrganizationId);
  const subscriptions = db.collection("employeeCalendarSubscriptions");
  const targetTokens = [
    "calendar-cleanup-target-current-" + Date.now(),
    "calendar-cleanup-target-stale-" + Date.now(),
  ];
  const otherToken = "calendar-cleanup-other-" + Date.now();
  const otherOrganizationToken = "calendar-cleanup-other-org-" + Date.now();
  let managerUser = null;

  async function getManagerIdToken() {
    const response = await fetch(
      authUrl +
        "/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: managerEmail,
          password: managerPassword,
          returnSecureToken: true,
        }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      },
    );
    assert(response.status === 200, "管理者ログインがstatus=" + response.status);
    const body = await json(response);
    assert(typeof body.idToken === "string", "管理者IDトークンが発行されていません。");
    return body.idToken;
  }

  async function deleteSubscriptions(idToken, body) {
    return fetch(appUrl + "/api/manager/calendar-subscriptions", {
      method: "DELETE",
      headers: {
        Authorization: "Bearer " + idToken,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  }

  try {
    managerUser = await adminAuth.createUser({
      email: managerEmail,
      password: managerPassword,
      emailVerified: true,
    });
    await Promise.all([
      organization.set({ name: "Security calendar cleanup verification organization" }),
      otherOrganization.set({ name: "Security calendar cleanup other organization" }),
      db.collection("managers").doc(managerUser.uid).set({
        email: managerEmail,
        updatedAt: new Date(),
      }),
      db
        .collection("managers")
        .doc(managerUser.uid)
        .collection("organizations")
        .doc(organizationId)
        .set({
          organizationId,
          name: "Security calendar cleanup verification organization",
          role: "owner",
        }),
    ]);
    await Promise.all([
      organization.collection("employees").doc(employeeId).set({
        employeeId,
        authVersion: "calendar-cleanup-auth-version",
      }),
      organization.collection("employees").doc(otherEmployeeId).set({
        employeeId: otherEmployeeId,
        authVersion: "calendar-cleanup-other-auth-version",
      }),
      ...targetTokens.map((token) =>
        subscriptions.doc(token).set({
          organizationId,
          employeeId,
          authVersion: "calendar-cleanup-auth-version",
        }),
      ),
      subscriptions.doc(otherToken).set({
        organizationId,
        employeeId: otherEmployeeId,
        authVersion: "calendar-cleanup-other-auth-version",
      }),
      subscriptions.doc(otherOrganizationToken).set({
        organizationId: otherOrganizationId,
        employeeId,
        authVersion: "calendar-cleanup-other-org-auth-version",
      }),
    ]);

    const idToken = await getManagerIdToken();
    const employeeDeleteResponse = await deleteSubscriptions(idToken, {
      organizationId,
      employeeId,
    });
    assert(
      employeeDeleteResponse.status === 200,
      "従業員削除相当の購読情報削除がstatus=" + employeeDeleteResponse.status,
    );
    const employeeDeleteBody = await json(employeeDeleteResponse);
    assert(
      employeeDeleteBody.deletedCount === targetTokens.length,
      "従業員単位の購読情報削除件数が不正です。",
    );
    const targetSnapshotsAfterEmployeeDelete = await Promise.all(
      targetTokens.map((token) => subscriptions.doc(token).get()),
    );
    assert(
      targetSnapshotsAfterEmployeeDelete.every((snapshot) => !snapshot.exists),
      "削除対象従業員の古い購読情報が残っています。",
    );
    assert(
      (await subscriptions.doc(otherToken).get()).exists,
      "別従業員の購読情報まで削除されています。",
    );
    assert(
      (await subscriptions.doc(otherOrganizationToken).get()).exists,
      "別組織の購読情報まで削除されています。",
    );

    const organizationDeleteResponse = await deleteSubscriptions(idToken, {
      organizationId,
    });
    assert(
      organizationDeleteResponse.status === 200,
      "組織削除相当の購読情報削除がstatus=" + organizationDeleteResponse.status,
    );
    const organizationDeleteBody = await json(organizationDeleteResponse);
    assert(organizationDeleteBody.deletedCount === 1, "組織単位の購読情報削除件数が不正です。");
    assert(
      !(await subscriptions.doc(otherToken).get()).exists,
      "組織削除相当の処理後も組織内購読情報が残っています。",
    );
    assert(
      (await subscriptions.doc(otherOrganizationToken).get()).exists,
      "組織削除相当の処理が別組織へ影響しています。",
    );

    console.log("[security:emulator] calendar subscription deletion cleanup: PASS");
  } finally {
    await Promise.all([
      ...targetTokens.map((token) => subscriptions.doc(token).delete()),
      subscriptions.doc(otherToken).delete(),
      subscriptions.doc(otherOrganizationToken).delete(),
      organization.collection("employees").doc(employeeId).delete(),
      organization.collection("employees").doc(otherEmployeeId).delete(),
      organization.delete(),
      otherOrganization.delete(),
      ...(managerUser
        ? [
            db
              .collection("managers")
              .doc(managerUser.uid)
              .collection("organizations")
              .doc(organizationId)
              .delete(),
            db.collection("managers").doc(managerUser.uid).delete(),
            adminAuth.deleteUser(managerUser.uid),
          ]
        : []),
    ]);
  }
}
async function main() {
  const project = projectId();
  const firestore = parseHost(firestoreHost, "FIRESTORE_EMULATOR_HOST");
  const auth = parseHost(authHost, "FIREBASE_AUTH_EMULATOR_HOST");

  if (!loopbackHosts.has(appHost) || !Number.isInteger(appPort) || appPort <= 0 || appPort >= 65536) {
    throw new DeferredError("検証アプリはループバックの有効なポートで起動してください。");
  }

  const appUrl = "http://" + (appHost.includes(":") ? "[" + appHost + "]" : appHost) + ":" + appPort;
  const environment = {
    ...process.env,
    CHESS_SECURITY_VERIFICATION: "true",
    FIREBASE_ADMIN_PROJECT_ID: project,
    NEXT_PUBLIC_FIREBASE_PROJECT_ID: project,
    NEXT_PUBLIC_USE_FIRESTORE_EMULATOR: "true",
    FIRESTORE_EMULATOR_HOST: firestore.host + ":" + firestore.port,
    FIREBASE_AUTH_EMULATOR_HOST: auth.host + ":" + auth.port,
    EMPLOYEE_SESSION_SECRET: "security-dynamic-verification-secret",
    NEXT_PUBLIC_APP_URL: appUrl,
  };

  let emulatorHandle = null;
  let appHandle = null;
  let adminApp = null;

  try {
    emulatorHandle = await ensureEmulator(project, firestore, auth);
    console.log(
      "[security:emulator] Emulator ready: Firestore=" +
        urlFor(firestore) +
        " Auth=" +
        urlFor(auth) +
        (emulatorHandle ? " (started by runner)" : " (reused)"),
    );

    appHandle = await ensureApp(appUrl, environment);
    console.log("[security:emulator] Next.js ready: " + appUrl);
    await verifyManagerLoginForm(appUrl);

    process.env.FIRESTORE_EMULATOR_HOST = environment.FIRESTORE_EMULATOR_HOST;
    process.env.FIREBASE_AUTH_EMULATOR_HOST = environment.FIREBASE_AUTH_EMULATOR_HOST;
    process.env.FIREBASE_ADMIN_PROJECT_ID = project;

    const { deleteApp, initializeApp } = await import("firebase-admin/app");
    const { getAuth } = await import("firebase-admin/auth");
    const { getFirestore } = await import("firebase-admin/firestore");
    adminApp = initializeApp({ projectId: project }, "security-dynamic-" + Date.now());
    const adminDb = getFirestore(adminApp);
    await verifyCompatibility(adminDb, appUrl);
    await verifyPayroll(adminDb, appUrl);
    await verifyShiftAtomicity(adminDb, appUrl);
    await verifyCalendarSubscriptionCleanup(
      adminDb,
      getAuth(adminApp),
      appUrl,
      urlFor(auth),
    );
    await deleteApp(adminApp);
    adminApp = null;
  } finally {
    if (adminApp) {
      const { deleteApp } = await import("firebase-admin/app");
      await deleteApp(adminApp).catch(() => undefined);
    }
    stop(appHandle);
    stop(emulatorHandle);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof DeferredError) {
    console.error("[security:emulator] DEFERRED: " + message);
    process.exitCode = 2;
  } else {
    console.error("[security:emulator] FAILED: " + message);
    process.exitCode = 1;
  }
});
