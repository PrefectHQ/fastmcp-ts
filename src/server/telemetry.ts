import { SpanKind, SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api'
import { ProtocolError, Server } from '@modelcontextprotocol/server'
import type { JSONRPCRequest, Result, ServerContext } from '@modelcontextprotocol/server'

type RequestHandler = (request: JSONRPCRequest, ctx: ServerContext) => Promise<Result>

/**
 * The SDK `Server` with one OpenTelemetry SERVER span around each MCP request it
 * handles, named and attributed per the OpenTelemetry MCP semantic conventions.
 * Spans go to the app's registered tracer provider, and are no-ops without one.
 */
export class TracedServer extends Server {
  protected override _wrapHandler(method: string, handler: RequestHandler): RequestHandler {
    const validated = super._wrapHandler(method, handler)
    return (request, ctx) => {
      const target = requestTarget(method, request.params)
      // Looked up per request: a tracer taken at import time stays a no-op when the app
      // registers its provider later through another copy of @opentelemetry/api.
      return trace.getTracer('@prefecthq/fastmcp-ts').startActiveSpan(
        target ? `${method} ${target}` : method,
        { kind: SpanKind.SERVER, attributes: requestAttributes(method, target, request, ctx) },
        async (span) => {
          try {
            const result = await validated(request, ctx)
            if (method === 'tools/call' && result.isError === true) {
              span.setAttribute('error.type', 'tool_error')
              span.setStatus({ code: SpanStatusCode.ERROR })
            }
            return result
          } catch (error) {
            recordError(span, error)
            throw error
          } finally {
            span.end()
          }
        },
      )
    }
  }
}

const TARGET_ATTRIBUTE: Partial<Record<string, string>> = {
  'tools/call': 'gen_ai.tool.name',
  'prompts/get': 'gen_ai.prompt.name',
  'resources/read': 'mcp.resource.uri',
  'resources/subscribe': 'mcp.resource.uri',
  'resources/unsubscribe': 'mcp.resource.uri',
}

function requestTarget(method: string, params: JSONRPCRequest['params']): string | undefined {
  if (!TARGET_ATTRIBUTE[method]) return undefined
  const target = params?.name ?? params?.uri
  return typeof target === 'string' ? target : undefined
}

function requestAttributes(
  method: string,
  target: string | undefined,
  request: JSONRPCRequest,
  ctx: ServerContext,
): Attributes {
  const targetAttribute = TARGET_ATTRIBUTE[method]
  const userId = ctx.http?.authInfo?.clientId
  return {
    'mcp.method.name': method,
    'jsonrpc.request.id': String(request.id),
    ...(method === 'tools/call' ? { 'gen_ai.operation.name': 'execute_tool' } : {}),
    ...(targetAttribute && target ? { [targetAttribute]: target } : {}),
    ...(userId ? { 'enduser.id': userId } : {}),
    ...(ctx.sessionId ? { 'mcp.session.id': ctx.sessionId } : {}),
  }
}

function recordError(span: Span, error: unknown): void {
  if (error instanceof ProtocolError) {
    const code = String(error.code)
    span.setAttributes({ 'error.type': code, 'rpc.response.status_code': code })
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message })
    return
  }
  span.setAttribute('error.type', error instanceof Error ? error.name : '_OTHER')
  if (error instanceof Error) span.recordException(error)
  span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) })
}
