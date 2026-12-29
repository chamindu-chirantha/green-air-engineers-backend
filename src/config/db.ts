import mongoose from 'mongoose';
import { env, requireMongoUri } from './env.js';

export type DatabaseStateLabel =
  | 'disconnected'
  | 'connected'
  | 'connecting'
  | 'disconnecting'
  | 'unknown';

const READY_STATE_LABELS: Record<number, DatabaseStateLabel> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

let pendingConnect: Promise<void> | null = null;

export async function connectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }
  if (pendingConnect) {
    return pendingConnect;
  }

  const uri = requireMongoUri();
  mongoose.set('strictQuery', true);

  pendingConnect = mongoose
    .connect(uri, {
      serverSelectionTimeoutMS: 5000,
    })
    .then(() => undefined)
    .finally(() => {
      pendingConnect = null;
    });

  return pendingConnect;
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export async function getDatabaseHealth(): Promise<{
  configured: boolean;
  status: DatabaseStateLabel;
  readyState: number;
  pingOk: boolean;
}> {
  const readyState = mongoose.connection.readyState;
  const status = READY_STATE_LABELS[readyState] ?? 'unknown';

  let pingOk = false;
  if (readyState === 1 && mongoose.connection.db) {
    try {
      await mongoose.connection.db.admin().ping();
      pingOk = true;
    } catch {
      pingOk = false;
    }
  }

  return {
    configured: Boolean(env.mongoUri),
    status,
    readyState,
    pingOk,
  };
}
