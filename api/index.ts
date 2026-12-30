import type { Request, Response } from 'express';
import { app } from '../src/app.js';
import { connectDatabase } from '../src/config/db.js';
import { env } from '../src/config/env.js';

export default async function handler(
  req: Request,
  res: Response,
): Promise<void> {
  const reqUrl = req.url || '/';
  const isHealthCheck = reqUrl === '/api/health' || reqUrl.startsWith('/api/health?');

  if (env.mongoUri && !isHealthCheck) {
    try {
      await connectDatabase();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Database connection failed';
      console.error('Serverless MongoDB connection error:', message);
      res.status(503).json({
        error:
          'Database connection unavailable. Check MONGODB_URI and Atlas Network Access (0.0.0.0/0).',
      });
      return;
    }
  } else if (env.mongoUri && isHealthCheck) {
    try {
      await connectDatabase();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Database connection failed';
      console.error('Health check MongoDB connection error:', message);
    }
  }

  await new Promise<void>((resolve) => {
    res.on('finish', resolve);
    res.on('close', resolve);
    app(req, res);
  });
}
