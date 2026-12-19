import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env';
import { router } from './routes';
import { errorHandler } from './shared/middlewares/error-handler';

// Предупреждение о X-Forwarded-For без TRUST_PROXY - один раз за процесс
let xffWarned = false;

export function createApp() {
  const app = express();

  // Настраивается через TRUST_PROXY (по умолчанию - без прокси: X-Forwarded-For не доверяем)
  app.set('trust proxy', env.TRUST_PROXY);
  if (env.TRUST_PROXY === false) {
    app.use((req, _res, next) => {
      if (!xffWarned && req.headers['x-forwarded-for'] !== undefined) {
        xffWarned = true;
        console.warn(
          '[app] пришёл X-Forwarded-For, но TRUST_PROXY=false: сервис, похоже, за прокси - все клиенты видны под IP прокси. Задайте TRUST_PROXY (см. README)'
        );
      }
      next();
    });
  }

  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  // Для API достаточно настроек по умолчанию; CSP не нужен (сервис отдаёт только JSON)
  app.use(helmet({ contentSecurityPolicy: false }));
  // Логи без query-строки: в ней могут оказаться токены и ПДн
  morgan.token('path', req => (req as express.Request).path);
  app.use(
    morgan(
      env.NODE_ENV === 'production'
        ? ':remote-addr - :remote-user [:date[clf]] ":method :path HTTP/:http-version" :status :res[content-length] ":user-agent"'
        : ':method :path :status :response-time ms - :res[content-length]'
    )
  );
  app.disable('x-powered-by');
  app.use(cookieParser());
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.use('/api', router);

  app.use((_req, res) => {
    return res.status(404).json({ message: 'Not found' });
  });

  app.use(errorHandler);

  return app;
}
