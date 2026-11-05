"use client";

import { FirebaseError } from "firebase/app";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  FormEvent,
  MouseEvent,
  Suspense,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  getIdTokenResult,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { auth } from "@/lib/firebase";
import { ArrowLeftIcon, BuildingIcon, KeyIcon, MailIcon } from "@/components/icons";
import {
  clearRememberedManagerLogin,
  managerLoginRememberDays,
  getRememberedLoginServerSnapshot,
  getRememberedManagerLoginSnapshot,
  parseRememberedManagerLoginSnapshot,
  rememberManagerLogin,
  subscribeRememberedLogin,
} from "@/lib/rememberedLogin";

const verificationEmailSentMessage =
  "確認メールを送信しました。メール内のリンクを開いてからログインしてください。";
const originBlockedMessage =
  "このURLからの認証は許可されていません。許可されたURLで開き直してください。";

const subscribeToHydration = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function getManagerAuthErrorMessage(
  error: unknown,
  phase: "sign-in" | "verification" | "password-reset",
) {
  if (error instanceof FirebaseError) {
    if (
      error.code.startsWith("auth/requests-from-referer-") &&
      error.code.endsWith("-are-blocked.")
    ) {
      return originBlockedMessage;
    }

    switch (error.code) {
      case "auth/network-request-failed":
      case "auth/timeout":
        return "認証サービスに接続できません。通信環境を確認して、もう一度お試しください。";
      case "auth/too-many-requests":
        return "ログインの試行回数が上限に達しました。時間をおいてもう一度お試しください。";
      case "auth/invalid-api-key":
      case "auth/app-not-authorized":
      case "auth/unauthorized-domain":
      case "auth/operation-not-allowed":
      case "auth/configuration-not-found":
        return "認証サービスの接続設定に問題があります。管理者にお問い合わせください。";
      case "auth/web-storage-unsupported":
        return "ブラウザーの保存領域を利用できません。別のブラウザーでお試しください。";
      case "auth/invalid-email":
        return "メールアドレスの形式を確認してください。";
      case "auth/invalid-credential":
      case "auth/user-not-found":
      case "auth/wrong-password":
      case "auth/missing-password":
        if (phase === "sign-in") {
          return "メールアドレスまたはパスワードが正しくありません。";
        }
    }
  }

  if (phase === "password-reset") {
    return "再設定メールを送信できませんでした。時間をおいてもう一度お試しください。";
  }

  return phase === "verification"
    ? "ログイン後の認証情報を確認できませんでした。もう一度ログインしてください。"
    : "ログインを完了できませんでした。時間をおいてもう一度お試しください。";
}

function VerificationEmailSentNotice() {
  const searchParams = useSearchParams();
  if (searchParams.get("verificationEmailSent") !== "1") return null;

  return (
    <p role="status" className="rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-700">
      {verificationEmailSentMessage}
    </p>
  );
}

