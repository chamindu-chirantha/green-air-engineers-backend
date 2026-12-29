import type { Request, Response } from 'express';
import { app } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';

export default async function handler(
  req: Request,
  res: Response,
): Promise<void> {
  if (env.mongoUri) {
    await connectDatabase();
  }
  app(req, res);
}
