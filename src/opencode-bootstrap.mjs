import { createJiti } from "jiti";
export default (await createJiti(import.meta.url).import("./opencode.ts")).default;
