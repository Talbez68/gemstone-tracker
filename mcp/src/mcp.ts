/* A small MCP endpoint (Streamable HTTP, stateless, JSON responses): enough for
   tools, which is all this server offers. Written out instead of pulling in the
   MCP SDK and zod, which made the Worker almost a megabyte. */
import type { Tool } from './tools';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: any };

const reply = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export async function handleRpc(msg: Rpc, tools: Tool[], info: { name: string; version: string; instructions: string }) {
  const { id, method, params } = msg || ({} as Rpc);
  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') return fail(id, -32600, 'Invalid request');
  const isNote = id === undefined;
  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return reply(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: info.name, version: info.version },
        instructions: info.instructions,
      });
    }
    case 'ping': return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: tools.map(({ call, ...t }) => t) });
    case 'tools/call': {
      const tool = tools.find((t) => t.name === (params && params.name));
      if (!tool) return fail(id, -32602, 'Unknown tool: ' + (params && params.name));
      return reply(id, await tool.call((params && params.arguments) || {}));
    }
    default:
      if (isNote || method.startsWith('notifications/')) return null;   // notifications need no answer
      return fail(id, -32601, 'Method not found: ' + method);
  }
}

export async function handleMcp(request: Request, tools: () => Tool[], info: { name: string; version: string; instructions: string }) {
  if (request.method === 'GET' || request.method === 'DELETE')
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });       // no server-sent stream, no sessions
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  let body: any;
  try { body = await request.json(); } catch { return Response.json(fail(null, -32700, 'Parse error'), { status: 400 }); }
  const list = tools();
  const batch = Array.isArray(body);
  const out = (await Promise.all((batch ? body : [body]).map((m: Rpc) => handleRpc(m, list, info).catch((e) =>
    fail(m && m.id, -32603, String((e && e.message) || e)))))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return Response.json(batch ? out : out[0]);
}
