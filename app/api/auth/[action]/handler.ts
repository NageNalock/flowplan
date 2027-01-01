import { serverError } from "@/lib/request-context";
import { z } from "zod";
import { withRequestLocale } from "@/lib/content-locale";
import { after, NextResponse } from "next/server";
import { dispatchPush } from "@/lib/push";
import { cookies } from "next/headers";
import {
  appUrl,
  checkOrigin,
  cookieName,
  hash,
  issueSession,
  upsertUser,
  acceptPendingInvites,
  adminGroup,
  currentUser,
  endOtherSessions,
  HttpError,
} from "@/lib/auth";
import { one, run, transaction } from "@/lib/db";
import { ensureWorkspace } from "@/lib/seed";
import { command } from "@/lib/api";
import { appSignInReportLine } from "@/lib/app-sign-in-report";
import { readJsonLimited, readTextLimited } from "@/lib/request-body";
import { blockedRequest } from "@/lib/security-events";
import { provesApp } from "@/lib/app-devices";
import { removePassword, signInOverview } from "@/lib/identities";
import { confirmStep, sessionStartedAt, stepUpMethods } from "@/lib/step-up";
export const runtime = "nodejs";
import {
  changePassword,
  updateLocalProfile,
  passwordLogin,
  register,
  AccountExists,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
  localGroups,
  localLoginEnabled,
  issueDesktopLoginToken,
  takeDesktopLoginToken,
  resendVerification,
  isLocalAccount,
  setNewPassword,
} from "@/lib/local-auth";
import {
  PENDING_MAX_AGE,
  afterPassword,
  completeSignIn,
  confirmTotpSetup,
  disableTotp,
  regenerateRecoveryCodes,
  startTotpSetup,
  twoFactorStatus,
} from "@/lib/two-factor";
import { needsTwoFactorSetup, totpEnabled } from "@/lib/two-factor-policy";
import { requestLocale } from "@/lib/i18n-server";
import { translate } from "@/lib/i18n";
import {
  createDesktopCode,
  desktopPage,
  escapeHtml,
  isDesktopChallenge,
  redeemDesktopCode,
} from "@/lib/desktop-sign-in";
import { clientAddress } from "@/lib/client-address";
import { demoSignInAllowed } from "@/lib/e2e-build";
import { SIGNED_OUT_HEADERS } from "@/lib/sign-out";

const PENDING_COOKIE = "flowplan_2fa";
async function rememberPending(token: string) {
  (await cookies()).set(PENDING_COOKIE, token, {
    httpOnly: true,
    secure: appUrl().startsWith("https:"),
    sameSite: "strict",
    path: "/api/auth",
    maxAge: PENDING_MAX_AGE,
  });
}

async function signIn(userId: string, groups: string[], remember = false, app = false, authenticatedAt?: number | null) {
  const user = await one<{ disabled: number }>("SELECT disabled FROM users WHERE id=?", userId);
  if (!user || user.disabled) throw new HttpError(403, "Dieses Konto ist deaktiviert.");
  await acceptPendingInvites(userId);
  await ensureWorkspace(userId);
  await issueSession(userId, groups, undefined, { remember, sso: false, app, authenticatedAt });
}

const wantsRemember = (input: unknown) => !!input && typeof input === "object" && (input as { remember?: unknown }).remember === true;

