#!/usr/bin/env node
import { createJiti } from "jiti";
try {
  const { main } = await createJiti(import.meta.url).import("../src/cli.ts");
  await main(process.argv.slice(2));
} catch (error) {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
}
