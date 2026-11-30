import type { Request } from 'express';

export interface AuthenticatedUser {
  userId: string;
  walletId: string;
  username: string;
  displayName: string;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedUser;
}
