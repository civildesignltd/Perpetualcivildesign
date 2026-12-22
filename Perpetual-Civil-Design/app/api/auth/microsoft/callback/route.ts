import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  OAUTH_STATE_COOKIE,
  OAUTH_TOKEN_COOKIE,
  encryptTokenData,
  exchangeCodeForTokens,
  getMicrosoftConfig,
  verifyState,
} from '@/lib/microsoft-oauth';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const oauthError = url.searchParams.get('error');
    const oauthErrorDesc = url.searchParams.get('error_description');

    if (oauthError) {
      console.error('[Microsoft OAuth Callback Error]:', oauthError, oauthErrorDesc);
      return NextResponse.json(
        {
          success: false,
          error: oauthErrorDesc || `Microsoft authentication failed: ${oauthError}`,
        },
        { status: 400 }
      );
    }

    if (!code || !state) {
      return NextResponse.json(
        { success: false, error: 'Missing authorization code or state parameter.' },
        { status: 400 }
      );
    }

    const { sessionSecret, encryptionKey } = getMicrosoftConfig();
    const cookieStore = await cookies();
    const signedStateCookie = cookieStore.get(OAUTH_STATE_COOKIE)?.value;

    if (!signedStateCookie || !(await verifyState(signedStateCookie, state, sessionSecret))) {
      return NextResponse.json(
        { success: false, error: 'Invalid or expired OAuth state. Please try again.' },
        { status: 403 }
      );
    }

    const tokens = await exchangeCodeForTokens(code);
    const encryptedTokens = await encryptTokenData(tokens, encryptionKey);

    const response = NextResponse.json({
      success: true,
      message: 'Microsoft 365 Outlook connected successfully. You can now send enquiries via the Contact Us form.',
    });

    response.cookies.delete(OAUTH_STATE_COOKIE);
    response.cookies.set(OAUTH_TOKEN_COOKIE, encryptedTokens, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24 * 30, // 30 days
    });

    return response;
  } catch (err) {
    console.error('[Microsoft OAuth Callback Exception]:', err instanceof Error ? err.message : 'Unknown error');
    return NextResponse.json(
      { success: false, error: 'Failed to complete Microsoft OAuth authentication.' },
      { status: 500 }
    );
  }
}
