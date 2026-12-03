/**
 * NovaPay demonstration workspace (synthetic startup). 12 documents.
 *
 * The knowledge graph for these documents is a hand-written FIXTURE (origin = "fixture"), so the
 * demo works offline and is reproducible. It is labelled as fixture data everywhere in the UI and
 * is never presented as Gemini output. "Re-index with Gemini" replaces it with live extraction.
 */
import type { Expr, ValueRole } from "../graph/types";

export interface FixtureFact {
  id: string; // fixture key, unique within the workspace
  label: string;
  quote: string; // exact substring of the document
  type?: "value" | "fact" | "decision" | "requirement" | "entity";
  amount?: number;
  kind?: "currency" | "percent" | "number";
  unit?: string;
  role?: ValueRole;
  key?: string; // canonical concept key
  source?: string; // mention/semantic → prerequisite fixture id
  formula?: Expr; // derived → refs are fixture ids
  candidateOf?: string; // weak/uncertain link (RELATES_TO candidate)
}

export interface FixtureDoc {
  slug: string;
  title: string;
  docType: string;
  authoritative?: boolean;
  content: string;
  facts: FixtureFact[];
}

const ref = (id: string): Expr => ({ ref: id });
const c = (n: number): Expr => ({ const: n });
const mul = (...args: Expr[]): Expr => ({ op: "mul", args });

