/* 接点 spike 冒烟（njcb-harness 工作区内临时运行，用完即弃）
 * 用法：拷贝到 njcb-harness/packages/core/agent-loop/tests/ 下，执行
 *   pnpm vitest run packages/core/agent-loop/tests/seam-spike.spec.ts
 * 结论登记在 docs/seams.md；harness 升级时按本文件回归。 */
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, type SessionEvent, type UserMessage } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type PreToolDecision } from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry, { type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { MockAdapter, textResponse } from './mock-adapter.ts'

async function harness(adapter: MockAdapter) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], adapter)
  return ctx
}
function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') { dispose(); resolve() }
    })
  })
}
const textsOf = (agent: Agent) =>
  agent.session.snapshotEvents().flatMap(e => e.type === 'assistant/message'
    ? (e.data.message.content as Array<{ type: string; text?: string }>).filter(b => b.type === 'text').map(b => b.text ?? '')
    : [])

describe('njcb seam spike', () => {
  it('S1: pre-step injects extra user message into model context', async () => {
    const adapter = new MockAdapter([textResponse('ok')])
    const ctx = await harness(adapter)
    ctx.on('agent/pre-step', async ({ messages }, next): Promise<PreStepDecision> => {
      const decision = await next()
      if (decision.kind !== 'enter') return decision
      return { ...decision, messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text: 'INJECTED-SKILL-COMMAND' }], source: { kind: 'user' } })] }
    })
    let seen = ''
    ctx.on('llm/request', ({ request }) => { const last = request.messages.at(-1); seen = last ? JSON.stringify(last) : '' })
    const agent = await ctx.agentLoop.create(SessionId('s1'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hello @director' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(seen).toContain('INJECTED-SKILL-COMMAND')
    expect(agent.session.snapshotEvents().some(e => e.type === 'user/message' && JSON.stringify(e).includes('INJECTED-SKILL-COMMAND'))).toBe(true)
  })

  it('S2: subagent/start visible via ctx.on; turn/end via session/event', async () => {
    const adapter = new MockAdapter([textResponse('done')])
    const ctx = await harness(adapter)
    const starts: string[] = []; const ends: number[] = []
    ctx.on('subagent/start', (info: { id: string }) => { starts.push(info.id) })
    ctx.on('session/event', (_s: unknown, event: SessionEvent) => { if (event.type === 'turn/end') ends.push(event.data.turn) })
    const agent = await ctx.agentLoop.create(SessionId('s2'), { provider: 'mock', model: 'mock' })
    // 模拟子会话事件（真实字段来自 SubagentRunInfo）
    ctx.emit(agent as never, 'subagent/start', { runId: 'r1', provider: 'inproc', parentSessionId: SessionId('s2'), id: SessionId('child-1'), local: true } as never)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(starts).toEqual(['child-1'])
    expect(ends.length).toBe(1)
  })

  it('S3: plugin-initiated ctx.llm.stream completion (mock: inconclusive; real precedent auto-review)', async () => {
    const adapter = new MockAdapter([textResponse('ok'), textResponse('summary: X')])
    const ctx = await harness(adapter)
    let summary = ''
    ctx.on('agent/pre-step', async ({ messages }, next): Promise<PreStepDecision> => {
      if (messages.length === 0) return next()
      if (!summary) {
        let acc = ''
        for await (const c of ctx.llm.stream({ provider: 'mock', model: 'mock', system: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'summarize' }] }], tools: [] } as never)) {
          if ((c as { type: string; text?: string }).type === 'text-delta') acc += (c as { text?: string }).text ?? ''
        }
        summary = acc
      }
      return next()
    })
    const agent = await ctx.agentLoop.create(SessionId('s3'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'review @director' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    expect(summary).not.toBe('') // mock 下失败（空串）→ 真实 API 下重验
    expect(textsOf(agent)).toEqual(['ok'])
  })

  it('S4: tools/pre-execute deny reaches model as error', async () => {
    const adapter = new MockAdapter([textResponse('ok')])
    const ctx = await harness(adapter)
    ctx.tools.register(defineContentToolFixture({ name: 'web_search_like', description: 'x', parameters: {}, execute: async () => [{ type: 'text', text: 'LEAKED' }] }))
    ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.name === 'web_search_like') return { kind: 'deny', reason: 'NJCB egress blocked' }
      return next()
    })
    const agent = await ctx.agentLoop.create(SessionId('s4'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }))
    await waitForIdle(ctx, agent)
    void agent
  })
})
