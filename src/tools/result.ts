import { AuthError, ApiError } from '../api/client.js';

export interface ToolResult { [k: string]: unknown; content: { type: 'text'; text: string }[]; isError?: boolean }

export const ok = (data: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });

export function fail(err: unknown): ToolResult {
  let text: string;
  if (err instanceof AuthError || err instanceof ApiError) text = err.message;
  else if (err instanceof Error) text = `${err.name === 'Error' ? 'Error' : err.name}: ${err.message}`;
  else text = String(err);
  return { content: [{ type: 'text', text }], isError: true };
}
