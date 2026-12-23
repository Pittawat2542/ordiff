import assert from 'node:assert/strict';
import { on } from 'node:events';
import { createInterface } from 'node:readline';

// Both suites issue one request at a time to a real stdio server.
export async function mcpClient(child) {
  const replies = createInterface({ input: child.stdout });
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  let id = 0;
  async function rpc(method, params = {}) {
    const signal = AbortSignal.timeout(8000);
    const messages = on(replies, 'line', { signal, close: ['close'] });
    send({ id: ++id, method, params });
    for await (const [line] of messages) {
      const response = JSON.parse(line);
      if (response.id !== id) continue;
      assert.equal(response.error, undefined);
      return response.result;
    }
    assert.fail(`MCP server exited during ${method}`);
  }
  await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'ordiff-test', version: '1' } });
  send({ method: 'notifications/initialized' });
  const tool = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  async function call(name, args) {
    const result = await tool(name, args);
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  return { rpc, tool, call };
}
