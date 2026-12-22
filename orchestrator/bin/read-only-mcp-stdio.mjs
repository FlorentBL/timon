/** The stdio loop of the MCP servers a scoped read-only mission is given. */
import { createInterface } from 'node:readline';

export async function serveTools(name, server) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (!message || message.id === undefined) continue;
    const { id, method, params } = message;
    const result = method === 'initialize' ? {
      protocolVersion: params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} }, serverInfo: { name, version: '1' },
    } : method === 'tools/list' ? { tools: server.list() }
      : method === 'tools/call' ? await server.call(params?.name, params?.arguments)
      : method === 'ping' ? {} : undefined;
    const response = result === undefined ? { error: { code: -32601, message: 'Method not found' } } : { result };
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...response })}\n`);
  }
}
