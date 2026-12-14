import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { TerminalSession } from "./index.ts";
import { sleep } from "../util/async.ts";

test("terminal session executes commands with a real tty", async () => {
  if (process.platform === "win32") return;
  const session = new TerminalSession("test-terminal", { cwd: process.cwd(), cols: 80, rows: 24 });
  let output = "";
  const detach = session.attach(
    (chunk) => {
      output += chunk;
    },
    () => {},
  );

  try {
    await sleep(300);
    session.write("printf '__MISTGRAM_TERMINAL__\\n'; tty\n");

    const deadline = Date.now() + 10_000;
    while (!output.includes("__MISTGRAM_TERMINAL__") && Date.now() < deadline) {
      await sleep(100);
    }
    assert.match(output, /__MISTGRAM_TERMINAL__/);

    const hasScript = ["/usr/bin/script", "/bin/script", "/usr/local/bin/script"].some((path) => existsSync(path));
    if (hasScript) assert.match(output, /\/dev\/(?:pts|ttys)/);
  } finally {
    detach();
    session.dispose();
  }
});
