import { expect, test } from "@playwright/test";

test("a personal home opens today's checklist and keeps edits on the selected day", async ({ page }) => {
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const workspaceId = boot.workspace.id as string;
  const spaceId = boot.spaces[0].id as string;
  const write = async (path: string, data: Record<string, unknown>) => {
    const response = await page.request.post(path, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const call = (name: string, args: Record<string, unknown>) =>
    write("/api/mcp/desktop", { name, arguments: args });
  const view = {
    id: "calendar",
    name: "Kalender",
    type: "calendar",
    dateField: "date",
    filters: [],
    sorts: [],
    calendar: { mode: "month", timeZone: "UTC", showDayDocument: true },
  };
  const database = await call("create_database", {
    workspaceId, spaceId, title: "Tagesplan",
    fields: [
      { id: "title", name: "Name", type: "text" },
      { id: "date", name: "Datum", type: "date" },
    ],
    views: [view],
  });
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
  const createDay = (day: string, check: string) =>
    call("create_record", {
      databaseId: database.id,
      properties: { title: day, date: day },
      document: `- [ ] ${check}`,
    });
  const current = await createDay(today, "Heute abhaken");
  const previous = await createDay(yesterday, "Gestern offen lassen");
  const seed = await call("create_record", {
    databaseId: database.id, properties: { title: "Tagesvorlage" }, document: "- [ ] Neue Checkliste",
  });
  const template = await call("save_record_template", {
    databaseId: database.id, recordId: seed.id, name: "Tagesvorlage", makeDefault: true,
  });
  await call("set_database_automation", {
    databaseId: database.id,
    automation: {
      id: "daily", trigger: { type: "schedule", freq: "daily", time: "00:00", timeZone: "UTC" },
      actions: [{ type: "create", template: template.templateId, dates: { date: 0 } }],
    },
  });
  const home = await call("create_page", {
    workspaceId, spaceId, title: "Mein Tagesplan",
  });
  await call("embed_database", { pageId: home.id, databaseId: database.id });
  await call("set_home_page", { workspaceId, pageId: home.id });

  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`#page=${home.id}$`));
  const calendar = page.locator(".linked-database .calendar-view");
  const agenda = calendar.locator(".calendar-agenda");
  const task = agenda.getByRole("checkbox");
  await expect(agenda).toContainText("Heute abhaken");
  await task.check();
  await calendar.locator(`.calendar-day[data-day="${yesterday}"] > button`).click();
  await expect(agenda).toContainText("Gestern offen lassen");
  await expect(task).not.toBeChecked();

  const rowHtml = async (id: string) =>
    (await (await page.request.get(`/api/pages/${database.id}/rows/${id}`)).json()).html as string;
  await expect.poll(() => rowHtml(current.id)).toContain('data-checked="true"');
  expect(await rowHtml(previous.id)).toContain('data-checked="false"');

  await page.goto(`/#page=${database.id}`);
  await page.locator(".main-nav").getByRole("button", { name: "Startseite", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#page=${home.id}$`));
  await expect(agenda).toContainText("Heute abhaken");
  await expect(task).toBeChecked();
});
