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
      const { name, attributes } = describeRequest(method, request, ctx)
      // Looked up per request: a tracer taken at import time stays a no-op when the app
      // registers its provider later through another copy of @opentelemetry/api.
      return trace.getTracer('@prefecthq/fastmcp-ts').startActiveSpan(
        name,
        { kind: SpanKind.SERVER, attributes },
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

const RESOURCE_TARGET = { param: 'uri', attributes: (uri: string) => ({ 'mcp.resource.uri': uri }) } as const

const TRACED_TARGETS: Partial<Record<string, { param: 'name' | 'uri'; attributes: (target: string) => Attributes }>> = {
  'tools/call': {
    param: 'name',
    attributes: (name) => ({ 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name }),
  },
  'prompts/get': { param: 'name', attributes: (name) => ({ 'gen_ai.prompt.name': name }) },
  'resources/read': RESOURCE_TARGET,
  'resources/subscribe': RESOURCE_TARGET,
  'resources/unsubscribe': RESOURCE_TARGET,
}

function describeRequest(
  method: string,
  request: JSONRPCRequest,
  ctx: ServerContext,
): { name: string; attributes: Attributes } {
  const traced = TRACED_TARGETS[method]
  const rawTarget = traced && request.params?.[traced.param]
  const target = typeof rawTarget === 'string' ? rawTarget : undefined
  const userId = ctx.http?.authInfo?.clientId
  return {
    name: target ? `${method} ${target}` : method,
    attributes: {
      'mcp.method.name': method,
      'jsonrpc.request.id': String(request.id),
      ...(traced && target ? traced.attributes(target) : {}),
      ...(userId ? { 'enduser.id': userId } : {}),
      ...(ctx.sessionId ? { 'mcp.session.id': ctx.sessionId } : {}),
    },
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
