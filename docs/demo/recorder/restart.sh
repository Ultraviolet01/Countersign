#!/bin/sh
pkill -f "src/main.ts" 2>/dev/null; sleep 1
cd /home/user/countersign/server && (ALLOW_DEV_AUTH=1 PORT=8791 PAYOUT_PROVIDER=demo DEMO_SETTLE_MS=6000 AGENT_INTERVAL_MINUTES=0.12 AGENT_REVIEW=off WEB_ORIGIN=http://localhost:5191 npx tsx src/main.ts >/tmp/api.log 2>&1 &)
for i in 1 2 3 4 5 6 7 8 9 10; do sleep 1; curl -s localhost:8791/health >/dev/null && break; done
