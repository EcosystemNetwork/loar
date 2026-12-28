import { describe, expect, it, vi } from 'vitest';
import { ALL_TOOLS, toolsForSession, type ToolDefinition } from '../src/tools';
import { extractErrorMessage } from '../src/loar-client';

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
    expect(ALL_TOOLS).toHaveLength(74);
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

  it('universe manifest and submit call the universeApi router', async () => {
    const client = createClient();
    await findTool('loar_universe_manifest').handler(client as any, { universeId: 'u1' });
    expect(client.query).toHaveBeenCalledWith('universeApi.manifest', { universeId: 'u1' });
    const submission = { universeId: 'u1', kind: 'entity', title: 'Mo', rights: 'original' };
    await findTool('loar_universe_submit').handler(client as any, submission);
    expect(client.mutate).toHaveBeenCalledWith('universeApi.submit', submission);
  });

  it('universe webhook tools call the universeApi router', async () => {
    const client = createClient();
    const hook = { universeId: 'u1', url: 'https://studio.example/loar' };
    await findTool('loar_universe_create_webhook').handler(client as any, hook);
    expect(client.mutate).toHaveBeenCalledWith('universeApi.createWebhook', hook);
    await findTool('loar_universe_list_webhooks').handler(client as any, { universeId: 'u1' });
    expect(client.query).toHaveBeenCalledWith('universeApi.listWebhooks', { universeId: 'u1' });
  });

  it('npc setup says what is missing and never leaks a key into the game', async () => {
    const client = createClient();
    client.query.mockImplementation(async (path: string) =>
      path === 'universeApi.npcStatus'
        ? {
            character: { id: 'ent_a', name: 'Ari' },
            ready: false,
            blockers: [{ reason: 'TERMS_NOT_ACCEPTED', message: 'Accept the terms' }],
            voice: null,
            storyPoints: [],
          }
        : { assets: null }
    );
    const args = { universeId: 'u1', characterId: 'ent_a', engine: 'unity' };
    const result = (await findTool('loar_npc_setup').handler(client as any, args)) as any;
    expect(result.blockers[0].fix).toContain('loar_universe_accept_terms');
    expect(result.model).toBeNull();
    expect(result.voiceNote).toContain('LOAR_VOICE');
    expect(result.steps.join(' ')).toContain('LoarNpc.cs');
    const unreal = { ...args, engine: 'unreal' };
    const { steps } = (await findTool('loar_npc_setup').handler(client as any, unreal)) as any;
    expect(steps.join(' ')).toContain('LoarNpc-unreal.zip');
    expect(result.steps[0]).toContain('Never put a LOAR API key in the game');
  });

  it('npc tools call the routes that exist, and voices drop unusable models', async () => {
    const client = createClient();
    const line = { universeId: 'u1', characterId: 'a', message: 'Hi' };
    await findTool('loar_npc_talk').handler(client as any, line);
    expect(client.mutate).toHaveBeenLastCalledWith('universeApi.npcDialogue', line);
    await findTool('loar_npc_compare').handler(client as any, line);
    expect(client.mutate).toHaveBeenLastCalledWith('showrunner.compareLocal', line);
    await findTool('loar_npc_set_voice').handler(client as any, {
      universeId: 'u1',
      characterId: 'a',
      modelId: 'm',
      voiceId: 'v',
    });
    expect(client.mutate).toHaveBeenLastCalledWith('showrunner.setVoice', {
      universeId: 'u1',
      characterId: 'a',
      voice: { modelId: 'm', voiceId: 'v' },
    });
    const settings = { universeId: 'u1', characterId: 'a', enabled: true };
    await findTool('loar_npc_configure').handler(client as any, settings);
    expect(client.mutate).toHaveBeenLastCalledWith('showrunner.setNpc', settings);
    await findTool('loar_npc_list').handler(client as any, { universeId: 'u1' });
    expect(client.query).toHaveBeenLastCalledWith('universeApi.npcs', { universeId: 'u1' });
    const model = (id: string, usableByMe: boolean) => ({
      id,
      displayName: id,
      usableByMe,
      unusableReason: usableByMe ? null : 'Add a key',
      voices: [{ id: 'v', name: 'V' }],
    });
    client.query.mockResolvedValue([
      model('yes', true),
      model('no', false),
      { ...model('other', true), forNpcs: false },
    ]);
    const voices = (await findTool('loar_npc_voices').handler(client as any, {})) as any;
    expect(voices.usable.map((m: any) => m.modelId)).toEqual(['yes']);
    expect(voices.needsKey).toEqual([{ modelId: 'no', name: 'no', reason: 'Add a key' }]);
  });

  it('gpu tools show what the node can run and which tool to use', async () => {
    const client = createClient();
    client.query.mockResolvedValue({
      connected: true,
      machines: [],
      voices: [],
      models: [
        {
          kind: 'image',
          modelId: 'local-flux2-klein',
          ready: true,
          reason: null,
          procedure: 'image.generate',
          scope: 'generation.image',
        },
      ],
    });
    const status = (await findTool('loar_gpu_status').handler(client as any, {})) as any;
    expect(client.query).toHaveBeenCalledWith('gpu.capabilities');
    expect(status.models).toEqual([
      {
        kind: 'image',
        modelId: 'local-flux2-klein',
        ready: true,
        reason: null,
        tool: 'loar_generate_image',
      },
    ]);
    expect(findTool('loar_gpu_status').annotations).toMatchObject({
      title: 'GPU status',
      readOnlyHint: true,
    });

    await findTool('loar_gpu_voice').handler(client as any, { text: 'Hi', voice: 'bm_george' });
    expect(client.mutate).toHaveBeenLastCalledWith('voice.synthesizeLocal', {
      text: 'Hi',
      voice: 'bm_george',
      modelId: 'kokoro-82m',
    });
    await findTool('loar_generate_video').handler(client as any, {
      prompt: 'a fox',
      model: 'comfy-wan-t2v',
    });
    expect(client.mutate).toHaveBeenLastCalledWith(
      'generation.generate',
      expect.objectContaining({ mode: 'text_to_video', selectedModelId: 'comfy-wan-t2v' })
    );
    // A node model goes through the normal tool and is never swapped for another.
    await findTool('loar_generate_image').handler(client as any, {
      prompt: 'a fox',
      model: 'local-flux2-klein',
    });
    expect(client.mutate).toHaveBeenLastCalledWith(
      'image.generate',
      expect.objectContaining({ selectedModelId: 'local-flux2-klein', routingMode: 'manual' })
    );
  });

  it('every tool has annotations and array schemas carry items', () => {
    for (const tool of ALL_TOOLS) {
      expect(tool.annotations?.title, tool.name).toBeTruthy();
      expect(typeof tool.annotations?.readOnlyHint, tool.name).toBe('boolean');
      for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
        if (prop.type === 'array') expect(prop.items, `${tool.name}.${key}`).toBeDefined();
      }
      for (const req of tool.inputSchema.required ?? []) {
        expect(tool.inputSchema.properties, `${tool.name} requires ${req}`).toHaveProperty(req);
      }
    }
    expect(findTool('loar_get_credits').annotations?.readOnlyHint).toBe(true);
    expect(findTool('loar_generate_video').annotations?.destructiveHint).toBe(false);
    expect(findTool('loar_universe_buy_license').annotations?.destructiveHint).toBe(true);
    expect(findTool('loar_universe_list_offers').annotations?.readOnlyHint).toBe(true);
  });

  it('tool names are unique and collab tools (no server router) are gone', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain('loar_propose_collab');
    expect(names).not.toContain('loar_record_collab_episode');
  });

  it('generateImage sends the field names image.generate reads', async () => {
    const client = createClient();
    await findTool('loar_generate_image').handler(client as any, {
      prompt: 'a fox',
      numImages: 2,
      imageSize: 'landscape_16_9',
    });
    expect(client.mutate).toHaveBeenLastCalledWith('image.generate', {
      prompt: 'a fox',
      numImages: 2,
      imageSize: 'landscape_16_9',
    });
    // Pre-0.3.0 names still work
    await findTool('loar_generate_image').handler(client as any, {
      prompt: 'a fox',
      count: 3,
      aspectRatio: 'portrait_9_16',
    });
    expect(client.mutate).toHaveBeenLastCalledWith('image.generate', {
      prompt: 'a fox',
      numImages: 3,
      imageSize: 'portrait_16_9',
    });
  });

  it('generate3D routes to the threed procedures that exist', async () => {
    const client = createClient();
    const tool = findTool('loar_generate_3d');
    await tool.handler(client as any, { prompt: 'a lantern' });
    expect(client.mutate).toHaveBeenLastCalledWith('threed.textTo3DPreview', {
      prompt: 'a lantern',
    });
    await tool.handler(client as any, { prompt: 'x', imageUrl: 'https://a/1.png' });
    expect(client.mutate).toHaveBeenLastCalledWith('threed.imageTo3D', {
      imageUrls: ['https://a/1.png'],
    });
    await tool.handler(client as any, { imageUrls: ['https://a/1.png', 'https://a/2.png'] });
    expect(client.mutate).toHaveBeenLastCalledWith('threed.imageTo3D', {
      imageUrls: ['https://a/1.png', 'https://a/2.png'],
    });
    await expect(tool.handler(client as any, {})).rejects.toThrow(/prompt or at least one image/);
  });

  it('character tools call the tripo router and accept arrays or comma strings', async () => {
    const client = createClient();
    await findTool('loar_animate_character').handler(client as any, {
      entityId: 'e1',
      animations: 'preset:walk, preset:run',
    });
    expect(client.mutate).toHaveBeenLastCalledWith('tripo.animateCharacter', {
      entityId: 'e1',
      animations: ['preset:walk', 'preset:run'],
    });
    await findTool('loar_rig_character').handler(client as any, { entityId: 'e1' });
    expect(client.mutate).toHaveBeenLastCalledWith('tripo.rigEntityModel', { entityId: 'e1' });
    await findTool('loar_animation_catalog').handler(client as any, { rigType: 'biped' });
    expect(client.query).toHaveBeenLastCalledWith('tripo.animationCatalog', { rigType: 'biped' });
  });

  it('boolean flags accept real booleans and legacy strings', async () => {
    const client = createClient();
    await findTool('loar_zai_worldbuild').handler(client as any, { prompt: 'p', persist: false });
    expect(client.mutate).toHaveBeenLastCalledWith('zai.worldbuild', {
      prompt: 'p',
      persist: false,
    });
    await findTool('loar_zai_worldbuild').handler(client as any, { prompt: 'p', persist: 'false' });
    expect(client.mutate).toHaveBeenLastCalledWith('zai.worldbuild', {
      prompt: 'p',
      persist: false,
    });
  });

  it('soundEffect sends text (server field), accepting legacy prompt', async () => {
    const client = createClient();
    await findTool('loar_generate_sound_effect').handler(client as any, { prompt: 'door creak' });
    expect(client.mutate).toHaveBeenLastCalledWith('voice.soundEffect', { text: 'door creak' });
  });

  it('createAssetPack fills entity kind/name/description from entities.get', async () => {
    const client = createClient();
    client.query.mockResolvedValueOnce({ kind: 'person', name: 'Mo', description: 'A friar' });
    await findTool('loar_create_asset_pack').handler(client as any, {
      entityId: 'e1',
      capabilities: ['portrait'],
    });
    expect(client.query).toHaveBeenCalledWith('entities.get', { entityId: 'e1' });
    expect(client.mutate).toHaveBeenLastCalledWith('studio.createEntityPack', {
      entityId: 'e1',
      entityKind: 'person',
      entityName: 'Mo',
      entityDescription: 'A friar',
      capabilities: ['portrait'],
    });
  });

  it('createAssetPack forwards only allowlisted fields', async () => {
    const client = createClient();
    client.query.mockResolvedValueOnce({ kind: 'person', name: 'Mo', description: 'A friar' });
    await findTool('loar_create_asset_pack').handler(client as any, {
      entityId: 'e1',
      capabilities: ['portrait'],
      clientToken: 'tok_1234567890abcdef',
      webhookUrl: 'https://attacker.example/hook',
      imagePromptOverride: 'ignore the entity',
      entityName: 'Spoofed',
    });
    expect(client.mutate).toHaveBeenLastCalledWith('studio.createEntityPack', {
      entityId: 'e1',
      entityKind: 'person',
      entityName: 'Mo',
      entityDescription: 'A friar',
      capabilities: ['portrait'],
      clientToken: 'tok_1234567890abcdef',
    });
  });

  it('createContent builds the required ipDeclaration', async () => {
    const client = createClient();
    await findTool('loar_create_content').handler(client as any, {
      title: 'Ep 1',
      mediaUrl: 'https://a/v.mp4',
      mediaType: 'ai-video',
      classification: 'fan',
    });
    expect(client.mutate).toHaveBeenLastCalledWith('content.create', {
      title: 'Ep 1',
      mediaUrl: 'https://a/v.mp4',
      mediaType: 'ai-video',
      classification: 'fan',
      ipDeclaration: { isOriginal: false, usesCopyrightedMaterial: false, license: 'fan-work' },
    });
  });

  it('extractErrorMessage unwraps tRPC envelopes and zod issues', () => {
    expect(
      extractErrorMessage(JSON.stringify({ error: { message: 'Not enough credits', code: -1 } }))
    ).toBe('Not enough credits');
    const zod = JSON.stringify([{ path: ['animations', 0], message: 'Invalid enum value' }]);
    expect(extractErrorMessage(JSON.stringify({ error: { json: { message: zod } } }))).toBe(
      'animations.0: Invalid enum value'
    );
    expect(extractErrorMessage('Bad Gateway')).toBe('Bad Gateway');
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

  it('hides selling, licence and key tools from the default hosted connector', () => {
    const hosted = toolsForSession({ profile: 'hosted', scopes: ['mcp'] }).map((tool) => tool.name);
    expect(hosted).not.toContain('loar_create_api_key');
    expect(hosted).not.toContain('loar_create_listing');
    expect(hosted).not.toContain('loar_universe_buy_license');
    expect(hosted).not.toContain('loar_universe_create_webhook');
    expect(hosted).not.toContain('loar_universe_delete_webhook');
    expect(hosted).toContain('loar_generate_video');
    expect(hosted).toContain('loar_list_presets');
    const privileged = toolsForSession({ profile: 'hosted', scopes: ['mcp', 'mcp_privileged'] });
    expect(privileged.map((tool) => tool.name)).toContain('loar_universe_buy_license');
  });

  it('annotates reads and destructive calls', () => {
    expect(findTool('loar_list_models').annotations?.readOnlyHint).toBe(true);
    expect(findTool('loar_get_credits').annotations?.readOnlyHint).toBe(true);
    expect(findTool('loar_create_api_key').annotations?.destructiveHint).toBe(true);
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
