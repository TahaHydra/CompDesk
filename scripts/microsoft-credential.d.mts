import type { KeyObject } from 'node:crypto';

export interface MicrosoftCertificate { key: KeyObject; thumbprint: string; expiresAt: number }
type ClientCredentials = { credential?: MicrosoftCertificate; clientSecret?: string };

export class MicrosoftCredentialError extends Error {}
export function loadMicrosoftCertificate(input: { certificate?: string; privateKey?: string }, now?: number): MicrosoftCertificate;
export function microsoftTokenEndpoint(tenant: string): string;
export function createMicrosoftAssertion(input: { clientId: string; tokenEndpoint: string; credential: MicrosoftCertificate }, now?: number): string;
export function microsoftClientAuthentication(input: { clientId: string; tokenEndpoint: string } & ClientCredentials): Record<string, string>;
export function describeMicrosoftError(payload: unknown): string | null;
export function verifyMicrosoftCredentials(input: { tenant: string; clientId: string } & ClientCredentials, options?: { fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<void>;