export const NOVAPAY_DOCS: FixtureDoc[] = [
  {
    slug: "pricing-policy",
    title: "Pricing Policy",
    docType: "policy",
    authoritative: true,
    content: `# NovaPay Pricing Policy

Owner: Revenue Operations · Status: Approved · This document is the source of truth for all NovaPay pricing.

## Subscription Pricing

NovaPay Pro is billed at ₹499/month per business account.
Annual billing is available at ₹4,990/year, equivalent to ten months of the monthly price.

## Discounts

Registered non-profits receive a 20% discount on any plan. Discounts cannot be combined.

## Taxes

All prices exclude 18% GST, which is added at checkout.

## Changes to Pricing

Pricing changes apply to new subscriptions immediately and to existing subscribers at their next renewal, with 30 days' notice.
`,
    facts: [
      { id: "price_monthly", key: "pricing.pro.monthly_price", label: "Pro monthly price", quote: "NovaPay Pro is billed at ₹499/month per business account.", amount: 499, kind: "currency", unit: "INR/month", role: "source" },
      { id: "price_annual", key: "pricing.pro.annual_price", label: "Pro annual price", quote: "Annual billing is available at ₹4,990/year, equivalent to ten months of the monthly price.", amount: 4990, kind: "currency", unit: "INR/year", role: "derived", formula: mul(ref("price_monthly"), c(10)) },
      { id: "nonprofit_discount", key: "pricing.discount.nonprofit", label: "Non-profit discount", quote: "Registered non-profits receive a 20% discount on any plan.", amount: 20, kind: "percent", role: "source" },
      { id: "gst", key: "tax.gst_rate", label: "GST rate", quote: "All prices exclude 18% GST, which is added at checkout.", amount: 18, kind: "percent", role: "source" },
      { id: "notice", type: "decision", key: "pricing.change_notice", label: "Price-change notice period", quote: "with 30 days' notice" },
    ],
  },
  {
    slug: "product-spec",
    title: "Product Master Specification",
    docType: "specification",
    content: `# NovaPay Product Master Specification

## Overview

NovaPay is a unified payments and invoicing platform for Indian small businesses. It collects payments, issues GST-compliant invoices and reconciles bank statements automatically.

## Plans

NovaPay Pro costs ₹499 per month (see Pricing Policy) and includes unlimited invoices, UPI collections and automated reconciliation.

## Core Features

- UPI, card and net-banking collection
- GST-compliant invoicing with e-invoice support
- Automated bank reconciliation
- Role-based access for up to 10 team members

## Non-functional Requirements

- 99.9% monthly uptime
- API p99 latency under 499 ms
`,
    facts: [
      { id: "spec_price", key: "pricing.pro.monthly_price", label: "Plan price (spec)", quote: "NovaPay Pro costs ₹499 per month (see Pricing Policy)", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "spec_team", key: "product.team_members_max", label: "Max team members", quote: "Role-based access for up to 10 team members", amount: 10, kind: "number", role: "source" },
      { id: "spec_uptime", type: "requirement", key: "nfr.uptime", label: "Uptime requirement", quote: "99.9% monthly uptime", amount: 99.9, kind: "percent", role: "source" },
      { id: "spec_latency", type: "requirement", key: "nfr.api_p99_latency_ms", label: "API p99 latency requirement", quote: "API p99 latency under 499 ms", amount: 499, kind: "number", unit: "ms", role: "source" },
    ],
  },
  {
    slug: "landing-page",
    title: "Website Landing Page",
    docType: "website",
    content: `# NovaPay — Website Landing Page

## Hero

Get paid faster. NovaPay Pro starts at just ₹499/month.

## Value Proposition

Professional payments for under ₹500 a month — less than the cost of a single late invoice.

## Pricing Teaser

Save more with annual billing: ₹4,990/year.

## Call to Action

Start your 14-day free trial — no credit card required.
`,
    facts: [
      { id: "landing_price", key: "pricing.pro.monthly_price", label: "Hero price", quote: "NovaPay Pro starts at just ₹499/month.", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "landing_under500", key: "marketing.price_claim", label: "\"Under ₹500\" claim", quote: "Professional payments for under ₹500 a month", amount: 500, kind: "currency", role: "semantic", source: "price_monthly" },
      { id: "landing_annual", key: "pricing.pro.annual_price", label: "Annual price teaser", quote: "Save more with annual billing: ₹4,990/year.", amount: 4990, kind: "currency", role: "mention", source: "price_annual" },
      { id: "landing_trial", key: "product.trial_days", label: "Free trial length", quote: "Start your 14-day free trial", amount: 14, kind: "number", role: "source" },
    ],
  },
  {
    slug: "product-faq",
    title: "Product FAQ",
    docType: "faq",
    content: `# NovaPay Product FAQ

## How much does NovaPay cost?

NovaPay Pro is ₹499 per month, billed monthly. GST is added at checkout.

## Is there an annual plan?

Yes. The annual plan costs ₹4,990 per year.

## Do you offer a free trial?

Yes, every account starts with a 14-day free trial.

## Is my data secure?

All data is encrypted at rest with AES-256 and in transit with TLS 1.3.
`,
    facts: [
      { id: "faq_price", key: "pricing.pro.monthly_price", label: "FAQ monthly price", quote: "NovaPay Pro is ₹499 per month, billed monthly.", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "faq_annual", key: "pricing.pro.annual_price", label: "FAQ annual price", quote: "The annual plan costs ₹4,990 per year.", amount: 4990, kind: "currency", role: "mention", source: "price_annual" },
      { id: "faq_trial", key: "product.trial_days", label: "FAQ trial length", quote: "every account starts with a 14-day free trial", amount: 14, kind: "number", role: "mention", source: "landing_trial" },
      { id: "faq_encryption", type: "fact", key: "security.encryption", label: "Encryption standard", quote: "All data is encrypted at rest with AES-256 and in transit with TLS 1.3." },
    ],
  },
  {
    slug: "sales-proposal",
    title: "Sales Proposal — Sharma Retail",
    docType: "proposal",
    content: `# Sales Proposal — Sharma Retail Pvt. Ltd.

## Summary

NovaPay will replace Sharma Retail's manual invoicing across its 25 store locations.

## Commercials

- Seats: 25 business accounts
- Unit price: ₹499/month per account
- Monthly total: ₹12,475
- Annual contract value: ₹1,49,700

## Implementation Timeline

Onboarding completes within 3 weeks of contract signature.
`,
    facts: [
      { id: "sales_seats", key: "sales.sharma.seats", label: "Sharma Retail seats", quote: "Seats: 25 business accounts", amount: 25, kind: "number", role: "source" },
      { id: "sales_unit", key: "pricing.pro.monthly_price", label: "Proposal unit price", quote: "Unit price: ₹499/month per account", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "sales_monthly", key: "sales.sharma.monthly_total", label: "Proposal monthly total", quote: "Monthly total: ₹12,475", amount: 12475, kind: "currency", role: "derived", formula: mul(ref("sales_unit"), ref("sales_seats")) },
      { id: "sales_acv", key: "sales.sharma.acv", label: "Annual contract value", quote: "Annual contract value: ₹1,49,700", amount: 149700, kind: "currency", role: "derived", formula: mul(ref("sales_monthly"), c(12)) },
    ],
  },
  {
    slug: "marketing-campaign",
    title: "Marketing Campaign — Pro for Every Shop",
    docType: "campaign",
    content: `# Q3 Marketing Campaign — "Pro for Every Shop"

## Campaign Message

Headline: Run your shop's payments for ₹499 a month.

## Positioning

The campaign positions NovaPay as the affordable choice, priced under ₹500 so it fits any small shop's budget.

## Channels

Instagram, YouTube pre-roll and WhatsApp Business broadcasts across 12 cities.

## Budget

Total campaign budget: ₹18,00,000 over 8 weeks.
`,
    facts: [
      { id: "mkt_headline", key: "pricing.pro.monthly_price", label: "Campaign headline price", quote: "Headline: Run your shop's payments for ₹499 a month.", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "mkt_positioning", key: "marketing.price_claim", label: "\"Under ₹500\" positioning", quote: "priced under ₹500 so it fits any small shop's budget", amount: 500, kind: "currency", role: "semantic", source: "price_monthly" },
      { id: "mkt_cities", key: "marketing.cities", label: "Campaign cities", quote: "across 12 cities", amount: 12, kind: "number", role: "source" },
      { id: "mkt_budget", key: "marketing.q3_budget", label: "Campaign budget", quote: "Total campaign budget: ₹18,00,000 over 8 weeks.", amount: 1800000, kind: "currency", role: "source" },
    ],
  },
  {
    slug: "financial-projections",
    title: "Financial Projections FY2027",
    docType: "financials",
    content: `# NovaPay Financial Projections FY2027

## Assumptions

- Paying subscribers (end of year 1): 1,000
- Monthly subscription price: ₹499 (per Pricing Policy)
- Gross margin target: 82%

## Revenue

Monthly recurring revenue (MRR): ₹4,99,000
Annual subscription revenue: ₹5,988,000

## Costs

Infrastructure and payment-gateway costs are estimated at ₹12,00,000 per year.
`,
    facts: [
      { id: "fin_subs", key: "finance.paying_subscribers", label: "Paying subscribers (Y1)", quote: "Paying subscribers (end of year 1): 1,000", amount: 1000, kind: "number", role: "source" },
      { id: "fin_price", key: "pricing.pro.monthly_price", label: "Projection price assumption", quote: "Monthly subscription price: ₹499 (per Pricing Policy)", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "fin_margin", key: "finance.gross_margin", label: "Gross margin target", quote: "Gross margin target: 82%", amount: 82, kind: "percent", role: "source" },
      { id: "fin_mrr", key: "finance.mrr", label: "Monthly recurring revenue", quote: "Monthly recurring revenue (MRR): ₹4,99,000", amount: 499000, kind: "currency", role: "derived", formula: mul(ref("fin_price"), ref("fin_subs")) },
      { id: "fin_annual", key: "finance.annual_revenue", label: "Annual subscription revenue", quote: "Annual subscription revenue: ₹5,988,000", amount: 5988000, kind: "currency", role: "derived", formula: mul(ref("fin_mrr"), c(12)) },
      { id: "fin_costs", key: "finance.infra_costs", label: "Infrastructure costs", quote: "estimated at ₹12,00,000 per year", amount: 1200000, kind: "currency", role: "source" },
    ],
  },
  {
    slug: "investor-pitch",
    title: "Investor Pitch — Seed Round",
    docType: "pitch",
    content: `# NovaPay Investor Pitch — Seed Round

## Problem

Small businesses in India lose days every month chasing payments and reconciling invoices by hand.

## Business Model

Simple SaaS pricing: ₹499 per month per business, deliberately priced below ₹500 to remove purchase friction.

## Traction & Targets

Year-1 target: 1,000 paying subscribers, generating ₹59.88 lakh in annual subscription revenue.

## The Ask

We are raising ₹4 crore to expand sales across 20 cities.
`,
    facts: [
      { id: "pitch_price", key: "pricing.pro.monthly_price", label: "Pitch price", quote: "Simple SaaS pricing: ₹499 per month per business", amount: 499, kind: "currency", role: "mention", source: "price_monthly" },
      { id: "pitch_below500", key: "marketing.price_claim", label: "\"Below ₹500\" pricing rationale", quote: "deliberately priced below ₹500 to remove purchase friction", amount: 500, kind: "currency", role: "semantic", source: "price_monthly" },
      { id: "pitch_subs", key: "finance.paying_subscribers", label: "Pitch subscriber target", quote: "Year-1 target: 1,000 paying subscribers", amount: 1000, kind: "number", role: "mention", source: "fin_subs" },
      { id: "pitch_arr", key: "finance.annual_revenue", label: "Pitch annual revenue", quote: "generating ₹59.88 lakh in annual subscription revenue", amount: 5988000, kind: "currency", role: "mention", source: "fin_annual" },
      { id: "pitch_raise", key: "funding.seed_raise", label: "Seed raise", quote: "We are raising ₹4 crore", amount: 40000000, kind: "currency", role: "source" },
    ],
  },
  {
    slug: "onboarding-guide",
    title: "Customer Onboarding Guide",
    docType: "guide",
    content: `# Customer Onboarding Guide

## Step 1 — Create your account

Sign up with your business PAN and GST number. Verification usually takes under 10 minutes.

## Step 2 — Connect your bank

Link your current account to enable automated reconciliation.

## Step 3 — Start your trial

Your free trial starts immediately. When the trial ends, billing begins automatically on the plan you selected.

## Step 4 — Invite your team

Add colleagues and assign role-based permissions from Settings → Team.
`,
    facts: [
      { id: "onb_verify", key: "onboarding.verification_minutes", label: "Verification time", quote: "Verification usually takes under 10 minutes.", amount: 10, kind: "number", role: "source" },
      { id: "onb_billing", type: "fact", key: "onboarding.billing_start", label: "Billing starts after trial", quote: "When the trial ends, billing begins automatically on the plan you selected.", candidateOf: "price_monthly" },
    ],
  },
  {
    slug: "privacy-policy",
    title: "Privacy Policy",
    docType: "policy",
    content: `# NovaPay Privacy Policy

## Data We Collect

We collect business identity details, bank account metadata and transaction records needed to provide the service.

## How We Use Data

Data is used only to process payments, generate invoices and meet regulatory obligations. We never sell customer data.

## Retention

Transaction records are retained for 8 years to meet statutory requirements.

## Your Rights

You can request export or deletion of personal data by writing to the privacy team.
`,
    facts: [
      { id: "priv_retention", type: "requirement", key: "privacy.retention_years", label: "Record retention period", quote: "Transaction records are retained for 8 years", amount: 8, kind: "number", role: "source" },
      { id: "priv_nosell", type: "decision", key: "privacy.no_data_sale", label: "No sale of customer data", quote: "We never sell customer data." },
    ],
  },
  {
    slug: "engineering-architecture",
    title: "Engineering Architecture",
    docType: "architecture",
    content: `# Engineering Architecture

## Services

The platform runs as stateless API services behind a load balancer, with PostgreSQL as the system of record and Redis for idempotency keys.

## Payments Pipeline

Collections arrive via the payment gateway, are written to an append-only ledger and are reconciled nightly against bank statements.

## Performance Budget

The p99 latency budget for public APIs is 499 ms. Webhooks are retried up to 5 times with exponential backoff.

## Rate Limits

Each API key is limited to 600 requests per minute.
`,
    facts: [
      { id: "eng_latency", type: "requirement", key: "nfr.api_p99_latency_ms", label: "Public API p99 budget", quote: "The p99 latency budget for public APIs is 499 ms.", amount: 499, kind: "number", unit: "ms", role: "mention", source: "spec_latency" },
      { id: "eng_retries", key: "eng.webhook_retries", label: "Webhook retries", quote: "Webhooks are retried up to 5 times", amount: 5, kind: "number", role: "source" },
      { id: "eng_ratelimit", key: "eng.rate_limit_rpm", label: "API rate limit", quote: "Each API key is limited to 600 requests per minute.", amount: 600, kind: "number", role: "source" },
    ],
  },
  {
    slug: "hiring-policy",
    title: "Hiring Policy",
    docType: "policy",
    content: `# Hiring Policy

## Principles

We hire for ownership and clear communication. Every role has a written scorecard before sourcing begins.

## Process

Candidates complete a screening call, a practical exercise and a panel interview. Decisions are made within 5 working days.

## Benefits

All employees receive a monthly wellness stipend of ₹499 and 24 days of paid leave.
`,
    facts: [
      { id: "hr_decision_days", key: "hr.decision_days", label: "Hiring decision SLA", quote: "Decisions are made within 5 working days.", amount: 5, kind: "number", role: "source" },
      { id: "hr_stipend", key: "hr.wellness_stipend", label: "Wellness stipend", quote: "monthly wellness stipend of ₹499", amount: 499, kind: "currency", role: "source" },
      { id: "hr_leave", key: "hr.paid_leave_days", label: "Paid leave", quote: "24 days of paid leave", amount: 24, kind: "number", role: "source" },
    ],
  },
];

