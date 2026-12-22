import { NextResponse } from 'next/server';
import {
  OAUTH_TOKEN_COOKIE,
  getAppAccessToken,
  getMicrosoftConfig,
  getValidAccessToken,
  sendGraphMail,
} from '@/lib/microsoft-oauth';

// Basic in-memory rate limiting map
const rateLimitMap = new Map<string, { count: number; startTime: number }>();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_WINDOW = 5;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = rateLimitMap.get(ip);

  if (rateLimitMap.size > 1000) {
    rateLimitMap.forEach((value, key) => {
      if (now - value.startTime > RATE_LIMIT_WINDOW_MS) {
        rateLimitMap.delete(key);
      }
    });
  }

  if (!record || now - record.startTime > RATE_LIMIT_WINDOW_MS) {
    rateLimitMap.set(ip, { count: 1, startTime: now });
    return true;
  }

  if (record.count >= MAX_REQUESTS_PER_WINDOW) {
    return false;
  }

  record.count += 1;
  return true;
}

function escapeHtml(str: unknown): string {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
    .trim();
}

function isValidEmail(email: string): boolean {
  if (!email || typeof email !== 'string') return false;
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email.trim());
}

export async function POST(request: Request) {
  try {
    const forwardedFor = request.headers.get('x-forwarded-for');
    const realIp = request.headers.get('x-real-ip');
    const cfIp = request.headers.get('cf-connecting-ip');
    const clientIp =
      cfIp || (forwardedFor ? forwardedFor.split(',')[0].trim() : realIp || 'unknown');

    if (!checkRateLimit(clientIp)) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Too many submissions from this connection. Please wait 10 minutes before trying again.',
        },
        {
          status: 429,
          headers: {
            'Retry-After': '600',
            'X-RateLimit-Limit': '5',
            'X-RateLimit-Remaining': '0',
          },
        }
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { success: false, error: 'Invalid request payload.' },
        { status: 400 }
      );
    }

    // Honeypot check for bots
    if (
      body.b_hp_field &&
      typeof body.b_hp_field === 'string' &&
      body.b_hp_field.trim() !== ''
    ) {
      return NextResponse.json({
        success: true,
        message: 'Enquiry received successfully.',
      });
    }

    const rawName = body.name;
    const rawEmail = body.email;
    const rawPhone = body.phone;
    const rawCompany = body.company;
    const rawProjectType = body.project_type;
    const rawSubject = body.subject;
    const rawMessage = body.message;

    if (!rawName || typeof rawName !== 'string' || !rawName.trim()) {
      return NextResponse.json(
        { success: false, error: 'Please enter your name.' },
        { status: 400 }
      );
    }
    if (rawName.trim().length > 100) {
      return NextResponse.json(
        { success: false, error: 'Name must not exceed 100 characters.' },
        { status: 400 }
      );
    }

    if (!rawEmail || typeof rawEmail !== 'string' || !isValidEmail(rawEmail)) {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid work email address.' },
        { status: 400 }
      );
    }
    if (rawEmail.trim().length > 150) {
      return NextResponse.json(
        { success: false, error: 'Email address must not exceed 150 characters.' },
        { status: 400 }
      );
    }

    if (!rawMessage || typeof rawMessage !== 'string' || rawMessage.trim().length < 5) {
      return NextResponse.json(
        { success: false, error: 'Please enter a message of at least 5 characters.' },
        { status: 400 }
      );
    }
    if (rawMessage.trim().length > 3000) {
      return NextResponse.json(
        { success: false, error: 'Message must not exceed 3000 characters.' },
        { status: 400 }
      );
    }

    const { toEmail, outlookEmail } = getMicrosoftConfig();
    const tokenResult = await getValidAccessToken().catch(() => null);
    let accessToken = tokenResult?.accessToken;
    let senderUserEmail: string | undefined;

    if (!accessToken) {
      accessToken = await getAppAccessToken();
      senderUserEmail = outlookEmail || toEmail;
    }

    const name = escapeHtml(rawName);
    const email = rawEmail.trim();
    const safeEmail = escapeHtml(email);
    const phone = rawPhone ? escapeHtml(rawPhone) : 'Not provided';
    const company = rawCompany ? escapeHtml(rawCompany) : 'Not specified';
    const projectType = rawProjectType ? escapeHtml(rawProjectType) : 'General enquiry';
    const customSubject = rawSubject ? escapeHtml(rawSubject) : projectType;
    const message = escapeHtml(rawMessage);
    const submissionTime = new Date().toUTCString();

    const emailSubject = `New Contact Enquiry: ${name}${company !== 'Not specified' ? ` (${company})` : ''} — ${customSubject}`;

    const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; background-color: #f7f7f7; color: #141413; margin: 0; padding: 24px; }
    .container { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06); border: 1px solid #e6e6e6; }
    .header { background: #0b0b0b; padding: 24px 28px; color: #ffffff; border-bottom: 3px solid #f26b1d; }
    .header h1 { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
    .header p { margin: 4px 0 0; font-size: 13px; color: #a3a3a3; }
    .content { padding: 28px; }
    .field-row { margin-bottom: 16px; border-bottom: 1px solid #f0f0f0; padding-bottom: 12px; }
    .field-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #707070; font-weight: 700; margin-bottom: 4px; }
    .field-value { font-size: 15px; color: #0b0b0b; font-weight: 500; }
    .message-box { background: #fafafa; border-left: 4px solid #f26b1d; padding: 16px; border-radius: 4px; margin-top: 10px; white-space: pre-wrap; font-size: 14.5px; line-height: 1.6; color: #1f1f1f; }
    .footer { background: #fdfdfd; padding: 16px 28px; font-size: 12px; color: #707070; text-align: center; border-top: 1px solid #eeeeee; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>New Contact Enquiry</h1>
      <p>Perpetual Civil Design Ltd · Website Contact Portal</p>
    </div>
    <div class="content">
      <div class="field-row">
        <div class="field-label">Visitor Name</div>
        <div class="field-value">${name}</div>
      </div>
      <div class="field-row">
        <div class="field-label">Email Address</div>
        <div class="field-value"><a href="mailto:${safeEmail}" style="color:#f26b1d;text-decoration:none;font-weight:600">${safeEmail}</a></div>
      </div>
      <div class="field-row">
        <div class="field-label">Mobile Number</div>
        <div class="field-value">${phone}</div>
      </div>
      <div class="field-row">
        <div class="field-label">Company / Organization</div>
        <div class="field-value">${company}</div>
      </div>
      <div class="field-row">
        <div class="field-label">Subject / Project Type</div>
        <div class="field-value">${customSubject}</div>
      </div>
      <div class="field-row">
        <div class="field-label">Submitted At</div>
        <div class="field-value">${submissionTime}</div>
      </div>
      <div class="field-row" style="border-bottom:none">
        <div class="field-label">Enquiry Message</div>
        <div class="message-box">${message}</div>
      </div>
    </div>
    <div class="footer">
      Delivered to ${escapeHtml(toEmail)} via Microsoft 365 Graph API · <a href="https://civildesignltd.com/" style="color:#f26b1d;text-decoration:none;">Perpetual Civil Design Ltd</a>
    </div>
  </div>
</body>
</html>
    `.trim();

    await sendGraphMail({
      accessToken,
      senderUserEmail,
      toEmail,
      replyToEmail: email,
      replyToName: rawName.trim(),
      subject: emailSubject,
      htmlContent,
    });

    const response = NextResponse.json({
      success: true,
      message:
        'Thank you! Your enquiry has been received. Our engineering team will review it and reply shortly.',
    });

    if (tokenResult?.updatedEncryptedCookie) {
      response.cookies.set(OAUTH_TOKEN_COOKIE, tokenResult.updatedEncryptedCookie, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: 60 * 60 * 24 * 30,
      });
    }

    return response;
  } catch (err) {
    console.error(
      '[PCD Contact API Error]:',
      err instanceof Error ? err.message : 'Unexpected server error'
    );
    return NextResponse.json(
      {
        success: false,
        error:
          'Unable to deliver message at this time. Please contact us directly at Info@civildesignltd.com.',
      },
      { status: 500 }
    );
  }
}
