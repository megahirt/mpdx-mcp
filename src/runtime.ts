/** True when running as the Claude Desktop extension (the manifest sets MPDX_MCP_EXTENSION=1). */
export const isExtension = (env: NodeJS.ProcessEnv = process.env): boolean => env.MPDX_MCP_EXTENSION === '1';

/**
 * Whether the tools that change MPDX data are offered. In the extension they are off
 * unless the "Allow changes" switch is on (Desktop sends "true"/"false"); elsewhere always on.
 */
export const changesAllowed = (env: NodeJS.ProcessEnv = process.env): boolean =>
  !isExtension(env) || (env.MPDX_ALLOW_CHANGES ?? '').trim().toLowerCase() === 'true';
