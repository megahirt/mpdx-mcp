import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ZodRawShape, z } from 'zod';
import { createClient, type GqlClient } from './api/client.js';
import { ok, fail } from './tools/result.js';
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

export function buildServer(deps: Deps): McpServer {
  const server = new McpServer({ name: 'mpdx', version: '0.1.0' });
  const tool: ToolFn = (name, description, shape, handler, annotations = { readOnlyHint: true }) => {
    server.registerTool(name, { description, inputSchema: shape, annotations }, (async (args: any) => {
      try {
        return ok(await handler(args));
      } catch (err) {
        return fail(err);
      }
    }) as any);
  };
  for (const r of registrars) r(tool, deps);
  return server;
}

export async function serve(): Promise<void> {
  const server = buildServer({ client: createClient() });
  await server.connect(new StdioServerTransport());
}
