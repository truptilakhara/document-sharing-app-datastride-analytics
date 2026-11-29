export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '127.0.0.1',
  mongoUri: process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017',
  dbName: process.env.MONGODB_DB ?? 'datastride_workspace',
  storageDir: process.env.STORAGE_DIR ?? './storage',
  secureCookies: process.env.COOKIE_SECURE === 'true',
};
