import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { getDatabaseHealth } from './config/db.js';
import { env } from './config/env.js';
import {
  requireOwnerAuth,
  type AuthenticatedRequest,
} from './middleware/requireOwnerAuth.js';
import { acUnitRouter } from './routes/acUnitRoutes.js';
import { authRouter } from './routes/authRoutes.js';
import { customerRouter } from './routes/customerRoutes.js';
import { invoiceRouter } from './routes/invoiceRoutes.js';
import { quotationRouter } from './routes/quotationRoutes.js';
import { reminderRouter } from './routes/reminderRoutes.js';
import { reportRouter } from './routes/reportRoutes.js';
import { serviceRouter } from './routes/serviceRoutes.js';

export const app = express();

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'https://green-air-engineers.greenair-lk.workers.dev',
];

const allowedOrigins = Array.from(
  new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...env.clientUrl
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  ]),
);

app.set('trust proxy', 1);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = origin.replace(/\/+$/, '');
      if (allowedOrigins.includes(normalized)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  }),
);
app.use(express.json());
app.use(cookieParser());

app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'ac-care-backend',
    health: '/api/health',
  });
});

app.get('/api/health', async (_req, res) => {
  const dbHealth = await getDatabaseHealth();
  const isHealthy = dbHealth.status === 'connected' && dbHealth.pingOk;

  res.status(isHealthy || !dbHealth.configured ? 200 : 503).json({
    status: isHealthy ? 'ok' : 'degraded',
    service: 'ac-care-backend',
    environment: env.nodeEnv,
    database: dbHealth,
    timestamp: new Date().toISOString(),
  });
});

app.use('/api/auth', authRouter);
app.use('/api/customers', customerRouter);
app.use('/api/ac-units', acUnitRouter);
app.use('/api/invoices', invoiceRouter);
app.use('/api/quotations', quotationRouter);
app.use('/api/reminders', reminderRouter);
app.use('/api/reports', reportRouter);
app.use('/api/services', serviceRouter);

// Protected business API routes require an authenticated owner session.
const protectedRouter = express.Router();
protectedRouter.use(requireOwnerAuth);
protectedRouter.get('/ping', (req: AuthenticatedRequest, res) => {
  res.json({ ok: true, owner: req.owner });
});

app.use('/api/business', protectedRouter);
