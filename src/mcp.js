/**
 * Shared MCP naming facts (harness seam: dsh-mcp-client; see CLAUDE.md 接点台账
 * and docs/seams.md §11).
 *
 * dsh registers every configured MCP server's tools on ctx.tools under the
 * name `mcp__<serverName>__<tool>`; serverName is `[A-Za-z0-9_-]{1,32}` and
 * unique within its registration scope. The plugin never connects to MCP
 * servers itself — it only reasons about these names (gate + protocol text).
 */

export const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,32}$/

// (2026-12-21 dead-code audit: no importer outside this file — export dropped,
// the constant itself is the mcp__ prefix contract from the 接点台账.)
const MCP_TOOL_PREFIX = 'mcp__'

/**
 * Extract the MCP server name from a dsh tool name (`mcp__<server>__<tool>`).
 * Returns undefined when the tool is not an MCP tool.
 */
export function mcpServerOfToolName(toolName) {
  if (typeof toolName !== 'string' || !toolName.startsWith(MCP_TOOL_PREFIX)) return undefined
  return toolName.slice(MCP_TOOL_PREFIX.length).split('__')[0]
}
