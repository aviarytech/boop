/**
 * Appearance picker: Light, Dark or LLM mode.
 *
 * LLM mode is for computer-use agents reading the screen. It changes only how
 * the page looks (contrast, density, visible labels, no motion). It loads no
 * other data, grants nothing and performs nothing on its own.
 */

import { useSettings } from '../hooks/useSettings';

export type Appearance = 'light' | 'dark' | 'llm';

const OPTIONS: { value: Appearance; label: string; hint: string }[] = [
  { value: 'light', label: 'Light', hint: 'Standard light theme' },
  { value: 'dark', label: 'Dark', hint: 'Standard dark theme' },
  { value: 'llm', label: 'LLM', hint: 'High contrast, dense and labelled, for AI agents using the screen' },
];

export function AppearanceControl() {
  const { darkMode, setDarkMode, llmMode, setLlmMode, haptic } = useSettings();
  const current: Appearance = llmMode ? 'llm' : darkMode ? 'dark' : 'light';

  const choose = (next: Appearance) => {
    if (next === current) return;
    haptic('light');
    if (next === 'llm') {
      setLlmMode(true);
      return;
    }
    // Order matters: leave LLM mode first so the dark class lands correctly.
    if (llmMode) setLlmMode(false);
    if (darkMode !== (next === 'dark')) setDarkMode(next === 'dark');
  };

  const description = OPTIONS.find(o => o.value === current)!.hint;

  return (
    <div className="py-3" data-testid="appearance-control">
      <p id="appearance-label" className="font-medium text-[var(--boop-ink)]">Theme</p>
      <p className="text-sm text-[var(--boop-muted)] mb-2" id="appearance-description">
        Current: {OPTIONS.find(o => o.value === current)!.label}. {description}.
      </p>
      <div
        role="radiogroup"
        aria-labelledby="appearance-label"
        aria-describedby="appearance-description"
        className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--boop-panel)] p-1"
      >
        {OPTIONS.map(option => {
          const selected = option.value === current;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              title={option.hint}
              data-appearance={option.value}
              onClick={() => choose(option.value)}
              className={[
                'rounded-lg px-3 py-2 text-[14px] font-semibold transition-colors',
                selected
                  ? 'bg-[var(--boop-card)] text-[var(--boop-ink)] shadow-[0_0_0_1px_var(--boop-line)]'
                  : 'text-[var(--boop-muted)] hover:text-[var(--boop-ink)]',
              ].join(' ')}
            >
              {option.label}
              {selected && <span className="sr-only"> (selected)</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Shown under the header while LLM mode is on: says what the mode is and is
 * not, and gives a one-click way back. Never acts on its own.
 */
export function LlmModeBanner() {
  const { llmMode, setLlmMode } = useSettings();
  if (!llmMode) return null;
  return (
    <div
      role="status"
      data-testid="llm-mode-banner"
      className="llm-banner border-b border-[var(--boop-line)] bg-[var(--boop-panel)] text-[var(--boop-ink)]"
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
