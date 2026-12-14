import * as Sentry from '@sentry/react'
import { scrubDeep } from './scrubUrls'

export function initSentry() {
  const dsn = import.meta.env.VITE_SENTRY_DSN

  if (!dsn) {
    return
  }

  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({
        maskAllText: false,
        blockAllMedia: false,
        // Replay's breadcrumb and span frames (navigation, fetch URLs) pass through here.
        beforeAddRecordingEvent: (event) => scrubDeep(event),
      }),
    ],
    // Performance monitoring: 10% of transactions in production, 100% in dev
    tracesSampleRate: import.meta.env.PROD ? 0.1 : 1.0,
    // Session replay: 1% of sessions, 100% of sessions with errors
    replaysSessionSampleRate: 0.01,
    replaysOnErrorSampleRate: 1.0,
    // Sign-in returns carry one-time codes in the URL (src/lib/scrubUrls.ts): never send them.
    beforeSend: (event) => scrubDeep(event),
    beforeSendTransaction: (event) => scrubDeep(event),
    beforeBreadcrumb: (breadcrumb) => scrubDeep(breadcrumb),
  })
  // Replay events (their `urls` list) skip beforeSend but do pass event processors.
  Sentry.getGlobalScope().addEventProcessor((event) => scrubDeep(event))
}

export { Sentry }
