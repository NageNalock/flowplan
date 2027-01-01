"use client";
// Settings → Benachrichtigungen: kinds per channel, the sound in the open
// app, chat apps, the weekly digest and push on this device. Every switch saves at once; the state
// shows next to it.
import { NotificationSettings } from "../../notification-settings";
import { WeeklyDigestSettings } from "../../weekly-digest-settings";
import { NotificationSoundSettings } from "../../notification-sound-settings";
import PushSettings from "../../push-settings";
import { useUserSettings } from "../user-context";
import { NotificationPreview } from "../previews";

export default function NotificationsSection() {
  const { boot, mutate } = useUserSettings();
  return (
    <>
      <NotificationPreview />
      {boot.notificationPrefs && (
        <NotificationSettings
          prefs={boot.notificationPrefs}
          messenger={false}
          admin={!!boot.user.isAdmin}
          threshold={boot.incidentThreshold}
          onThreshold={(threshold) => mutate({ action: "notification.prefs", kind: "incident", ...boot.notificationPrefs!.incident, threshold })}
          onReset={() => mutate({ action: "notification.reset" })}
          onChange={(kind, value) => mutate({ action: "notification.prefs", kind, ...value })}
        />
      )}
      <NotificationSoundSettings save={mutate} />
      <WeeklyDigestSettings prefs={boot.weeklyDigest} ai={boot.ai} mail={!!boot.instance?.mail} save={mutate} />
      <PushSettings group />
    </>
  );
}
