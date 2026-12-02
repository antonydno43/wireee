export interface PlanDefinition {
  id: 'free' | 'starter' | 'pro';
  name: string;
  tagline: string;
  monthlyPriceInr: number;
  monthlyPriceUsd: number;
  limits: {
    maxWorkflows: number;
    maxMonthlyExecutions: number;
    maxConcurrentRuns: number;
    retentionDays: number;
    minScheduleMinutes: number;
    allowedIntegrations: 'basic' | 'standard' | 'all';
  };
  features: string[];
}

export const BRAND_CONFIG = {
  name: 'Flow Studio',
  shortName: 'Flow Studio',
  tagline: 'Visual Workflow Automation Platform',
  supportEmail: 'support@flowstudio.app',
  docsVersion: '1.0',
} as const;

export const PLAN_CATALOG: Record<'free' | 'starter' | 'pro', PlanDefinition> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'For personal prototyping and evaluating automations',
    monthlyPriceInr: 0,
    monthlyPriceUsd: 0,
    limits: {
      maxWorkflows: 5,
      maxMonthlyExecutions: 250,
      maxConcurrentRuns: 2,
      retentionDays: 7,
      minScheduleMinutes: 15,
      allowedIntegrations: 'basic',
    },
    features: [
      'Up to 5 active or draft workflows',
      '250 workflow executions / month',
      '2 concurrent execution runs',
      '15-minute minimum schedule interval',
      '7-day execution history retention',
      'HTTP Request, Webhook & Core Transforms',
    ],
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    tagline: 'For solo operators automating daily business workflows',
    monthlyPriceInr: 999,
    monthlyPriceUsd: 12,
    limits: {
      maxWorkflows: 25,
      maxMonthlyExecutions: 5000,
      maxConcurrentRuns: 5,
      retentionDays: 30,
      minScheduleMinutes: 5,
      allowedIntegrations: 'standard',
    },
    features: [
      'Up to 25 workflows',
      '5,000 workflow executions / month',
      '5 concurrent execution runs',
      '5-minute minimum schedule interval',
      '30-day execution history retention',
      'Resend, Slack, Discord & Supabase connectors',
    ],
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    tagline: 'For power builders running mission-critical pipelines',
    monthlyPriceInr: 2999,
    monthlyPriceUsd: 36,
    limits: {
      maxWorkflows: 250,
      maxMonthlyExecutions: 50000,
      maxConcurrentRuns: 20,
      retentionDays: 90,
      minScheduleMinutes: 1,
      allowedIntegrations: 'all',
    },
    features: [
      'Up to 250 workflows',
      '50,000 workflow executions / month',
      '20 concurrent execution runs',
      '1-minute schedule dispatch via cronjob.org',
      '90-day execution history retention',
      'All integrations incl. Google & Microsoft 365',
    ],
  },
};
