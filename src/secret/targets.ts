import type { AgentHub } from '../agents/hub.js';
import type { ProviderManager } from '../adapters/types.js';
import type { ConfigStore } from '../config/profile-store.js';
import type { SecretPlace, SecretTargetWriter } from './registry.js';

export class SecretTargetManager implements SecretTargetWriter {
  constructor(private readonly deps: { agents: Pick<AgentHub, 'find'>; profiles: ConfigStore; profileName: string }) {}

  validate({ target, reference, agent }: SecretPlace): void {
    if (target === 'credential') this.providersOf(agent).validateCredentialRef(reference);
    else if (reference !== 'current' && reference !== this.deps.profileName) throw new Error('invalid app-secret reference');
  }

  async set(place: SecretPlace, value: string): Promise<void> {
    this.validate(place);
    if (place.target === 'credential') return this.providersOf(place.agent).setCredential(place.reference, value);
    await this.deps.profiles.setAppSecret(this.deps.profileName, value.trim());
  }

  async remove(place: SecretPlace): Promise<boolean> {
    this.validate(place);
    if (place.target === 'credential') return this.providersOf(place.agent).removeCredential(place.reference);
    if (!this.requiredProfile().accounts.appSecret) return false;
    await this.set(place, '');
    return true;
  }

  async configured(place: SecretPlace): Promise<boolean> {
    this.validate(place);
    return place.target === 'credential'
      ? this.providersOf(place.agent).hasCredential(place.reference)
      : Boolean(this.requiredProfile().accounts.appSecret);
  }

  private providersOf(agent: string): ProviderManager {
    const found = this.deps.agents.find(agent);
    if (!found?.providers) throw new Error(`the keys of ${agent} are not managed here`);
    return found.providers;
  }

  private requiredProfile() {
    const profile = this.deps.profiles.getProfile(this.deps.profileName);
    if (!profile) throw new Error('profile is unavailable');
    return profile;
  }
}
