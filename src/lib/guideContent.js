/* FinJournal OS v13.17.8 — in-app Guide content ("How to use").
 *
 * Precise, section-by-section instructions for the whole app. This is
 * static content: it ships inside the Guide page chunk, is preloaded
 * in the background after sign-in and cached by the service worker
 * like every other hashed asset, so opening the Guide is instant and
 * works the same on phone, tablet and computer. English only, like
 * the rest of the interface.
 *
 * Each section: what it is for, the exact steps, and the rules that
 * keep the numbers correct. `link` jumps straight to that section.
 */

export const GUIDE_SECTIONS = [
  {
    id: 'start',
    title: 'Getting started',
    summary: 'Register, verify your email, wait for approval, then set up your base currency and first account.',
    steps: [
      'Open the app and choose Register. Use your own email address and a strong password.',
      'Type the 6-digit code sent to your email to verify the account (check the spam folder if it does not arrive).',
      'A new account waits for staff approval before it can sign in. The Owner or an Admin approves it from Admin → Users.',
      'After your first sign-in, open Settings → Profile and confirm your name, base currency and timezone. Every total in the app is converted into this base currency.',
      'Open Finance → Accounts and add your first account, wallet or cash balance with its currency and opening balance.',
      'Record your first transaction in Finance → Transactions, or use the centre Add button on the phone.',
    ],
    rules: [
      'Your data is private: every user sees only their own records. Staff manage accounts and modules, never other users’ money or trades.',
      'Recovery codes, approval notices and emailed reports always go to your own registered email address.',
      'If you forget your password, use “Forgot password” on the sign-in screen; the reset code is emailed to you. Never share a code or password with anyone.',
    ],
    link: { view: 'settings', sub: 'profile', label: 'Open Settings → Profile' },
  },
  {
    id: 'home',
    title: 'Home (Dashboard)',
    summary: 'Your money and trading at a glance: balances, this month’s cash flow, selected Finance and Trading analytics, budgets, planning, work and shopping.',
    steps: [
      'Use the month picker at the top to change the month for balances, cash flow and the mini-widgets.',
      'Read Total balance first: it converts every account into your base currency. Each currency also keeps its own card.',
      'Finance analytics (12 months) shows income, expenses, net, saving and debt movement, your top spending categories and the balance trend — the same calculation as Finance → Analytics, unfiltered.',
      'Trading analytics shows net PnL, win rate, profit factor, maximum drawdown, average risk-to-reward, expectancy, average win/loss, best and worst trade, streaks, and your strongest strategy, instrument and session — the same calculation as Trading → Analytics.',
      'Use the quick actions and the Open buttons to jump into Finance, Trading, Budgets, Work hours or Shopping.',
    ],
    rules: [
      'Home is never Finance-filtered: it always shows overall balances, opening balances included.',
      'If an exchange rate is missing, the affected currency is excluded from base-currency totals and a warning names it — amounts are never converted 1:1. Add a dated rate in Settings → Exchange rates.',
      'Debt is shown as a positive movement (received + paid), never as a negative value.',
      'Every fresh launch, reopen or refresh starts on Home — even if the browser restored another page, and even from a link straight to another section. Once the app is open, moving between pages, and browser Back/Forward, work normally until you close or refresh it.',
      'Home loads first and instantly; the other pages and their data are prepared quietly in the background, so moving between pages does not reload or flash a skeleton after the first visit.',
    ],
    link: { view: 'dashboard', label: 'Open Home' },
  },
  {
    id: 'finance',
    title: 'Finance',
    summary: 'Accounts, transactions, transfers, types, budgets, goals, debts, calendar and analytics — with one shared filter for the whole section.',
    steps: [
      'Accounts: add each bank account, wallet or cash balance with its currency and opening balance. Edit or archive accounts here.',
      'Transactions: add income, expenses, saving and debt entries. Choose Type, Subtype, Category, Account, date (dd/mmm/yyyy) and amount; Direction is Receive (+) or Payment (−).',
      'Transfers: moving money between your own accounts is an Internal Transfer — record it as a transfer, never as income plus expense. The transaction form also contains Transfer for this.',
      'Types: rename or extend Types, Subtypes and Categories. The structure is fixed: Income (Fixed, Variable), Expenses (Needed, Wanted), Saving (Fixed, Variable), Debt (Debt I Owe, Debt Owed To Me), Transfer (Internal Transfer).',
      'Budgets, Goals and Debts tabs inside Finance show the filtered view of those records; Calendar shows entries by day; Analytics charts cash flow, spending, budgets and balance trend over 6/12/24 months, All time or a Custom range.',
      'Import statement (Transactions tab): import one bank PDF/CSV statement at a time, check the preview and totals exactly, and confirm before anything is recorded. Duplicates are skipped.',
      'Editing a transaction keeps your place: same tab, filters, list length and scroll position, with the saved row highlighted.',
    ],
    rules: [
      'The Finance filter (Period, Type, Subtype, Category, Account — multi-select) applies to every Finance section at once. With no filter, everything is shown; while a filter is active, every amount is calculated only from the transactions and transfers that remain after filtering.',
      'Saving is set aside, not an expense. Debt movement is positive, with received and paid kept as a labelled split.',
      'Delete-all-transactions is guarded: exact-count preview, backup first, password plus typing DELETE. Transfers are kept unless you tick them.',
      'Amounts without a dated exchange rate are excluded from base totals with a warning — never converted 1:1.',
    ],
    link: { view: 'finance', sub: 'transactions', label: 'Open Finance → Transactions' },
  },
  {
    id: 'budgets',
    title: 'Budgets',
    summary: 'Plan a spending or income limit for a month and watch actual against planned.',
    steps: [
      'Choose the month, then add a budget: name, kind, planned amount and currency, and link it to a category if you want actuals to fill in automatically.',
      'Copy last month’s budgets with one action when the plan repeats.',
      'Archive a budget you no longer use instead of deleting its history.',
    ],
    rules: [
      'Actuals come from your real transactions in that month — nothing is estimated.',
      'Overall (monthly/yearly) budget rows are kept separate and never double-counted.',
      'Home shows the same planned/actual totals for the selected month.',
    ],
    link: { view: 'budgets', label: 'Open Budgets' },
  },
  {
    id: 'planning',
    title: 'Planning',
    summary: 'Plan income, expenses and saving ahead, then link real transactions to see planned against actual.',
    steps: [
      'Add a plan for the month: title, kind, planned amount and date.',
      'When the money actually moves, link the real transaction(s) to the plan; the linked transactions determine the actual amount.',
      'Copy plans from the previous month when they repeat; archive finished plans.',
    ],
    rules: [
      'A plan never changes your balances — only linked real transactions count as actual.',
      'Home shows planned, actual and the difference for the selected month.',
    ],
    link: { view: 'planning', label: 'Open Planning' },
  },
  {
    id: 'work',
    title: 'Work Hours',
    summary: 'Record shifts, holidays and absences; see monthly hours and overtime, and export a work report.',
    steps: [
      'Add a work entry: date, type (shift, holiday, absence), start/end or hours, and a note if needed.',
      'Set your standard hours in Work settings so overtime is calculated correctly.',
      'Use the report range to download a formal work-hours report for any period.',
    ],
    rules: [
      'Monthly totals, work days and overtime on Home come from these entries only.',
      'Dates are shown as dd/mmm/yyyy everywhere.',
    ],
    link: { view: 'work', label: 'Open Work Hours' },
  },
  {
    id: 'shopping',
    title: 'Shopping',
    summary: 'Home-grocery lists and checklists with reusable templates — quantity and unit, deliberately no prices.',
    steps: [
      'Create a list, then add items by Type and Category only (for example Fruits, then Apple) with the quantity stepper and unit — there is no free-text item name, and rows are grouped under their Type.',
      'Shopping types & categories at the bottom of Shopping is yours to edit: add, rename, reorder or delete types and the categories inside them — Fruits, Vegetables and Liquids / Drinks are only starting presets.',
      'Use the − and + controls on any list or template row to change how many packs you need; it saves at once. Tick items as you shop; progress shows checked, remaining and percent.',
      'Save a list as a template to reuse it, create a list from a template, or Reset a list to untick everything.',
      'Duplicate a list for the next shop; clear checked items when you are done.',
    ],
    rules: [
      'Shopping lists have no price and no money total anywhere — they are checklists, not expenses. Record the actual spend as a Finance transaction.',
      'Templates are excluded from headline progress, Home and reports.',
      'Lists are private to your account, like everything else.',
    ],
    link: { view: 'shopping', label: 'Open Shopping' },
  },
  {
    id: 'trading',
    title: 'Trading Journal',
    summary: 'A manual Forex journal: trading accounts, every trade with entry/exit/stop/target, screenshots, analytics and tools. It never connects to a broker and never places orders.',
    steps: [
      'Trading → Accounts: add each trading account (broker, currency, leverage, opening balance) and record deposits/withdrawals as movements.',
      'Trading → Journal: log a trade with instrument (from the Settings-editable symbol list), order type (Buy, Sell, Buy Limit, Buy Stop, Sell Limit, Sell Stop), entry, stop loss, take profit, lot size, strategy, session notes and screenshots.',
      'Move a trade through Pending → Open → Closed (or Cancelled). Closing records Win, Loss, Break-even or Manual Close with the exit price and time.',
      'Risk Amount, risk-to-reward and session are calculated for you from the entry, stop loss and entry/exit date-time you record — you never type them twice.',
      'Trading → Analytics: win rate, profit factor, maximum drawdown, average risk-to-reward, expectancy, equity and drawdown curves, and performance by strategy, instrument, session, hour and weekday.',
      'Trading → Tools: position-size and risk calculators for planning a trade before you take it.',
    ],
    rules: [
      'The journal is manual only: no MetaTrader connection, no broker login, no order placement — ever. Your broker password belongs only in your own trading platform.',
      'PnL in a currency without a dated exchange rate is shown in its own currency and excluded from base-currency totals — never converted 1:1.',
      'Home’s Trading analytics is a selection of these same figures; the full detail stays in Trading → Analytics.',
    ],
    link: { view: 'trading', sub: 'journal', label: 'Open Trading → Journal' },
  },
  {
    id: 'market',
    title: 'Market & SMC signals',
    summary: 'Read-only XAUUSD and EURUSD charts with an SMC/ICT analysis robot and strict, tracked M5 signals. Analysis only — it cannot place, change or close a trade.',
    steps: [
      'Choose XAUUSD or EURUSD and a timeframe (M1, M5, M15, H1, H4, D1). Zoom and pan the chart with wheel, pinch, drag, buttons or keyboard; SMC overlays move with the chart.',
      'Read the analysis: market structure (BOS/CHoCH/MSS), liquidity sweeps and pools, displacement, fair value gaps, order/breaker/mitigation blocks, premium/discount and OTE, kill zones and higher-timeframe bias.',
      'Signals are recorded only on M5 and only when every strict rule passes: confidence at least 70, inside a kill zone, higher-timeframe alignment, liquidity sweep, displacement, a fresh FVG/order-block entry zone, and a realistic opposing target at least 1:3 risk-to-reward away. Other timeframes are analysis only and are never recorded or notified.',
      'Each signal shows its exact order type, entry zone, stop loss, take profit, confidence and reasons, and is tracked through received, triggered and TP/SL result times.',
      'Turn on Telegram or browser notifications in the signal panel to be alerted when a strict M5 signal is created, triggered, or hits TP/SL — even with the app closed.',
      'Optionally import MetaTrader-exported history (a file you export yourself): choose the file, check the preview, and confirm. Exactly the latest 300 candles per symbol/timeframe are kept.',
    ],
    rules: [
      'Confidence is a quality score, not a win probability. SMC is a discretionary vocabulary with no proven edge — review signals on demo/paper first and never risk money you cannot afford to lose.',
      'No target is ever projected or fabricated: without a realistic opposing level at least 1:3 away, there is no signal.',
      'One open signal per symbol/direction, with a 2-hour cooldown and dedupe. The background evaluator checks every minute, app open or closed.',
      'Market is read-only. Broker/API credentials live only in server secrets — never type them into the app, chat or GitHub.',
    ],
    link: { view: 'market', label: 'Open Market' },
  },
  {
    id: 'clock',
    title: 'Market Clock',
    summary: 'Sydney, Tokyo, London and New York sessions in your timezone, with the current session highlighted.',
    steps: [
      'Open Market Clock to see which sessions are open now and when each opens and closes in your timezone.',
      'The same session strip appears on Home, so you can see the active session at a glance.',
      'Change your timezone in Settings → Profile if you travel; session times and trade sessions follow it.',
    ],
    rules: [
      'Session times account for daylight-saving changes in each market’s city.',
    ],
    link: { view: 'clock', label: 'Open Market Clock' },
  },
  {
    id: 'ai',
    title: 'AI Assistant',
    summary: 'Ask questions about your own journal. It analyses only your data — never anyone else’s.',
    steps: [
      'Ask in plain language, for example about this month’s spending, your win rate, or where money went.',
      'Answers are built from your own records. Check any figure that matters against Finance or Trading analytics, which are the exact source.',
    ],
    rules: [
      'The assistant cannot move money, place trades, or see other users’ data.',
      'Treat suggestions as information, not financial advice.',
    ],
    link: { view: 'ai', label: 'Open AI Assistant' },
  },
  {
    id: 'reports',
    title: 'Reports',
    summary: 'Formal reports by month, year, custom range or all time — PDF, print, email and CSV.',
    steps: [
      'Choose the scope (Finance, Trading or Combined), then the period: month, year, custom From/To, or All time.',
      'Download the formal PDF, print it, email it to your own address, or export CSV for a spreadsheet.',
      'Optionally include trade-photo thumbnails as an appendix.',
    ],
    rules: [
      'Reports are formal and precise: dd/mmm/yyyy dates, page numbers, and a “FinJournal OS | Confidential Financial Report” footer. A content block is never split across pages.',
      'On iPhone/iPad, Print opens the formal PDF — use Share → Print from there.',
      'Report figures follow the same FX rule: no dated rate means excluded from base totals and flagged, never 1:1.',
    ],
    link: { view: 'reports', label: 'Open Reports' },
  },
  {
    id: 'settings',
    title: 'Settings',
    summary: 'Profile, exchange rates, types, symbols, email, your personal backup, modules and account deletion.',
    steps: [
      'Profile: name, language, base currency and timezone. Base currency drives every converted total.',
      'Exchange rates: add a dated rate whenever you hold another currency. The convention is 1 base = rate × other currency (for example 1 EUR = 1.0867 USD). A rate converts amounts dated on or after its date; the latest eligible rate is used.',
      'Types: the same Type/Subtype/Category manager as Finance. Symbols: edit the trading symbol dropdown.',
      'Email: check how recovery codes, notices and reports reach your registered address.',
      'My backup: download a personal backup of only your data, and restore it later with preview and confirmation. Keep a copy outside the app.',
      'Modules: see which sections are enabled for your account. Danger: delete your account (guarded, permanent).',
    ],
    rules: [
      'Without a dated rate, that currency is excluded from base totals with a warning — add the rate dated on or before the transactions it should convert.',
      'Restore is self-healing for archive shapes, but always back up first and check the preview counts before confirming.',
      'Your backup contains only your data; restoring it never touches other users.',
    ],
    link: { view: 'settings', sub: 'exchange-rates', label: 'Open Settings → Exchange rates' },
  },
  {
    id: 'language',
    title: 'Language — English, Deutsch, فارسی',
    summary: 'The whole app in English, German or Persian (right-to-left), remembered on this device and on your account.',
    steps: [
      'Choose the language on the sign-in screen, or in Settings → Profile → Language. It applies immediately; Save settings stores it on your account so your other devices follow.',
      'English is the default. Persian mirrors the layout right-to-left; German labels wrap instead of overflowing.',
      'Dates and numbers follow the language: German uses 1.234,56 and 02.01.2026, Persian uses Persian digits and month names with the same Gregorian dates. Date entry fields always stay dd/mmm/yyyy.',
    ],
    rules: [
      'Only the interface language changes: your records, names, notes, amounts, currencies and calculations are never translated or altered.',
      'Confirmation words you must type stay DELETE and RESTORE in every language.',
      'The printed report and CSV follow your language. The generated PDF is German or English, because its built-in font cannot draw Persian script; account emails and Telegram alerts follow the saved account language.',
    ],
    link: { view: 'settings', sub: 'profile', label: 'Open Settings → Profile' },
  },
  {
    id: 'admin',
    title: 'Admin & roles',
    summary: 'For staff only: approve users, assign roles and modules, check system status and the audit log.',
    steps: [
      'Admin → Users: approve or reject registrations, block/activate regular users, and assign roles and modules within your own role’s limits.',
      'Admin → Overview, Email, Backups and Audit: system status, email configuration, backup tools and the audit log.',
    ],
    rules: [
      'Roles: Owner (exactly one; cannot be demoted, blocked, deleted or role-changed by anyone else; ownership moves only via Transfer ownership with the owner’s password), Admin (manages users/modules/email/backups/system; cannot touch the Owner or other Admins), Manager (approve/reject/block/activate regular users; no role/module/email/backup changes), Support (read-only users and system status), User (own data only).',
      'Staff roles require an approved, email-verified account, and nobody can change their own role or status.',
      'Admins are blind to financial tables: strict per-user isolation means staff cannot read another user’s money or trades.',
    ],
    link: { view: 'admin', label: 'Open Admin' },
  },
  {
    id: 'money-rules',
    title: 'Money & currency rules',
    summary: 'The exact rules behind every total, so the numbers always mean the same thing.',
    steps: [
      'Each account keeps its own currency (EUR, USD, AFN, BTC, ETH, SOL, XRP). Totals convert into your base currency with dated rates from Settings → Exchange rates.',
      'Income, Expenses, Saving, Debt and Transfer are separate kinds of movement. A transfer between your own accounts is never income or an expense.',
      'Debt I Owe and Debt Owed To Me track who owes whom; “Add more” increases an existing debt (for example 100 + 200 = 300) while paid/received history is preserved, and same-person debts can be merged only when you choose it.',
    ],
    rules: [
      'No dated exchange rate = excluded from base totals and flagged. Never converted 1:1, never guessed.',
      'Debt is a positive movement in every chart and total; received, paid and net are always labelled as themselves.',
      'Bank statement import is deterministic: preview and totals checked, nothing recorded without your confirmation.',
    ],
    link: { view: 'finance', sub: 'debts', label: 'Open Finance → Debts' },
  },
  {
    id: 'backup-privacy',
    title: 'Backup, privacy & safety',
    summary: 'Keep your own backup, know what is private, and protect your account.',
    steps: [
      'Settings → My backup: download a personal backup regularly and keep it outside the app (for example in your files or cloud drive).',
      'Before any big change — delete-all, restore, import — take a fresh backup first.',
      'Use a unique password for FinJournal OS. Never send your password, a verification code, an API key or a bot token in chat or a screenshot.',
    ],
    rules: [
      'Strict per-user isolation: your records are readable only by your account. Recovery codes, notifications and reports go to your own email.',
      'The app caches page data only in memory for the signed-in user, to make navigation instant. Signing out clears it; nothing financial is stored in the browser cache. The service worker caches only the app’s own code files, never your data.',
      'Market and Telegram credentials live only in server secrets — never in the app, GitHub or chat. If a secret is ever exposed, rotate/revoke it immediately.',
    ],
    link: { view: 'settings', sub: 'my-backup', label: 'Open Settings → My backup' },
  },
  {
    id: 'updates',
    title: 'Updates, speed & troubleshooting',
    summary: 'The app updates itself safely and recovers from a stale cached build without a manual refresh.',
    steps: [
      'Every fresh launch, reopen or refresh opens Home first — whatever page the browser restored, and even from a link straight to another section (for example Reports). After that, navigation and browser Back/Forward work normally for the rest of the session. Other pages and their data load quietly in the background after sign-in, so switching pages is instant and skeletons appear only on a genuine first load.',
      'When a new version is deployed, the app notices, updates its cached code safely and reloads itself once and lands on Home, like every fresh launch. It never reloads while you are typing in a form or a dialog is open; it waits until you navigate.',
      'If a page ever shows “hit a problem”, the app first retries by itself. Your data is safe and the rest of the app keeps working; use Try again only if it stays.',
      'If figures look old after using another device, reopen the page — data refreshes in the background and after every change you make.',
      'Check the version at the bottom of the sidebar (or in More on the phone) to confirm you are on the latest release.',
    ],
    rules: [
      'A stale cached page chunk after an update is recovered automatically; you should never need a hard-refresh.',
      'Signing out clears the in-memory page cache, so the next person on this device never sees your figures.',
    ],
    link: { view: 'guide', label: 'You are in the Guide' },
  },
];

/** Case-insensitive search across title, summary, steps and rules. */
export function searchGuide(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return GUIDE_SECTIONS;
  return GUIDE_SECTIONS.filter((s) => [
    s.title, s.summary, ...s.steps, ...s.rules,
  ].join(' ').toLowerCase().includes(q));
}
