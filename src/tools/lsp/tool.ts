import { z } from "zod";
import { defineTool } from "../types.ts";
import { LSP_OPERATIONS, runLspOperation } from "../../lsp/index.ts";

export const schema = z.object({
  operation: z.enum(LSP_OPERATIONS).describe("The LSP operation to perform."),
  filePath: z.string().min(1).describe("The absolute path to the file (relative paths are rejected)."),
  line: z.number().int().min(1).describe("The 1-based line number."),
  character: z.number().int().min(1).describe("The 1-based character offset."),
  query: z
    .string()
    .min(1)
    .optional()
    .describe("Optional symbol name for workspaceSymbol. When omitted, the identifier under the cursor is used."),
});

export const lspTool = defineTool({
  name: "lsp",
  description:
    "Interact with Language Server Protocol (LSP) servers to get code intelligence features. Supported operations: goToDefinition, findReferences, hover, documentSymbol, workspaceSymbol, goToImplementation, prepareCallHierarchy, incomingCalls, outgoingCalls. All operations require an absolute file path plus a 1-based line and character offset. workspaceSymbol optionally accepts a query; when omitted the identifier under the cursor is used. An LSP server must be installed/configured for the file type.",
  schema,
  readOnly: true,
  async execute(args, ctx) {
    return runLspOperation(args, ctx);
  },
});
