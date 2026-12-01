import type { Plugin } from "@opencode/plugin";
import { GraphClient } from "./api.js";
import { executeOntologyEdit, ontologyEditTool } from "./ontology-editor.js";
import { toolDescription, toolParameters } from "./tool-contract.js";
// OpenCode 2's Plugin.define returns its argument unchanged. Use its published
// type without bundling a second copy of the host SDK and its tooling.
export default {
  id: "mnemos",
  setup(ctx) {
    const client = new GraphClient();
    ctx.tool.transform((tools) => {
      tools.add({
        name: "knowledge_graph", description: toolDescription,
        input: JSON.parse(JSON.stringify(toolParameters)),
        async execute(input, context) {
          const result = await client.execute(input, ctx.location.directory, context.signal);
          return { content: result.content };
        },
      });
      tools.add({
        name: ontologyEditTool.name, description: ontologyEditTool.description,
        input: ontologyEditTool.inputSchema,
        async execute(input, context) { return executeOntologyEdit(input, context.signal, ctx.location.directory); },
      });
    });
    return () => client.close();
  },
} satisfies Plugin.Plugin;
