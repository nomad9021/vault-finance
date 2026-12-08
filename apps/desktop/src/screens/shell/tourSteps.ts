import type { PageId } from "./nav.js";

export interface TourStep {
  id: string;
  /** `data-tour` value of the control to spotlight; none = centred card. */
  target?: string;
  /** Page to show while this step is on screen. */
  page?: PageId;
  title: string;
  body: string[];
  /** Offer to set this up now: opens the page and parks the tour. */
  setup?: { label: string; page: PageId };
}

/**
 * The guided tour, in the order a new household sets things up: accounts and
 * money in first, then plans, then savings, then the helpers and settings.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    page: "dashboard",
    title: "Welcome to Vault Finance",
    body: [
      "This tour walks through every part of the app, one at a time, and what to set up first.",
      "On each step you can set that part up right away (the tour waits for you) or move on. Skip the tour whenever you like; it's in Settings if you want it again.",
    ],
  },
  {
    id: "dashboard",
    target: "nav-dashboard",
    page: "dashboard",
    title: "Dashboard: how you're doing",
    body: [
      "Net worth, this month's income and spending, your savings rate, and a cash-flow diagram showing where every dollar went.",
      "Use Customize on the dashboard to choose and arrange the cards. It fills in as you add accounts and transactions.",
    ],
  },
  {
    id: "accounts",
    target: "nav-accounts",
    page: "accounts",
    title: "Accounts: start here",
    body: [
      "Add every checking, savings and credit card account, plus loans and investments, so totals and net worth are right.",
      "Link a bank to pull in transactions automatically, or add an account by hand and import a statement.",
    ],
    setup: { label: "Add accounts now", page: "accounts" },
  },
  {
    id: "transactions",
    target: "nav-transactions",
    page: "transactions",
    title: "Transactions",
    body: [
      "Everything that came in or went out. Import a CSV or Excel file from your bank, or add entries yourself.",
      "Auto-categorize sorts them into categories for you; fix any it gets wrong and it learns your rules.",
    ],
    setup: { label: "Import transactions", page: "transactions" },
  },
  {
    id: "income",
    target: "nav-income",
    page: "income",
    title: "Income",
    body: [
      "Your paychecks and other income. Add what you're paid and how often, so plans and the cash-flow diagram start from real numbers.",
    ],
    setup: { label: "Add income", page: "income" },
  },
  {
    id: "budgets",
    target: "nav-budgets",
    page: "budgets",
    title: "Budgets",
    body: [
      "Set how much to spend per category each month (or week) and watch what's left as you go.",
      "The Planner tab helps split your income across needs, wants and savings; Budget vs actual shows how close you came.",
    ],
    setup: { label: "Set up budgets", page: "budgets" },
  },
  {
    id: "bills",
    target: "nav-bills",
    page: "bills",
    title: "Bills",
    body: ["Rent, utilities, insurance and loan payments with their due dates, so nothing sneaks up on you."],
    setup: { label: "Add bills", page: "bills" },
  },
  {
    id: "subscriptions",
    target: "nav-subscriptions",
    page: "subscriptions",
    title: "Subscriptions",
    body: [
      "Recurring charges found in your transactions, with what they cost per month and per year. Dismiss the ones that aren't subscriptions.",
    ],
  },
  {
    id: "cashflow",
    target: "nav-cashflow",
    page: "cashflow",
    title: "Cash flow",
    body: [
      "A diagram of money moving from income into spending, saving and investing, weekly, monthly or yearly. Click any part to drill in, or drag bars to reorder them.",
    ],
  },
  {
    id: "taxes",
    target: "nav-taxes",
    page: "taxes",
    title: "Taxes",
    body: ["Your tax profile, so take-home pay and plans account for what's withheld."],
    setup: { label: "Set up taxes", page: "taxes" },
  },
  {
    id: "goals",
    target: "nav-goals",
    page: "goals",
    title: "Savings goals",
    body: [
      "Save toward things like an emergency fund, a house or a trip. Set a target and date and see how much to put aside each month.",
    ],
    setup: { label: "Create a goal", page: "goals" },
  },
  {
    id: "investments",
    target: "nav-investments",
    page: "investments",
    title: "Investments",
    body: ["Retirement and brokerage accounts and what you contribute to them, with growth over time."],
  },
  {
    id: "networth",
    target: "nav-networth",
    page: "networth",
    title: "Net worth",
    body: ["Everything you own minus everything you owe, tracked month by month."],
  },
  {
    id: "giving",
    target: "nav-giving",
    page: "giving",
    title: "Giving",
    body: ["Set aside money for donations and gifts and track what you've given."],
  },
  {
    id: "search",
    target: "search",
    title: "Search anything",
    body: ["Press Ctrl+K (⌘K on a Mac) to jump to any page, setting or transaction by typing."],
  },
  {
    id: "assistant",
    target: "ask-ai",
    title: "Ask AI",
    body: [
      "A private assistant that runs on your own server. Ask questions about your money or have it set things up for you, like budgets, goals or categories. Nothing leaves your hardware.",
      "If the button isn't there yet, the owner can turn AI on in Settings.",
    ],
  },
  {
    id: "settings",
    target: "nav-settings",
    page: "settings",
    title: "Settings",
    body: [
      "Invite household members, connect your email so invites go out, choose how this device reaches the server away from home (NetBird or Tailscale), and turn on Face ID / fingerprint sign-in and auto-lock.",
    ],
    setup: { label: "Open Settings", page: "settings" },
  },
  {
    id: "done",
    page: "dashboard",
    title: "You're all set",
    body: [
      "Start with Accounts and Transactions; everything else builds on them.",
      "Take this tour again any time from Settings.",
    ],
  },
];
