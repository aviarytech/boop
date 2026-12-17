/**
 * LLM mode controls: the Settings switch and the banner shown while it is on.
 *
 * LLM mode is for computer-use agents reading the screen. It changes only how
 * the page looks (contrast, density, visible labels, no motion). It loads no
 * other data, grants nothing and performs nothing on its own. It sits beside
 * the existing dark mode switch, which keeps its saved value underneath.
 */

import { useSettings } from '../hooks/useSettings';

/** Settings → Appearance row, styled like the dark mode switch above it. */
export function LlmModeSetting() {
  const { llmMode, setLlmMode, haptic } = useSettings();
  return (
    <div className="flex items-center justify-between py-3" data-testid="llm-mode-setting">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="w-9 h-9 flex-none rounded-[10px] flex items-center justify-center bg-[var(--boop-panel)] text-[11px] font-bold text-[var(--boop-ink)]"
        >
          AI
        </span>
        <div>
          <p className="font-medium text-[var(--boop-ink)]">LLM Mode</p>
          <p className="text-sm text-[var(--boop-muted)]" id="llm-mode-description">
            {llmMode
              ? 'On: high contrast, labelled and dense for AI agents using the screen'
              : 'Off. For AI agents using the screen; display only'}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          haptic('light');
          setLlmMode(!llmMode);
        }}
        className={`relative w-14 h-8 flex-none rounded-full transition-colors ${
          llmMode ? 'bg-amber-500' : 'bg-[color-mix(in_oklch,var(--boop-ink)_20%,transparent)]'
        }`}
        role="switch"
        aria-checked={llmMode}
        aria-label="Toggle LLM mode"
        aria-describedby="llm-mode-description"
        data-llm-label="off"
      >
        <div
          className={`absolute top-1 w-6 h-6 bg-white rounded-full shadow-md transition-transform ${
            llmMode ? 'translate-x-7' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}

/**
 * Shown in the header while LLM mode is on: says what the mode is and is
 * not, and gives a one-click way back. Never acts on its own.
 */
export function LlmModeBanner() {
  const { llmMode, setLlmMode } = useSettings();
  if (!llmMode) return null;
  return (
    <div
      role="region"
      aria-label="LLM mode"
      data-testid="llm-mode-banner"
      className="border-t border-[var(--boop-line)] bg-[var(--boop-panel)] text-[var(--boop-ink)]"
    >
      <div className="container mx-auto px-4 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <strong>LLM mode: on.</strong>
        <span>Display only. Same data and permissions; nothing runs automatically.</span>
        <button
          type="button"
          onClick={() => setLlmMode(false)}
          className="ml-auto rounded-md border border-[var(--boop-ink)] px-2 py-0.5 font-semibold"
        >
          Exit LLM mode
        </button>
      </div>
    </div>
  );
}
