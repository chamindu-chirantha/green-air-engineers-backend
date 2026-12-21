import dotenv from 'dotenv';

dotenv.config();

export interface EnvConfig {
  nodeEnv: string;
  port: number;
  clientUrl: string;
  mongoUri: string | null;
  jwtSecret: string | null;
  jwtExpiresIn: string;
}

export const env: EnvConfig = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 5000),
  clientUrl: process.env.CLIENT_URL ?? 'http://localhost:5173',
  mongoUri: process.env.MONGODB_URI?.trim() || null,
  jwtSecret: process.env.JWT_SECRET?.trim() || null,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || '7d',
};

export function requireMongoUri(): string {
  if (!env.mongoUri) {
    throw new Error(
      'MONGODB_URI is not set. Add it to backend/.env (never commit secrets).',
    );
  }
  return env.mongoUri;
}

export function requireJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim() || env.jwtSecret;
  if (!secret || secret.length < 16) {
    throw new Error(
      'JWT_SECRET is missing or too short (minimum 16 characters). Set it in backend/.env.',
    );
  }
  return secret;
}
