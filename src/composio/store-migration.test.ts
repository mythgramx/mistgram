import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mist-connector-migration-"));
process.env.MISTGRAM_ROOT = root;
const legacyDir = join(root, ".mistgram", "connectors");
await mkdir(legacyDir, { recursive: true });
await writeFile(
  join(legacyDir, "connectors.json"),
  JSON.stringify({
    version: 1,
    apiKey: "comp_legacy",
    userId: "legacy-user",
    subAgentAccess: true,
    connectors: {
      gmail: {
        allowSubAgents: true,
        enabled: true,
        connectedAccountId: "ca_gmail",
        status: "ACTIVE",
        connectedAt: 123,
        alias: "Gmail",
      },
      slack: {
        allowSubAgents: false,
        enabled: false,
        connectedAccountId: null,
        status: null,
        connectedAt: null,
        alias: null,
      },
    },
    updatedAt: 456,
  }),
  "utf8",
);

const { ensureDatadir } = await import("../datadir/index.ts");
ensureDatadir();
const { db } = await import("../db/index.ts");
await db.init();
const { ensureConnectorsStore, connectorsStorePath } = await import("./store.ts");

after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("migrates the legacy connectors JSON into SQLite and removes the data directory", async () => {
  const store = await ensureConnectorsStore();
  assert.equal(store.apiKey, "comp_legacy");
  assert.equal(store.userId, "legacy-user");
  assert.equal(store.subAgentAccess, true);
  assert.equal(store.updatedAt, 456);
  assert.equal(store.connectors.gmail.status, "ACTIVE");
  assert.equal(store.connectors.gmail.allowSubAgents, true);
  assert.equal(store.connectors.slack.enabled, false);
  assert.equal(existsSync(legacyDir), false);
  assert.match(connectorsStorePath(), /db[\\/]mistgram\.sqlite$/);

  const settings = await db.get<{ api_key: string; user_id: string; sub_agent_access: number }>(
    "SELECT api_key, user_id, sub_agent_access FROM connector_settings WHERE id = 1",
  );
  assert.equal(settings?.api_key, "comp_legacy");
  assert.equal(settings?.user_id, "legacy-user");
  assert.equal(settings?.sub_agent_access, 1);

  const rows = await db.all<{ slug: string; status: string | null; allow_sub_agents: number }>(
    "SELECT slug, status, allow_sub_agents FROM connectors ORDER BY slug",
  );
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { slug: "gmail", status: "ACTIVE", allow_sub_agents: 1 },
      { slug: "slack", status: null, allow_sub_agents: 0 },
    ],
  );
});
