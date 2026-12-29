import { expect, it } from 'vitest';
import { renderSecretCard } from '../../src/card/secret-card.js';

const request = { id: 'secret-1', scope: 'chat', ownerId: 'ou_owner', createdAt: 1, agent: 'a', purpose: '' };

it('asks for a key in a password field and names what it belongs to', () => {
  const card = JSON.stringify(renderSecretCard({ ...request, target: 'credential', reference: 'moonshotai' }));
  expect(card).toContain('"input_type":"password"');
  expect(card).toContain('"cmd":"secret-submit"');
  expect(card).toContain('moonshotai');
});

it('says where the App Secret is found instead of an internal name', () => {
  const card = JSON.stringify(renderSecretCard({ ...request, target: 'app-secret', reference: 'current' }));
  expect(card).toContain('凭证与基础信息');
  expect(card).not.toContain('current');
});
