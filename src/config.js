// Tunable values for the app, grouped by area.

// Console
// Max no. of log entries kept in the console. Older ones get dropped.
export const CONSOLE_MAX_LOGS = 1000;
// Logs arriving within this window (ms) get rendered together in one update.
export const CONSOLE_LOG_FLUSH_DELAY_MS = 16;

// Saved items pane
// Wait for typing to pause this long (ms) before filtering the saved items.
export const SEARCH_DEBOUNCE_MS = 150;
