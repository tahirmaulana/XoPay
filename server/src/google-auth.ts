import jwt, { type SignOptions } from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { config } from './config';

const googleClient = new OAuth2Client(config.GOOGLE_CLIENT_ID);

interface GoogleIdentity {
  subject: string;
  email: string;
  displayName: string;
}

interface OnboardingTokenPayload {
  type: 'GOOGLE_ONBOARDING';
  googleSub: string;
  email: string;
  displayName: string;
}

export async function verifyGoogleCredential(
  credential: string
): Promise<GoogleIdentity> {
  const ticket = await googleClient.verifyIdToken({
    idToken: credential,
    audience: config.GOOGLE_CLIENT_ID,
  });

  const payload = ticket.getPayload();

  if (
    !payload ||
    !payload.sub ||
    !payload.email ||
    payload.email_verified !== true
  ) {
    throw new Error('Google identity tidak valid');
  }

  return {
    subject: payload.sub,
    email: payload.email.toLowerCase(),
    displayName:
      payload.name?.trim() ||
      payload.email.split('@')[0] ||
      'XoPay User',
  };
}

export function createGoogleOnboardingToken(
  identity: GoogleIdentity
): string {
  const options: SignOptions = {
    expiresIn: '10m',
    subject: identity.subject,
  };

  return jwt.sign(
    {
      type: 'GOOGLE_ONBOARDING',
      googleSub: identity.subject,
      email: identity.email,
      displayName: identity.displayName,
    } satisfies OnboardingTokenPayload,
    config.JWT_SECRET,
    options
  );
}

export function verifyGoogleOnboardingToken(
  token: string
): OnboardingTokenPayload {
  const payload = jwt.verify(
    token,
    config.JWT_SECRET
  ) as Partial<OnboardingTokenPayload>;

  if (
    payload.type !== 'GOOGLE_ONBOARDING' ||
    typeof payload.googleSub !== 'string' ||
    typeof payload.email !== 'string' ||
    typeof payload.displayName !== 'string'
  ) {
    throw new Error('Onboarding token tidak valid');
  }

  return payload as OnboardingTokenPayload;
}