/** The live-demo edit applied to the Pricing Policy. */
export const DEMO_EDIT = {
  slug: "pricing-policy",
  find: "NovaPay Pro is billed at ₹499/month per business account.",
  replace: "NovaPay Pro is billed at ₹699/month per business account.",
};

/**
 * Ground truth used by tests and the benchmark: what every document must (not) contain after the
 * ₹499 → ₹699 change has been propagated, and which documents must stay byte-identical.
 */
export const GROUND_TRUTH: Record<string, { affected: boolean; mustContain?: string[]; mustNotContain?: string[] }> = {
  "pricing-policy": { affected: true, mustContain: ["₹699/month", "₹6,990/year"], mustNotContain: ["₹4,990"] },
  "product-spec": { affected: true, mustContain: ["₹699 per month", "499 ms"], mustNotContain: ["₹499"] },
  "landing-page": { affected: true, mustContain: ["₹699/month", "₹6,990/year"], mustNotContain: ["₹499", "under ₹500", "₹4,990"] },
  "product-faq": { affected: true, mustContain: ["₹699 per month", "₹6,990 per year"], mustNotContain: ["₹499", "₹4,990"] },
  "sales-proposal": { affected: true, mustContain: ["₹699/month", "₹17,475", "₹2,09,700"], mustNotContain: ["₹499", "₹12,475", "₹1,49,700"] },
  "marketing-campaign": { affected: true, mustContain: ["₹699 a month"], mustNotContain: ["₹499", "under ₹500"] },
  "financial-projections": { affected: true, mustContain: ["₹699", "₹6,99,000", "₹8,388,000"], mustNotContain: ["₹499", "₹4,99,000", "₹5,988,000"] },
  "investor-pitch": { affected: true, mustContain: ["₹699 per month", "₹83.88 lakh"], mustNotContain: ["₹499", "below ₹500", "₹59.88 lakh"] },
  "onboarding-guide": { affected: false },
  "privacy-policy": { affected: false },
  "engineering-architecture": { affected: false, mustContain: ["499 ms"] },
  "hiring-policy": { affected: false, mustContain: ["₹499"] },
};
