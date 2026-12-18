#!/usr/bin/env node
/** Entry point for `npm run daemon -- <command>` and the installed boot service. */

import { main } from "./cli.ts";

main(process.argv.slice(2)).catch((err: unknown) => {
  console.error(`mistgram daemon: ${(err as Error).message}`);
  process.exitCode = 1;
});
