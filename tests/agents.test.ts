import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-test-"));
const { id, one, run } = await import("../lib/db");
const { createWorkspace } = await import("../lib/seed");
const { readableFile } = await import("../lib/file-access");
const {
  appendAgentTurn,
  cancelAgentTask,
  createAgentTask,
  deleteAgentNode,
  deleteAgentTask,
  getAgentsOverview,
  getAgentTaskDetail,
  retryAgentTask,
  runnerClaimNextTurn,
  runnerCompleteTurn,
  runnerHeartbeat,
  runnerReportProgress,
  saveAgentTaskAsNote,
  storeAgentUpload,
} = await import("../lib/agents");

async function makeUser(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } as Identity;
}

test("Remote Agents lifecycle: heartbeat, dispatch, attachments, multi-turn resume, cancel, retry, save-note, and strict owner isolation", async () => {
  const owner = await makeUser("agent-owner");
  const teammate = await makeUser("agent-teammate");
  const wid = await createWorkspace(owner.id, "Agent Space");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,'editor')", wid, teammate.id);

  // 1. Runner heartbeat registers node with capabilities
  const hb = await runnerHeartbeat(owner, {
    workspaceId: wid,
    nodeId: "node-home-1",
    name: "Home Studio Mac",
    platform: "darwin-arm64",
    appVersion: "2.0.8",
    status: "idle",
    capabilities: {
      agents: [
        {
          kind: "codex",
          label: "Codex",
          available: true,
          defaultModel: "gpt-test",
          defaultEffort: "high",
          models: [{ id: "gpt-test", label: "GPT Test" }],
          efforts: ["", "low", "medium", "high", "xhigh", "max"],
          supportsImages: true,
          supportsResume: true,
        },
      ],
      workspaces: [{ id: "ws1", label: "Notes", path: "/example/notes" }],
      proxy: { mode: "auto", active: true, label: "System proxy" },
    },
  });
  assert.equal(hb.node.online, true);
  assert.equal(hb.node.name, "Home Studio Mac");

  // Teammate in the same workspace cannot see owner's nodes or tasks
  const teammateOverview = await getAgentsOverview(teammate, { workspaceId: wid });
  assert.equal(teammateOverview.nodes.length, 0);
  assert.equal(teammateOverview.tasks.length, 0);

  // 2. Upload input image before task creation, then dispatch task
  const inputImg = await storeAgentUpload(owner, {
    workspaceId: wid,
    direction: "input",
    file: { name: "sketch.png", mime: "image/png", content: Buffer.from("png-bytes-in") },
  });
  assert.equal(inputImg.isImage, true);
  await assert.doesNotReject(() => readableFile(owner, inputImg.fileId));
  await assert.rejects(() => readableFile(teammate, inputImg.fileId));

  const created = await createAgentTask(owner, {
    workspaceId: wid,
    nodeId: "node-home-1",
    title: "Draw system architecture",
    prompt: "Please draw an architecture diagram based on this sketch.",
    agentKind: "codex",
    scene: "draw",
    model: "gpt-test",
    effort: "high",
    workdir: "/example/notes",
    timeoutSec: 900,
    inputFileIds: [inputImg.fileId],
  });
  assert.equal(created.task.status, "queued");
  assert.equal(created.turns.length, 1);
  assert.equal(created.turns[0].attachments.length, 1);

  // 3. Runner claims turn atomically
  const claimed = await runnerClaimNextTurn(owner, { workspaceId: wid, nodeId: "node-home-1" });
  assert.ok(claimed.turn);
  assert.equal(claimed.task?.id, created.task.id);
  assert.equal(claimed.inputAttachments.length, 1);
  assert.equal(claimed.inputAttachments[0].fileId, inputImg.fileId);

  // Second claim sees empty queue
  const claimedAgain = await runnerClaimNextTurn(owner, { workspaceId: wid, nodeId: "node-home-1" });
  assert.equal(claimedAgain.turn, null);

  // 4. Progress reporting and session_id persistence
  const prog = await runnerReportProgress(owner, {
    workspaceId: wid,
    nodeId: "node-home-1",
    taskId: created.task.id,
    turnId: claimed.turn.id,
    progressText: "Generating diagram...",
    sessionId: "thread-abc-123",
  });
  assert.equal(prog.shouldCancel, false);

  // 5. Upload output image and complete turn
  const outputImg = await storeAgentUpload(owner, {
    workspaceId: wid,
    taskId: created.task.id,
    turnId: claimed.turn.id,
    direction: "output",
    file: { name: "diagram.png", mime: "image/png", content: Buffer.from("png-bytes-out") },
  });
  await runnerCompleteTurn(owner, {
    workspaceId: wid,
    nodeId: "node-home-1",
    taskId: created.task.id,
    turnId: claimed.turn.id,
    status: "completed",
    responseMarkdown: `Done!\n\n![Architecture](/api/files/${outputImg.fileId})`,
    sessionId: "thread-abc-123",
    summary: { durationMs: 4200, outputTokens: 120 },
    outputFileIds: [outputImg.fileId],
  });

  const afterDone = await getAgentTaskDetail(owner, { workspaceId: wid, taskId: created.task.id });
  assert.equal(afterDone.task.status, "completed");
  assert.equal(afterDone.task.sessionId, "thread-abc-123");
  assert.equal(afterDone.task.outputImageCount, 1);

  // 6. Save task as Flowplan Note (clones images cleanly onto the new note page)
  const saved = await saveAgentTaskAsNote(owner, { workspaceId: wid, taskId: created.task.id });
  assert.ok(saved.pageId);
  const pageFiles = await one<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM files WHERE page_id=?", saved.pageId);
  assert.equal(Number(pageFiles?.cnt || 0), 2);

  // 7. Follow-up turn keeps session_id when using same agent, then cancel + recoverStale + retry
  const turn2 = await appendAgentTurn(owner, {
    workspaceId: wid,
    taskId: created.task.id,
    prompt: "Refine colors to dark mode.",
  });
  assert.equal(turn2.turns.length, 2);
  assert.equal(turn2.task.sessionId, "thread-abc-123");

  const claimed2 = await runnerClaimNextTurn(owner, { workspaceId: wid, nodeId: "node-home-1" });
  assert.ok(claimed2.turn);

  // Cancel while running sets cancelling, progress reports shouldCancel=true
  await cancelAgentTask(owner, { workspaceId: wid, taskId: created.task.id });
  const progCancel = await runnerReportProgress(owner, {
    workspaceId: wid,
    nodeId: "node-home-1",
    taskId: created.task.id,
    turnId: claimed2.turn.id,
  });
  assert.equal(progCancel.shouldCancel, true);

  // Simulate runner restart recovering stale running/cancelling turn
  const recoveredHb = await runnerHeartbeat(owner, {
    workspaceId: wid,
    nodeId: "node-home-1",
    name: "Home Studio Mac",
    recoverStale: true,
  });
  assert.equal(recoveredHb.recovered, 1);

  const afterRecover = await getAgentTaskDetail(owner, { workspaceId: wid, taskId: created.task.id });
  assert.equal(afterRecover.task.status, "failed");

  // Retry re-queues latest turn
  const retried = await retryAgentTask(owner, { workspaceId: wid, taskId: created.task.id });
  assert.equal(retried.task.status, "queued");
  assert.equal(retried.turns[1].status, "queued");

  // Delete task and node cleanly
  await deleteAgentTask(owner, { workspaceId: wid, taskId: created.task.id });
  await assert.rejects(() => getAgentTaskDetail(owner, { workspaceId: wid, taskId: created.task.id }));
  await deleteAgentNode(owner, { workspaceId: wid, nodeId: "node-home-1" });
});
