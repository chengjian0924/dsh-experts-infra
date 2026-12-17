import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { MCP_SERVER_NAME, mcpServerOfToolName } from '../src/mcp.js'

describe('MCP naming seam (mcp__<server>__<tool>)', () => {
  it('extracts the server segment', () => {
    assert.equal(mcpServerOfToolName('mcp__njcb-kb__search'), 'njcb-kb')
    assert.equal(mcpServerOfToolName('mcp__kb__nested__tool'), 'kb')
  })
  it('non-MCP tool names return undefined', () => {
    assert.equal(mcpServerOfToolName('web_search'), undefined)
    assert.equal(mcpServerOfToolName('mcp_kb__search'), undefined)
    assert.equal(mcpServerOfToolName(''), undefined)
    assert.equal(mcpServerOfToolName(undefined), undefined)
  })
  it('server name charset matches the harness seam', () => {
    assert.ok(MCP_SERVER_NAME.test('njcb-kb'))
    assert.ok(MCP_SERVER_NAME.test('A_-9'))
    assert.ok(!MCP_SERVER_NAME.test('a b'))
    assert.ok(!MCP_SERVER_NAME.test('a|b'))
    assert.ok(!MCP_SERVER_NAME.test(''))
    assert.ok(!MCP_SERVER_NAME.test('x'.repeat(33)))
  })
})