export const GET = withRequestLocale(handleGET);
async function handleGET(
  req: Request,
  { params }: { params: Promise<{ action: string }> },
) {
  const { action } = await params;
  try {
    if (action === "desktop") {
      const params = new URL(req.url).searchParams,
        challenge = params.get("challenge"),
        locale = await requestLocale(),
        say = translate(locale);
      if (!isDesktopChallenge(challenge))
        return desktopPage(locale, {
          title: say("Link ungültig", "Invalid link"),
          text: say("Starte die Anmeldung noch einmal in der Flowplan-App.", "Start signing in again from the Flowplan app."),
        });
      const user = await currentUser();
      if (!user || user.demo || user.apiScope) {
        return NextResponse.redirect(new URL(`/?desktop=${challenge}`, appUrl()));
      }
      return desktopPage(locale, {
        title: say("Bei der Flowplan-App anmelden", "Sign in to the Flowplan app"),
        text: say(
          `Du bist als ${user.name} (${user.email}) angemeldet. Die Flowplan-App wird mit diesem Konto verbunden.`,
          `You are signed in as ${user.name} (${user.email}). The Flowplan app will use this account.`,
        ),
        body: `<form method="post" action="/api/auth/desktop"><input type="hidden" name="challenge" value="${escapeHtml(challenge)}"><button class="button">${say("In der App anmelden", "Sign in to the app")}</button></form><small>${say("Nicht gestartet? Dann schließe dieses Fenster einfach.", "Didn't start this? Just close this window.")}</small>`,
      });
    }
    if (action === "verify") {
      const token = new URL(req.url).searchParams.get("token") || "";
      const jar = await cookies();
      const confirmed = await verifyEmail(token, jar.get("flowplan_verify")?.value);
      if (confirmed?.setPassword) return NextResponse.redirect(new URL(`/reset?token=${confirmed.setPassword}&confirmed=1`, appUrl()));
      const userId = confirmed?.userId;
      const here = !!userId && jar.get("flowplan_verify")?.value === userId && !(await totpEnabled(userId));
      if (userId && here) {
        jar.delete("flowplan_verify");
        await signIn(userId, await localGroups(userId));
      }
      return NextResponse.redirect(
        new URL(
          userId
            ? (here || confirmed?.signedIn ? "/?verified=1" : "/?confirmed=1")
            : `/?authError=${encodeURIComponent(translate(await requestLocale())("Der Bestätigungslink ist abgelaufen. Melde dich an, um einen neuen zu bekommen.", "The confirmation link has expired. Sign in to get a new one."))}`,
          appUrl(),
        ),
      );
    }
    return NextResponse.json({ error: "Nicht gefunden" }, { status: 404 });
  } catch (e) {
    return NextResponse.redirect(
      new URL(
        `/?authError=${encodeURIComponent(e instanceof HttpError ? e.message : translate(await requestLocale().catch(() => "de" as const))("Anmeldung fehlgeschlagen. Bitte erneut versuchen.", "Sign-in failed. Please try again."))}`,
        appUrl(),
      ),
    );
  }
}

