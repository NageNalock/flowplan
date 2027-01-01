// Client app addresses for this personal fork.
// The custom Electron desktop app is maintained in NageNalock/flowplan-desktop;
// upstream mobile store builds are diverged from this server fork.
export const DESKTOP_REPO_URL = "https://github.com/NageNalock/flowplan-desktop";
export const DOWNLOAD_URL = `${DESKTOP_REPO_URL}/releases`;
export const APP_STORE_URL = "https://apps.apple.com/app/id6825801344";
export const ANDROID_APK_URL = "https://flowplan.org/download/android.apk";

export type PhoneSystem = "ios" | "android";

// The phone or tablet a browser runs on, from its user agent (iPadOS
// names itself a Mac with a touch screen).
export function phoneSystem(
  userAgent: string,
  touchPoints = 0,
): PhoneSystem | null {
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Macintosh/.test(userAgent) && touchPoints > 1) return "ios";
  return null;
}
