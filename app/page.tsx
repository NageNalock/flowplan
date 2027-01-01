import { currentUser } from "@/lib/auth";
import type { Bootstrap } from "@/lib/types";
import { legalLinks } from "@/lib/legal-links";
import { bootstrap } from "@/lib/api";
import { ensureWorkspace } from "@/lib/seed";
import { withContentLocale } from "@/lib/content-locale";
import { rememberLocale } from "@/lib/user-locale";
import { requestLocale } from "@/lib/i18n-server";
import { AppEntry } from "@/components/app-entry";
import { phoneUserAgent } from "@/lib/start-screen";
import { cookies, headers } from "next/headers";
import { WORKSPACE_COOKIE, lastWorkspace } from "@/lib/last-workspace";
import { LAYOUT_COOKIE, parseLayout } from "@/lib/layout-cookie";
import { sourceUrl } from "@/lib/about";
import { instanceSettings } from "@/lib/instance-settings";
import { authFrame } from "@/lib/auth-frame";
import { SecondFactorRequired, SignIn as Login } from "@/components/sign-in-entry";
import { loginOptions } from "@/lib/local-auth";
export const dynamic = "force-dynamic";
export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ authError?: string; useTemplate?: string; invite?: string; join?: string; confirmed?: string; setup?: string }>;
}) {
  const user = await currentUser();
  if (!user)
    return (
      <Login
        legal={legalLinks()}
        {...await loginOptions((await searchParams).setup, (await searchParams).invite)}
        error={(await searchParams).authError}
        notice={(await searchParams).confirmed ? "confirmed" : undefined}
        instanceName={(await instanceSettings()).name}
        sourceUrl={sourceUrl()}
      />
    );
  if (user.twoFactorSetup) return <SecondFactorRequired name={user.name} {...await authFrame()} />;
  const locale = await requestLocale();
  await rememberLocale(user.id, locale);
  await withContentLocale(locale, async () => await ensureWorkspace(user.id));
  const { useTemplate } = await searchParams;
  const jar = await cookies();
  const remembered = lastWorkspace(jar.get(WORKSPACE_COOKIE)?.value);
  const head = await headers();
  const initial = (await bootstrap(user, remembered, head.get("user-agent"))) as unknown as Bootstrap;
  const startGate = initial.startScreen === "capture" && !useTemplate && phoneUserAgent(head.get("user-agent"), head.get("sec-ch-ua-mobile"));
  return (
    <AppEntry
      startGate={startGate}
      maintenance={null}
      initial={initial as never}
      layout={parseLayout(jar.get(LAYOUT_COOKIE)?.value)}
      useTemplate={
        useTemplate && (/^[0-9a-f-]{36}$/i.test(useTemplate) || /^starter:[A-Za-z]{1,40}$/.test(useTemplate))
          ? useTemplate
          : undefined
      }
    />
  );
}
