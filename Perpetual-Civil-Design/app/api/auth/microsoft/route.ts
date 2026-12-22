import { NextResponse } from 'next/server';
import {
  OAUTH_STATE_COOKIE,
  buildMicrosoftAuthUrl,
  getMicrosoftConfig,
  signState,
} from '@/lib/microsoft-oauth';

export async function GET() {
  try {
    const { sessionSecret } = getMicrosoftConfig();
    const stateBytes = crypto.getRandomValues(new Uint8Array(24));
    const state = Array.from(stateBytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const signedState = await signState(state, sessionSecret);

    const authUrl = buildMicrosoftAuthUrl(state);
    const response = NextResponse.redirect(authUrl);

    response.cookies.set(OAUTH_STATE_COOKIE, signedState, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 600,
    });

    return response;
  } catch (err) {
    console.error('[Microsoft OAuth Start Error]:', err instanceof Error ? err.message : 'Unknown error');
    return NextResponse.json(
      { success: false, error: 'Microsoft OAuth is not configured on the server.' },
      { status: 500 }
    );
  }
}
