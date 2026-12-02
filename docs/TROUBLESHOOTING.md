# Troubleshooting

- **Scheduler returns `503 CRON_SECRET is not configured`**: Set `CRON_SECRET` in `.env` and pass `Authorization: Bearer <CRON_SECRET>` from `cronjob.org`.
- **OAuth popup reports `Configuration Required`**: Populate `GOOGLE_CLIENT_ID`/`SECRET`, `MICROSOFT_CLIENT_ID`/`SECRET`, or `SLACK_CLIENT_ID`/`SECRET` and whitelist `${APP_URL}/api/oauth/callback`.
- **HTTP Request fails with SSRF blocked**: Outbound calls to `localhost`, `127.0.0.1`, RFC1918 subnets, or metadata IPs (`169.254.169.254`) are intentionally rejected.
- **Razorpay upgrade disabled**: Configure `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_STARTER_PLAN_ID`, and `RAZORPAY_PRO_PLAN_ID` in server environment variables.
