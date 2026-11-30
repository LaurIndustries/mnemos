import { createJiti } from "jiti";
const core = await createJiti(import.meta.url).import("./api.ts");
export const GraphClient = core.GraphClient;
