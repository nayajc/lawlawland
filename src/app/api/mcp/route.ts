import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createMcpServer } from '@/lib/mcp/server';
import { rateLimited } from '@/lib/rate-limit';

export const maxDuration = 60;

const rpcError = (status: number, message: string, headers?: HeadersInit) =>
  Response.json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }, { status, headers });

/** 원격 MCP 엔드포인트 (Streamable HTTP). 서버리스에 맞게 세션 없이 요청마다 새로 만든다. */
export async function POST(req: Request) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  // claude.ai 등은 여러 사용자가 같은 IP로 들어오므로 웹 API보다 여유 있게 둔다.
  if (rateLimited(`mcp:${ip}`, 120)) return rpcError(429, 'Too many requests', { 'Retry-After': '60' });

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await createMcpServer().connect(transport);
  return transport.handleRequest(req);
}

// 세션과 서버 발신 스트림이 없으므로 GET/DELETE는 지원하지 않는다.
const methodNotAllowed = () => rpcError(405, 'Method not allowed', { Allow: 'POST' });
export { methodNotAllowed as GET, methodNotAllowed as DELETE };
