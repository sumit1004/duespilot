import { randomBytes } from 'node:crypto'

// Loaded before db.js and the provider modules, including in Node test workers.
Object.assign(process.env, {
  NODE_ENV: 'test',
  SESSION_SECRET: randomBytes(32).toString('hex'),
  FRONTEND_URL: 'http://localhost:5173',
  PUBLIC_BASE_URL: 'http://localhost:5000',
  COOKIE_SECURE: 'false',
  CORS_ORIGINS: '',
  LIVE_EMAIL_ENABLED: 'false',
  EMAIL_USER: '',
  EMAIL_APP_PASSWORD: '',
  ALLOWED_BUYER_EMAILS: '',
  GEMINI_API_KEY: '',
  ATTENDANCE_PUBLIC_ORIGIN: '',
  WORKFORCE_WA_TOKEN: '',
  WORKFORCE_WA_APP_SECRET: '',
  WORKFORCE_WA_VERIFY_TOKEN: '',
  WORKFORCE_WA_BUSINESS_ID: '',
  RAZORPAY_ENABLED: 'false',
  RAZORPAY_KEY_ID: '',
  RAZORPAY_KEY_SECRET: '',
  RAZORPAY_WEBHOOK_SECRET: '',
  RAZORPAY_EXPECTED_ACCOUNT_ID: '',
  RAZORPAY_WEBHOOK_ENABLED: 'false',
  RAZORPAY_MODE: 'test',
  RAZORPAY_WORKSPACE_ID: '',
})
