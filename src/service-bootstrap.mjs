// Runtime dependency, independent of Pi's loader and development-only tsx.
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
try {
  const { runService } = await jiti.import("./service.ts");
  await runService(process.argv[2], process.argv[3]);
} catch (error) {
  process.send?.({ error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
