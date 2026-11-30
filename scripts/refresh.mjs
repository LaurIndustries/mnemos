#!/usr/bin/env node
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
try {
  const { main } = await jiti.import("../src/refresh/cli.ts");
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Refresh failed");
  process.exitCode = 1;
}
