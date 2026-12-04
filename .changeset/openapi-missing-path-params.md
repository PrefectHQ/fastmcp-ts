---
"@prefecthq/fastmcp-ts": patch
---

OpenAPI tools now fail with "Missing required path parameters: …" when a path parameter is omitted or null, instead of sending the literal `{name}` placeholder to the API.
