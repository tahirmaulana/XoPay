import type { NextFunction, Response } from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { config } from './config';
import type { AuthenticatedRequest, AuthenticatedUser } from './types';

interface TokenPayload {
  sub: string;
  walletId: string;
  username: string;
  displayName: string;
}

export function createToken(user: AuthenticatedUser): string {
  const options: SignOptions = {
    expiresIn: config.JWT_EXPIRES_IN as SignOptions['expiresIn']
  };

  return jwt.sign(
    {
      walletId: user.walletId,
      username: user.username,
      displayName: user.displayName
    },
    config.JWT_SECRET,
    {
      subject: user.userId,
      ...options
    }
  );
}

export function requireAuth(
  request: AuthenticatedRequest,
  response: Response,
  next: NextFunction
): void {
  const value = request.headers.authorization ?? '';
  const token = value.replace(/^Bearer\s+/i, '');

  if (!token) {
    response.status(401).json({ error: 'Unauthorized' });
    return;
  }

  try {
    const payload = jwt.verify(token, config.JWT_SECRET) as TokenPayload;

    if (
      typeof payload.sub !== 'string' ||
      typeof payload.walletId !== 'string' ||
      typeof payload.username !== 'string' ||
      typeof payload.displayName !== 'string'
    ) {
      throw new Error('Invalid token payload');
    }

    request.auth = {
      userId: payload.sub,
      walletId: payload.walletId,
      username: payload.username,
      displayName: payload.displayName
    };

    next();
  } catch {
    response.status(401).json({ error: 'Unauthorized' });
  }
}
