import { Container, getContainer } from '@cloudflare/containers';

/** Worker secrets / vars passed through to the backend's process.env. */
interface Env {
  BACKEND: DurableObjectNamespace<Backend>;
  MONGO_URI: string;
  JWT_SECRET: string;
  ADMIN_EMAIL: string;
  ADMIN_PASSWORD: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
}

const PASSED_THROUGH = [
  'MONGO_URI',
  'JWT_SECRET',
  'ADMIN_EMAIL',
  'ADMIN_PASSWORD',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
  'AI_API_KEY',
  'AI_BASE_URL',
  'AI_MODEL',
] as const;

export class Backend extends Container<Env> {
  defaultPort = 3000;
  // Stays up while the app is in use (Socket.IO traffic counts as activity);
  // after an idle hour it stops, and the next request starts it again.
  sleepAfter = '1h';

  constructor(ctx: DurableObjectState<Env>, env: Env) {
    super(ctx, env);
    const vars: Record<string, string> = {
      PORT: '3000',
      NODE_ENV: 'production',
      JWT_EXPIRES_IN: '7d',
      GEOCODE_BASE_URL: 'https://nominatim.openstreetmap.org',
    };
    for (const key of PASSED_THROUGH) {
      const value = env[key];
      if (value) vars[key] = value;
    }
    this.envVars = vars;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // One shared instance: realtime dispatch state lives in its memory.
    return getContainer(env.BACKEND, 'main').fetch(request);
  },
} satisfies ExportedHandler<Env>;
