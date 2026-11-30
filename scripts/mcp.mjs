#!/usr/bin/env node
import { createJiti } from "jiti";
try { await (await createJiti(import.meta.url).import("../src/mcp.ts")).runMcp(); } catch(e) { console.error(e); process.exitCode=1; }