export const POST = withRequestLocale(handlePOST);
async function handlePOST(
  req: Request,
  { params }: { params: Promise<{ action: string }> },
) {
  try {
    const { action } = await params;
    if (action === "no-script") {
      const locale = await requestLocale(),
        say = translate(locale);
      const response = desktopPage(locale, {
        title: say("Die Seite wurde nicht vollständig geladen", "The page did not load completely"),
        text: say(
          "Für dieses Formular braucht Flowplan JavaScript, und das ist nicht angekommen. Lade die Seite neu und versuche es noch einmal.",
          "Flowplan needs JavaScript for this form, and it did not arrive. Reload the page and try again.",
        ),
        body: `<a class="button" href="/">${escapeHtml(say("Zurück zu Flowplan", "Back to Flowplan"))}</a>`,
      });
      return new Response(response.body, { status: 400, headers: response.headers });
    }
    await checkOrigin(req);
    if (action === "app-sign-in-report") {
      const line = appSignInReportLine(await readJsonLimited(req, 16_000).catch(() => null));
      if (line) console.warn(line);
      return new Response(null, { status: 204 });
    }
    if (action === "demo") {
      if (!demoSignInAllowed())
        throw new HttpError(403, "Demo-Anmeldung ist in Produktion deaktiviert.");
      const user = await upsertUser("local-development", "Alex Morgan", "alex@flowplan.local");
      await ensureWorkspace(user.id);
      await issueSession(user.id, [adminGroup()]);
      return NextResponse.json({ ok: true });
    }
    const locale = await requestLocale();
    if (action === "desktop-token") {
      const t = translate(locale);
      const user = await currentUser();
      if (!user || user.demo) throw new HttpError(401, t("Bitte melde dich an.", "Please sign in."));
      if (user.apiScope || user.twoFactorSetup || !localLoginEnabled() || !(await isLocalAccount(user.id)))
        throw new HttpError(403, t("Melde dich mit deinem lokalen Konto an, um ein Desktop-Token zu erstellen.", "Sign in with your local account to create a desktop token."));
      return NextResponse.json({ token: await issueDesktopLoginToken(user.id) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "desktop-token-redeem") {
      const t = translate(locale);
      const invalid = () => new HttpError(401, t("Das Desktop-Token ist ungültig, abgelaufen oder wurde bereits verwendet.", "The desktop token is invalid, expired, or has already been used."));
      if (!localLoginEnabled() || await blockedRequest(req.headers)) throw invalid();
      const { token } = (await readJsonLimited(req, 2_000) ?? {}) as { token?: unknown };
      await transaction(async () => {
        const userId = await takeDesktopLoginToken(token);
        if (!userId || !(await isLocalAccount(userId)) || await needsTwoFactorSetup(userId)) throw invalid();
        await signIn(userId, await localGroups(userId), true, true, 0);
      });
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "desktop") {
      const say = translate(locale),
        user = await currentUser(),
        challenge = new URLSearchParams(await readTextLimited(req, 4_000).catch(() => "")).get("challenge");
      if (!user || user.demo || user.apiScope || user.twoFactorSetup || !isDesktopChallenge(challenge))
        return desktopPage(locale, {
          title: say("Anmeldung abgelaufen", "Sign-in expired"),
          text: say("Starte die Anmeldung noch einmal in der Flowplan-App.", "Start signing in again from the Flowplan app."),
        });
      const code = await createDesktopCode(user.id, user.groups, challenge, await sessionStartedAt((await cookies()).get(cookieName)?.value));
      const link = `flowplan://sign-in?${new URLSearchParams({ server: new URL(appUrl()).origin, challenge, code })}`;
      return desktopPage(locale, {
        title: say("Zurück zur App", "Back to the app"),
        text: say(
          "Die Flowplan-App übernimmt die Anmeldung. Falls dein Browser fragt, erlaube das Öffnen der App.",
          "The Flowplan app takes over the sign-in. If your browser asks, allow it to open the app.",
        ),
        body: `<a class="button" href="${escapeHtml(link)}">${say("Flowplan-App öffnen", "Open the Flowplan app")}</a><small>${say("Danach kannst du dieses Fenster schließen. Der Link gilt eine Minute.", "You can close this window afterwards. The link is valid for one minute.")}</small><p class="code-hint"><small>${say("Öffnet sich die App nicht, kopiere diesen Code in das Feld „Code einfügen“ der App:", "If the app does not open, copy this code into the app's “Paste code” field:")}</small></p><div class="code-row"><code id="code">${escapeHtml(code)}</code><button type="button" class="copy" data-copy="code" data-label="${say("Kopieren", "Copy")}" data-done="${say("Kopiert", "Copied")}">${say("Kopieren", "Copy")}</button></div>`,
        refresh: link,
        copyScript: true,
      });
    }
    if (action === "desktop-redeem") {
      const { code, verifier } = (await readJsonLimited(req, 16_000).catch(() => null) ?? {}) as { code?: unknown; verifier?: unknown };
      const handoff = await redeemDesktopCode(code, verifier);
      if (!handoff)
        throw new HttpError(400, translate(locale)("Der Anmeldecode ist ungültig oder abgelaufen. Bitte erneut anmelden.", "The sign-in code is invalid or has expired. Please sign in again."));
      await signIn(handoff.userId, handoff.groups, true, await provesApp({ via: "handoff" }), handoff.authenticatedAt);
      return NextResponse.json({ ok: true });
    }
    const body = () =>
      readJsonLimited(req, 64_000).catch((e) => {
        if (e instanceof HttpError) throw e;
        return {};
      });
    const agent = req.headers.get("user-agent");
    if (action === "register") {
      let registered: Awaited<ReturnType<typeof register>>;
      const input = await body();
      try {
        registered = await register(input, locale, clientAddress(req.headers));
      } catch (e) {
        if (e instanceof AccountExists && e.noted) return NextResponse.json({ ok: true, pending: true, email: e.email });
        throw e;
      }
      const { user, groups, pending } = registered;
      if (pending) {
        (await cookies()).set("flowplan_verify", user.id, { httpOnly: true, secure: appUrl().startsWith("https:"), sameSite: "lax", path: "/api/auth", maxAge: 7 * 86400 });
        return NextResponse.json({ ok: true, pending: true, email: user.email });
      }
      await signIn(user.id, groups, false, await provesApp({ via: "form", userId: user.id, input, agent }));
      return NextResponse.json({ ok: true });
    }
    if (action === "verify-resend") {
      await resendVerification(await body(), locale);
      return NextResponse.json({ ok: true });
    }
    if (action === "password") {
      const input = await body();
      const { userId, groups } = await passwordLogin(input, clientAddress(req.headers), locale);
      const next = await afterPassword(userId, wantsRemember(input), locale);
      if ("pending" in next) {
        await rememberPending(next.pending);
        return NextResponse.json({ ok: true, twoFactor: true });
      }
      await signIn(userId, groups, wantsRemember(input), await provesApp({ via: "form", userId, input, agent }));
      return NextResponse.json({ ok: true });
    }
    if (action === "totp-login") {
      const jar = await cookies();
      const input = await body();
      const result = await completeSignIn(jar.get(PENDING_COOKIE)?.value, input, clientAddress(req.headers), locale);
      jar.delete(PENDING_COOKIE);
      await signIn(result.userId, result.groups, result.remember, await provesApp({ via: "form", userId: result.userId, input, agent }));
      return NextResponse.json({ ok: true });
    }
    if (action === "reset-request") {
      await requestPasswordReset(await body(), locale, clientAddress(req.headers));
      return NextResponse.json({ ok: true });
    }
    if (action === "reset") {
      await resetPassword(await body(), locale);
      return NextResponse.json({ ok: true });
    }
    if (["sign-in-methods", "password-remove", "password-set", "journal-pin-reset"].includes(action)) {
      const user = await currentUser();
      if (!user || user.demo || user.twoFactorSetup) throw new HttpError(401, translate(locale)("Bitte melde dich an.", "Please sign in."));
      if (user.apiScope) throw new HttpError(403, translate(locale)("Mit einem API-Token nicht möglich.", "Not possible with an API token."));
      const jar = await cookies();
      const sessionStart = await sessionStartedAt(jar.get(cookieName)?.value);
      const overview = async () => ({ ...(await signInOverview(user.id)), confirm: await stepUpMethods(user.id, sessionStart) });
      if (action === "sign-in-methods") return NextResponse.json(await overview(), { headers: { "Cache-Control": "no-store" } });
      const input = await body();
      const confirm = async () =>
        confirmStep(user.id, input, { address: clientAddress(req.headers), locale, sessionStart });
      if (action === "journal-pin-reset") {
        const { pageId } = z.object({ pageId: z.uuid() }).passthrough().parse(input);
        await confirm();
        const result = await command({ ...user, stepUp: true }, { action: "journal.lock", pageId, pin: null });
        after(dispatchPush);
        return NextResponse.json({ ok: true, ...(result && typeof result === "object" ? result : {}) });
      }
      if (action === "password-remove") {
        await confirm();
        await removePassword(user.id, locale);
      } else if (action === "password-set") {
        await confirm();
        await setNewPassword(user.id, (input as { next?: unknown }).next, locale);
      }
      return NextResponse.json({ ok: true, ...(await overview()) });
    }
    if (["two-factor", "totp-setup", "totp-confirm", "totp-disable", "totp-recovery"].includes(action)) {
      const user = await currentUser();
      if (!user || user.demo) throw new HttpError(401, translate(locale)("Bitte melde dich an.", "Please sign in."));
      if (user.apiScope) throw new HttpError(403, translate(locale)("Mit einem API-Token nicht möglich.", "Not possible with an API token."));
      const address = clientAddress(req.headers);
      if (action === "totp-setup") return NextResponse.json(await startTotpSetup(user, locale), { headers: { "Cache-Control": "no-store" } });
      if (action === "totp-confirm") {
        const result = await confirmTotpSetup(user.id, await body(), locale);
        await endOtherSessions(user.id);
        return NextResponse.json({ ...result, status: await twoFactorStatus(user.id) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (action === "totp-recovery")
        return NextResponse.json({ ...(await regenerateRecoveryCodes(user.id, await body(), address, locale)), status: await twoFactorStatus(user.id) }, { headers: { "Cache-Control": "no-store" } });
      if (action === "totp-disable") return NextResponse.json({ status: await disableTotp(user.id, await body(), address, locale) });
      return NextResponse.json({ status: await twoFactorStatus(user.id) });
    }
    if (["profile", "password-change"].includes(action)) {
      const user = await currentUser();
      if (!user || user.demo) throw new HttpError(401, translate(locale)("Bitte melde dich an.", "Please sign in."));
      if (user.apiScope) throw new HttpError(403, translate(locale)("Mit einem API-Token nicht möglich.", "Not possible with an API token."));
      if (action === "profile") await updateLocalProfile(user.id, await body(), locale);
      else if (action === "password-change") {
        const t = translate(locale);
        if (user.twoFactorSetup) throw new HttpError(403, t("Bitte richte zuerst die Zwei-Faktor-Anmeldung ein.", "Please set up two-factor sign-in first."));
        const sessionToken = (await cookies()).get(cookieName)?.value;
        if (!sessionToken) throw new HttpError(401, t("Bitte melde dich an.", "Please sign in."));
        await changePassword(user.id, sessionToken, await body(), locale);
      }
      return NextResponse.json({ ok: true });
    }
    if (action === "logout") {
      const jar = await cookies(),
        token = jar.get(cookieName)?.value;
      if (token) await run("DELETE FROM sessions WHERE token=?", hash(token));
      jar.delete(cookieName);
      return NextResponse.json({ ok: true }, { headers: SIGNED_OUT_HEADERS });
    }
    throw new HttpError(404, "Nicht gefunden");
  } catch (e) {
    if (!(e instanceof HttpError) && !(e instanceof z.ZodError)) console.error(e);
    return NextResponse.json(
      { error: e instanceof HttpError ? e.message : e instanceof z.ZodError ? "Ungültige Eingabe." : "Anmeldung fehlgeschlagen. Bitte erneut versuchen." },
      { status: e instanceof HttpError ? e.status : e instanceof z.ZodError ? 400 : serverError(e) },
    );
  }
}
