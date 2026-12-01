import { createHash, createHmac } from 'node:crypto';
import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';

const levelName = 'stackaura-representative-kyc';
const origin = 'https://api.sumsub.com';
const host = 'in.sumsub.com';

function configuration(live = false) {
  if (live) {
    const token = process.env.SUMSUB_LIVE_APP_TOKEN?.trim();
    const secret = process.env.SUMSUB_LIVE_SECRET_KEY?.trim();
    return token && !token.startsWith("sbx:") && secret ? { token, secret } : null;
  }
  const token = process.env.SUMSUB_APP_TOKEN?.trim();
  const secret = process.env.SUMSUB_SECRET_KEY?.trim();
  return token?.startsWith('sbx:') && secret ? { token, secret } : null;
}

export const liveAvailable = () => Boolean(configuration(true));

export const sandboxAvailable = () => Boolean(configuration());

export function externalUserId(merchantId: string, userId: string) {
  return 'stackaura-rep-' + createHash('sha256')
    .update(JSON.stringify([merchantId, userId])).digest('hex');
}

async function request(method: 'GET' | 'POST', path: string, payload?: object, live = false) {
  const config = configuration(live);
  if (!config) throw new ServiceUnavailableException('Sumsub is not configured');
  const body = payload ? JSON.stringify(payload) : undefined;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac('sha256', config.secret)
    .update(timestamp + method + path + (body ?? '')).digest('hex');
  try {
    const response = await fetch(origin + path, {
      method, body, redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: {
        'Content-Type': 'application/json',
        'X-App-Token': config.token,
        'X-App-Access-Ts': timestamp,
        'X-App-Access-Sig': signature,
      },
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw new Error('Provider rejected request');
    return await response.json();
  } catch {
    throw new BadGatewayException('Sumsub is unavailable. Try again shortly.');
  }
}

export async function sandboxLink(userId: string, live = false, email?: string) {
  const data = await request('POST', '/resources/sdkIntegrations/levels/-/websdkLink', {
    levelName: live ? levelName + "-live" : levelName, userId, ttlInSecs: 600,
    ...(live && email ? { applicantIdentifiers: { email } } : {}),
    ...(live ? {
      redirect: {
        successUrl: 'https://www.stackaura.co.za/dashboard/verification/individual?sumsubReturn=1',
        rejectUrl: 'https://www.stackaura.co.za/dashboard/verification/individual?sumsubReturn=1',
      },
    } : {}),
  }, live);
  const url = URL.parse(typeof data?.url === 'string' ? data.url : '');
  if (url?.protocol !== 'https:' || url.host !== host || url.username || url.password ||
      !url.pathname.startsWith('/websdk/p/')) {
    throw new BadGatewayException('Sumsub did not return a valid verification link');
  }
  return { url: url.href };
}

export async function sandboxStatus(userId: string, live = false) {
  const data = await request('GET', `/resources/applicants/-;externalUserId=${encodeURIComponent(userId)}/one`, undefined, live);
  if (!data) return { status: 'NOT_STARTED' };
  if (data.externalUserId !== userId || data.review?.levelName !== (live ? levelName + "-live" : levelName)) {
    throw new BadGatewayException('Sumsub returned an unexpected applicant');
  }
  const { reviewStatus, reviewResult } = data.review;
  if (reviewStatus === 'completed' && reviewResult?.reviewAnswer === 'GREEN') return { status: live ? 'APPROVED' : 'SIMULATED_APPROVED' };
  if (reviewStatus === 'completed' && reviewResult?.reviewAnswer === 'RED') return { status: live ? 'REJECTED' : 'SIMULATED_REJECTED' };
  if (reviewStatus === 'init' || reviewStatus === 'awaitingUser') return { status: 'IN_PROGRESS' };
  return { status: 'PENDING' };
}
