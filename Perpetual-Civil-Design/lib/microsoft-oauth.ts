import { cookies } from 'next/headers';

export const OAUTH_STATE_COOKIE = 'ms_oauth_state';
export const OAUTH_TOKEN_COOKIE = 'ms_oauth_tokens';

const MICROSOFT_SCOPES = 'offline_access openid profile Mail.Send';

export interface StoredTokenPayload {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email?: string;
}

interface MicrosoftTokenResponse {
  token_type: string;
  scope: string;
  expires_in: number;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function getMicrosoftConfig() {
  return {
    tenantId: getRequiredEnv('MICROSOFT_TENANT_ID'),
    clientId: getRequiredEnv('MICROSOFT_CLIENT_ID'),
    clientSecret: getRequiredEnv('MICROSOFT_CLIENT_SECRET'),
    redirectUri:
      process.env.MICROSOFT_REDIRECT_URI?.trim() ||
      'http://localhost:3000/api/auth/microsoft/callback',
    outlookEmail: process.env.OUTLOOK_EMAIL?.trim() || '',
    toEmail: process.env.CONTACT_TO_EMAIL?.trim() || 'info@civildesignltd.com',
    sessionSecret: getRequiredEnv('SESSION_SECRET'),
    encryptionKey: getRequiredEnv('TOKEN_ENCRYPTION_KEY'),
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(secret));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function deriveHmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export async function signState(state: string, secret: string): Promise<string> {
  const key = await deriveHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(state));
  return `${state}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyState(signedValue: string, expectedState: string, secret: string): Promise<boolean> {
  const parts = signedValue.split('.');
  if (parts.length !== 2) return false;
  const [state, sigB64] = parts;
  if (state !== expectedState) return false;

  const key = await deriveHmacKey(secret);
  const sigBytes = fromBase64Url(sigB64);
  return crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes as BufferSource,
    new TextEncoder().encode(state)
  );
}

export async function encryptTokenData(payload: StoredTokenPayload, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptTokenData(
  encrypted: string,
  secret: string
): Promise<StoredTokenPayload | null> {
  try {
    const parts = encrypted.split('.');
    if (parts.length !== 2) return null;
    const iv = fromBase64Url(parts[0]);
    const cipher = fromBase64Url(parts[1]);
    const key = await deriveAesKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      cipher as BufferSource
    );
    return JSON.parse(new TextDecoder().decode(plain)) as StoredTokenPayload;
  } catch {
    return null;
  }
}

export function buildMicrosoftAuthUrl(state: string): string {
  const { tenantId, clientId, redirectUri, outlookEmail } = getMicrosoftConfig();
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: MICROSOFT_SCOPES,
    state,
    prompt: 'consent',
  });
  if (outlookEmail) {
    params.set('login_hint', outlookEmail);
  }
  return `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize?${params.toString()}`;
}

export async function exchangeCodeForTokens(code: string): Promise<StoredTokenPayload> {
  const { tenantId, clientId, clientSecret, redirectUri } = getMicrosoftConfig();
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
    scope: MICROSOFT_SCOPES,
  });

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = (await res.json()) as MicrosoftTokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to exchange authorization code.');
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
}

export async function refreshAccessToken(refreshToken: string): Promise<StoredTokenPayload> {
  const { tenantId, clientId, clientSecret } = getMicrosoftConfig();
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    scope: MICROSOFT_SCOPES,
  });

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = (await res.json()) as MicrosoftTokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to refresh access token.');
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
}

export async function getValidAccessToken(): Promise<{
  accessToken: string;
  updatedEncryptedCookie?: string;
} | null> {
  const { encryptionKey } = getMicrosoftConfig();
  const cookieStore = await cookies();
  const rawCookie = cookieStore.get(OAUTH_TOKEN_COOKIE)?.value;
  if (!rawCookie) return null;

  const stored = await decryptTokenData(rawCookie, encryptionKey);
  if (!stored || !stored.accessToken) return null;

  // Refresh if expiring within 60 seconds
  if (stored.expiresAt <= Date.now() + 60_000) {
    if (!stored.refreshToken) return null;
    const refreshed = await refreshAccessToken(stored.refreshToken);
    const updatedEncryptedCookie = await encryptTokenData(refreshed, encryptionKey);
    return { accessToken: refreshed.accessToken, updatedEncryptedCookie };
  }

  return { accessToken: stored.accessToken };
}

export async function getAppAccessToken(): Promise<string> {
  const { tenantId, clientId, clientSecret } = getMicrosoftConfig();
  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });

  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = (await res.json()) as MicrosoftTokenResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Failed to obtain app access token.');
  }

  return data.access_token;
}

export async function sendGraphMail(params: {
  accessToken: string;
  senderUserEmail?: string;
  toEmail: string;
  replyToEmail: string;
  replyToName: string;
  subject: string;
  htmlContent: string;
}): Promise<void> {
  const endpoint = params.senderUserEmail
    ? `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(params.senderUserEmail)}/sendMail`
    : 'https://graph.microsoft.com/v1.0/me/sendMail';

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        subject: params.subject,
        body: {
          contentType: 'HTML',
          content: params.htmlContent,
        },
        toRecipients: [
          {
            emailAddress: {
              address: params.toEmail,
            },
          },
        ],
        replyTo: [
          {
            emailAddress: {
              address: params.replyToEmail,
              name: params.replyToName,
            },
          },
        ],
      },
      saveToSentItems: true,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Microsoft Graph sendMail failed (${res.status}): ${errText || res.statusText}`);
  }
}
