export default () => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  mongoUri: process.env.MONGO_URI ?? 'mongodb://localhost:27017/mycar',
  jwt: {
    secret: process.env.JWT_SECRET ?? 'change-me',
    expiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  },
  geocodeBaseUrl:
    process.env.GEOCODE_BASE_URL ?? 'https://nominatim.openstreetmap.org',
  admin: {
    email: process.env.ADMIN_EMAIL ?? 'owner@mycar.com',
    password: process.env.ADMIN_PASSWORD ?? 'change-me-admin',
  },
  ai: {
    // Server-side only: the app never sees this key. Any OpenAI-compatible
    // chat endpoint works; the default is Google Gemini's free tier.
    apiKey: process.env.AI_API_KEY ?? process.env.GEMINI_API_KEY ?? null,
    baseUrl:
      process.env.AI_BASE_URL ??
      'https://generativelanguage.googleapis.com/v1beta/openai',
    // Google's alias for its newest Flash-Lite: answers on the free tier
    // when the full Flash is turned away for "high demand" (503).
    model: process.env.AI_MODEL ?? 'gemini-flash-lite-latest',
    // Asked instead when the first model is busy (503) before any text.
    fallbackModel: process.env.AI_FALLBACK_MODEL ?? 'gemini-3.1-flash-lite',
  },
  firebase: {
    // Preferred on cloud hosts (e.g. Render): paste the whole service-account JSON as one env var.
    serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON ?? null,
    // Preferred for local dev: path to the downloaded service-account file (gitignored).
    serviceAccountPath:
      process.env.FIREBASE_SERVICE_ACCOUNT_PATH ?? 'firebase-service-account.json',
  },
});
