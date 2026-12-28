import { describe, expect, it } from 'vitest';
import { replyJsonSchema } from '../services/showrunner/characters';

const asked = { thinks: true, actions: [], suggestions: 0, remembers: true, quests: [] };

describe('the answer shape a small model is held to', () => {
  it('lets a character hand out only a quest on offer', () => {
    const { required, properties } = replyJsonSchema({ ...asked, quests: ['lute'] }) as any;
    expect(required).toEqual(['thought', 'reply', 'mood', 'remember', 'trust', 'quest']);
    expect(properties.quest).toEqual({ anyOf: [{ type: 'null' }, { enum: ['lute'] }] });
  });

  it('has no quest or thought when neither was asked for', () => {
    const { required } = replyJsonSchema({ ...asked, thinks: false }) as any;
    expect(required).toEqual(['reply', 'mood', 'remember', 'trust']);
  });
});
