export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { quietUnconfiguredLocalStorage } = await import("./lib/node-web-storage");
    quietUnconfiguredLocalStorage();
  }
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { buildInfo, versionLine } = await import("./lib/build-info");
    console.log(versionLine());
    const { startInstance } = await import("./lib/cluster/runtime");
    await startInstance({ version: buildInfo().version || null });
    await import("./lib/i18n-catalogs-server");
    const { startOpening } = await import("./lib/db-driver");
    await startOpening();
    try {
      const { setupHint, setupWarning } = await import("./lib/local-auth");
      const warning = await setupWarning();
      if (warning) console.warn(warning);
      const hint = await setupHint();
      if (hint) console.log(hint);
    } catch (e) {
      console.error("Setup check failed:", (e as Error)?.message);
    }
    const { warnUnverifiedTlsOnce } = await import("./lib/tls-trust");
    warnUnverifiedTlsOnce();
    const { startPushWorker, dispatchPush } = await import("./lib/push");
    startPushWorker();
    const { startReminderWorker } = await import("./lib/date-reminders");
    await startReminderWorker(() => void dispatchPush());
    const { startTaskWorker } = await import("./lib/doc-tasks");
    await startTaskWorker(() => void dispatchPush());
    const { startSearchWorker } = await import("./lib/search-index");
    startSearchWorker();
    const { startFileTextWorker } = await import("./lib/file-text");
    startFileTextWorker();
    const { startRetentionWorker } = await import("./lib/version-history");
    await startRetentionWorker();
    const { startMailWorker } = await import("./lib/mail");
    startMailWorker();
    const { startBackupWorker } = await import("./lib/scheduled-backup");
    startBackupWorker();
    const { startAiWorker } = await import("./lib/ai/database");
    startAiWorker();
    // Home Pulse Strip server-side pull scheduler (lib/pulse-pull.ts).
    const { startPulseWorker } = await import("./lib/pulse-pull");
    startPulseWorker();
  }
}

export async function onRequestError(error: unknown) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { noteRequestError, requestContext } = await import("./lib/request-context");
  if (requestContext()) noteRequestError(error);
}
