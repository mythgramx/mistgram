#!/usr/bin/env node
/**
 * `npx --yes mistgram` — ACP agent over stdio.
 *
 * stdout belongs to the protocol, so anything that would log there goes to stderr instead.
 * The backend is TypeScript with no build step; tsx registers the loader in-process.
 */
import { register } from "tsx/esm/api";

console.log = console.error;
console.info = console.error;
console.warn = console.error;

register();
await import("../src/acp/main.ts");
