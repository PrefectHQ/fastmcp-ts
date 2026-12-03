---
"@prefecthq/fastmcp-ts": minor
---

Trace every MCP request with OpenTelemetry. Each request a server handles becomes one SERVER span, named and attributed per the OpenTelemetry MCP semantic conventions: `mcp.method.name`, `gen_ai.tool.name`, `gen_ai.prompt.name`, `mcp.resource.uri`, `jsonrpc.request.id`, `enduser.id` (the access token's `clientId`), `mcp.session.id`, and `error.type` on failures. Spans go to the application's registered tracer provider and cost nothing without one. `@opentelemetry/api` (`^1.9.0`) is now a peer dependency.