function ManagerLoginContent() {
  const router = useRouter();
  const isHydrated = useSyncExternalStore(
    subscribeToHydration,
    getClientSnapshot,
    getServerSnapshot,
  );
  const rememberedLoginSnapshot = useSyncExternalStore(
    subscribeRememberedLogin,
    getRememberedManagerLoginSnapshot,
    getRememberedLoginServerSnapshot,
  );
  const rememberedLogin = useMemo(
    () => parseRememberedManagerLoginSnapshot(rememberedLoginSnapshot),
    [rememberedLoginSnapshot],
  );
  const [emailOverride, setEmailOverride] = useState<string | null>(null);
  const [shouldRememberLoginOverride, setShouldRememberLoginOverride] =
    useState<boolean | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const isBusy = !isHydrated || isSubmitting || isResettingPassword;
  const email = emailOverride ?? rememberedLogin?.email ?? "";
  const shouldRememberLogin =
    shouldRememberLoginOverride ?? rememberedLogin !== null;

  useEffect(() => {
    if (rememberedLoginSnapshot && !rememberedLogin) {
      clearRememberedManagerLogin();
    }
  }, [rememberedLogin, rememberedLoginSnapshot]);

  const handlePasswordReset = async (event: MouseEvent<HTMLButtonElement>) => {
    if (isBusy) return;
    const emailInput = event.currentTarget.form?.elements.namedItem("email");
    if (!(emailInput instanceof HTMLInputElement)) return;
    emailInput.value = emailInput.value.trim();
    if (!emailInput.reportValidity()) return;
    const submittedEmail = emailInput.value;

    setError("");
    setMessage("");
    setIsResettingPassword(true);
    const resetMessage =
      "入力したメールアドレスが登録されている場合、パスワード再設定メールが届きます。迷惑メールフォルダーも確認してください。";

    try {
      await sendPasswordResetEmail(auth, submittedEmail);
      setMessage(resetMessage);
    } catch (resetError) {
      // Keep the response identical for registered and unregistered addresses.
      if (
        resetError instanceof FirebaseError &&
        resetError.code === "auth/user-not-found"
      ) {
        setMessage(resetMessage);
      } else {
        console.warn("Manager password reset failed", {
          code: resetError instanceof FirebaseError ? resetError.code : "unknown",
        });
        setError(getManagerAuthErrorMessage(resetError, "password-reset"));
      }
    } finally {
      setIsResettingPassword(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isBusy) return;
    setError("");
    setMessage("");
    setIsSubmitting(true);

    const formData = new FormData(event.currentTarget);
    const submittedEmail = String(formData.get("email") ?? "").trim();
    const submittedPassword = String(formData.get("password") ?? "");
    let didSignIn = false;

    try {
      const userCredential = await signInWithEmailAndPassword(
        auth,
        submittedEmail,
        submittedPassword,
      );
      didSignIn = true;
      await userCredential.user.reload();
      const tokenResult = await getIdTokenResult(userCredential.user, true);
      const isEmailVerified =
        userCredential.user.emailVerified ||
        tokenResult.claims.email_verified === true;

      if (!isEmailVerified) {
        await signOut(auth);
        setMessage(
          "メール確認がまだ完了していません。確認リンクを開いてから、もう一度ログインしてください。",
        );
        return;
      }

      if (shouldRememberLogin) {
        rememberManagerLogin({ email: submittedEmail });
      } else {
        clearRememberedManagerLogin();
      }
      router.push("/manager/select-organization");
    } catch (loginError) {
      console.warn("Manager login failed", {
        code: loginError instanceof FirebaseError ? loginError.code : "unknown",
        phase: didSignIn ? "verification" : "sign-in",
      });
      setError(
        getManagerAuthErrorMessage(loginError, didSignIn ? "verification" : "sign-in"),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-6 py-10 text-slate-950">
      <section className="w-full max-w-[460px] rounded-2xl border border-slate-200 bg-white px-8 py-10 shadow-sm">
        <Link
          href="/login"
          className="mb-8 inline-flex items-center gap-2 text-sm font-semibold text-slate-600 transition hover:text-slate-950"
        >
          <ArrowLeftIcon className="size-4" />
          利用者選択へ
        </Link>

        <div className="mx-auto mb-8 flex size-20 items-center justify-center rounded-2xl bg-slate-100 text-slate-950">
          <BuildingIcon className="size-9" />
        </div>

        <div className="mb-8 text-center">
          <h1 className="text-3xl font-bold">管理者ログイン</h1>
          <p className="mt-3 text-sm text-slate-500">
            メールアドレスとパスワードを入力
          </p>
        </div>

        <form method="post" className="flex flex-col gap-5" onSubmit={handleSubmit}>
          <label className="flex flex-col gap-2 text-sm font-semibold">
            メールアドレス
            <span className="flex h-12 items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 focus-within:border-blue-400 focus-within:ring-4 focus-within:ring-blue-100">
              <MailIcon className="size-5 text-slate-400" />
              <input
                name="email"
                type="email"
                value={email}
                onChange={(event) => setEmailOverride(event.target.value)}
                required
                autoComplete="username"
                className="h-full min-w-0 flex-1 bg-transparent outline-none"
              />
            </span>
          </label>

          <label className="flex flex-col gap-2 text-sm font-semibold">
            パスワード
            <span className="flex h-12 items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 focus-within:border-blue-400 focus-within:ring-4 focus-within:ring-blue-100">
              <KeyIcon className="size-5 text-slate-400" />
              <input
                name="password"
                type="password"
                required
                autoComplete="current-password"
                className="h-full min-w-0 flex-1 bg-transparent outline-none"
              />
            </span>
          </label>

          <button
            type="button"
            onClick={handlePasswordReset}
            disabled={isBusy}
            className="self-start text-sm font-semibold text-blue-600 transition hover:text-blue-700 disabled:cursor-not-allowed disabled:text-slate-400"
          >
            {isResettingPassword ? "再設定メールを送信中" : "パスワードを忘れた場合"}
          </button>

          <label className="flex items-center gap-3 text-sm font-semibold text-slate-600">
            <input
              type="checkbox"
              checked={shouldRememberLogin}
              onChange={(event) => {
                const checked = event.target.checked;
                setShouldRememberLoginOverride(checked);
                if (!checked) {
                  setEmailOverride(email);
                  clearRememberedManagerLogin();
                }
              }}
              className="size-4 accent-blue-600"
            />
            ログイン情報を保存する（メールアドレスのみ・{managerLoginRememberDays}日間）
          </label>

          {message ? (
            <p
              role="status"
              className="rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-700"
            >
              {message}
            </p>
          ) : (
            <Suspense fallback={null}>
              <VerificationEmailSentNotice />
            </Suspense>
          )}
          {!isHydrated && (
            <p role="status" className="text-sm text-slate-500">
              ログイン画面を準備しています。進まない場合は画面を再読み込みしてください。
            </p>
          )}
          <noscript>
            <p className="text-sm text-red-700">
              ログインにはJavaScriptが必要です。ブラウザーの設定を確認してください。
            </p>
          </noscript>
          {error && (
            <p
              role="alert"
              className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              {error}
              {process.env.NODE_ENV === "development" && error === originBlockedMessage && (
                <a
                  href="http://localhost:3000/login/manager"
                  className="mt-2 block font-semibold underline underline-offset-2"
                >
                  localhostで開き直す
                </a>
              )}
            </p>
          )}

          <div className="flex items-center justify-between gap-4 pt-2">
            <Link
              href="/signup/manager"
              className="text-sm font-semibold text-blue-600 transition hover:text-blue-700"
            >
              新規登録
            </Link>
            <button
              type="submit"
              disabled={isBusy}
              className="h-11 min-w-28 rounded-xl bg-slate-950 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {!isHydrated ? "準備中" : isSubmitting ? "確認中" : "次へ"}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

export default function ManagerLoginPage() {
  return (
    <Suspense>
      <ManagerLoginContent />
    </Suspense>
  );
}
