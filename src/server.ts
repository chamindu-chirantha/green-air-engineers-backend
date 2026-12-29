import { app } from './app.js';
import { connectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { startReminderWorker } from './services/reminderService.js';

async function startServer(): Promise<void> {
  if (env.mongoUri) {
    try {
      await connectDatabase();
      console.log('Connected to MongoDB Atlas.');
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown database error';
      console.error(`MongoDB connection failed: ${message}`);
    }
  } else {
    console.warn(
      'MONGODB_URI is not set in backend/.env. Server starting without database connection.',
    );
  }

  startReminderWorker();

  app.listen(env.port, () => {
    console.log(`AC Care backend running on http://localhost:${env.port}`);
  });
}

void startServer();
