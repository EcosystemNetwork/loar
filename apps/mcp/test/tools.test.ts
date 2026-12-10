import { describe, expect, it, vi } from 'vitest';
import { ALL_TOOLS, toolsForSession, type ToolDefinition } from '../src/tools';

type FakeClient = {
  query: ReturnType<typeof vi.fn>;
  mutate: ReturnType<typeof vi.fn>;
};

function createClient(): FakeClient {
  return {
    query: vi.fn().mockResolvedValue({}),
    mutate: vi.fn().mockResolvedValue({}),
  };
}

function findTool(name: string): ToolDefinition {
  const tool = ALL_TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool;
}

describe('MCP tools', () => {
  it('registers expected tools', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(ALL_TOOLS).toHaveLength(60);
    expect(names).toEqual(
      expect.arrayContaining([
        'loar_create_entity',
        'loar_generate_video',
        'loar_list_universes',
        'loar_submit_to_canon',
      ])
    );
  });

  it('createEntity mutates entities.create', async () => {
    const tool = findTool('loar_create_entity');
    const client = createClient();
    await tool.handler(client as any, { name: 'Hero', description: 'A hero', kind: 'person' });
    expect(client.mutate).toHaveBeenCalledWith('entities.create', {
      name: 'Hero',
      description: 'A hero',
      kind: 'person',
    });
  });

  it('listEntities queries entities.list', async () => {
    const tool = findTool('loar_list_entities');
    const client = createClient();
    await tool.handler(client as any, { universeAddress: '0x123' });
    expect(client.query).toHaveBeenCalledWith('entities.list', { universeAddress: '0x123' });
  });

  it('passes a preset through and lets explicit video fields win', async () => {
    const tool = findTool('loar_generate_video');
    const client = createClient();
    await tool.handler(client as any, {
      prompt: 'a bottle',
      preset: 'ugc',
      durationSec: 10,
      model: 'wan25-t2v',
      castMemberIds: 'cast-1, cast-2',
      clientToken: 'a'.repeat(16),
    });
    expect(client.mutate).toHaveBeenCalledWith(
      'generation.generate',
      expect.objectContaining({
        prompt: 'a bottle',
        preset: 'ugc',
        durationSec: 10,
        selectedModelId: 'wan25-t2v',
        routingMode: 'manual',
        castMemberIds: ['cast-1', 'cast-2'],
        clientToken: 'a'.repeat(16),
      })
    );
  });

  it('estimates cost and tells the caller to get approval', async () => {
    const tool = findTool('loar_estimate_cost');
    const client = createClient();
    client.query.mockImplementation(async (path: string) => {
      if (path === 'credits.getBalance') return { balance: 12 };
      return { credits: 8, modelName: 'Veo' };
    });
    const result = (await tool.handler(client as any, { kind: 'video', model: 'veo31-t2v' })) as {
      approvalRequired: boolean;
      balance: { balance: number };
    };
    expect(client.query).toHaveBeenCalledWith(
      'generation.estimateCost',
      expect.objectContaining({ selectedModelId: 'veo31-t2v', routingMode: 'manual' })
    );
    expect(result.approvalRequired).toBe(true);
    expect(result.balance.balance).toBe(12);
    expect(tool.description.toLowerCase()).toContain('approve');
  });

  it('lists presets and models from the backend catalogs', async () => {
    const presets = findTool('loar_list_presets');
    const models = findTool('loar_list_models');
    const client = createClient();
    await presets.handler(client as any, {});
    expect(client.query).toHaveBeenCalledWith('generation.listPresets');
    await models.handler(client as any, { kind: 'editing' });
    expect(client.query).toHaveBeenCalledWith('editing.listModels', {});
  });

  it('hides money and key tools from the default hosted connector', () => {
    const hosted = toolsForSession({ profile: 'hosted', scopes: ['mcp'] }).map((tool) => tool.name);
    expect(hosted).not.toContain('loar_arc_pay');
    expect(hosted).not.toContain('loar_uniswap_swap');
    expect(hosted).not.toContain('loar_create_api_key');
    expect(hosted).not.toContain('loar_mint_content_nft');
    expect(hosted).not.toContain('loar_create_listing');
    expect(hosted).toContain('loar_generate_video');
    expect(hosted).toContain('loar_list_presets');
    const privileged = toolsForSession({ profile: 'hosted', scopes: ['mcp', 'mcp_privileged'] });
    expect(privileged.map((tool) => tool.name)).toContain('loar_arc_pay');
  });

  it('annotates reads and destructive calls', () => {
    expect(findTool('loar_list_models').annotations?.readOnlyHint).toBe(true);
    expect(findTool('loar_get_credits').annotations?.readOnlyHint).toBe(true);
    expect(findTool('loar_arc_pay').annotations?.destructiveHint).toBe(true);
    expect(findTool('loar_generate_video').annotations?.readOnlyHint).toBe(false);
  });

  it('builds an upload URL without fetching a remote file', async () => {
    const tool = findTool('loar_get_upload_url');
    const client = createClient() as ReturnType<typeof createClient> & { baseUrl: string };
    client.baseUrl = 'https://api.loar.fun';
    client.mutate.mockResolvedValue({
      uploadUrl: '/api/mcp/upload?grant=abc',
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      contentType: 'image/png',
      maxBytes: 1000,
      expiresInSec: 600,
    });
    const result = (await tool.handler(client as any, {
      contentType: 'image/png',
      sizeBytes: 1000,
    })) as { uploadUrl: string };
    expect(client.mutate).toHaveBeenCalledWith(
      'storage.createUploadUrl',
      expect.objectContaining({ contentType: 'image/png', sizeBytes: 1000 })
    );
    expect(result.uploadUrl).toBe('https://api.loar.fun/api/mcp/upload?grant=abc');
    expect(tool.inputSchema.properties.sourceUrl).toBeUndefined();
  });
});
