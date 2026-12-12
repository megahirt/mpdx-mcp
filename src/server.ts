import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ZodRawShape, z } from 'zod';
import { createClient, type GqlClient } from './api/client.js';
import { ok, fail, type ToolResult } from './tools/result.js';
import { readToken } from './auth/token.js';
import { expiryWarning } from './auth/notices.js';
import { isExtension } from './runtime.js';
import { registerAccountTools } from './tools/account.js';
import { registerQueryTools } from './tools/query.js';
import { registerContactTools } from './tools/contacts.js';
import { registerGivingTools } from './tools/giving.js';
import { registerIssueTools } from './tools/issues.js';
import { registerWriteTools } from './tools/writes.js';
import { registerDonationTools } from './tools/donations.js';
import { registerReportTools } from './tools/reports.js';

export interface Deps { client: GqlClient }

export type ToolFn = <S extends ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<unknown> | unknown,
  annotations?: ToolAnnotations,
) => void;

export type Registrar = (tool: ToolFn, deps: Deps) => void;

const registrars: Registrar[] = [registerAccountTools, registerQueryTools, registerContactTools, registerGivingTools, registerIssueTools, registerDonationTools, registerReportTools, registerWriteTools];

/** Runs a tool handler and shapes its result; in the extension, adds a heads-up when the token expires soon. */
export function wrapHandler(handler: (args: any) => Promise<unknown> | unknown, env: NodeJS.ProcessEnv = process.env) {
  return async (args: any): Promise<ToolResult> => {
    let result: ToolResult;
    try {
      result = ok(await handler(args));
    } catch (err) {
      return fail(err);
    }
    if (isExtension(env)) {
      const warning = expiryWarning(await readToken({ env }).catch(() => null));
      if (warning) result.content.unshift({ type: 'text', text: warning });
    }
    return result;
  };
}

export function buildServer(deps: Deps): McpServer {
  const server = new McpServer({ name: 'mpdx', version: '0.1.0' });
  const tool: ToolFn = (name, description, shape, handler, annotations = { readOnlyHint: true }) => {
    server.registerTool(name, { description, inputSchema: shape, annotations }, wrapHandler(handler) as any);
  };
  for (const r of registrars) r(tool, deps);
  return server;
}

export async function serve(): Promise<void> {
  const server = buildServer({ client: createClient() });
  await server.connect(new StdioServerTransport());
}
