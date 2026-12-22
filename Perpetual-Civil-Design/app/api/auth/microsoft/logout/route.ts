import { NextResponse } from 'next/server';
import { OAUTH_STATE_COOKIE, OAUTH_TOKEN_COOKIE } from '@/lib/microsoft-oauth';

export async function POST() {
  const response = NextResponse.json({
    success: true,
    message: 'Microsoft 365 Outlook session cleared.',
  });

  response.cookies.delete(OAUTH_STATE_COOKIE);
  response.cookies.delete(OAUTH_TOKEN_COOKIE);

  return response;
}
