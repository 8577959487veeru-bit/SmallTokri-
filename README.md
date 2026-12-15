# SmallTokri

Fresh Indian vegetables and fruits delivered within 5 km of Nooruddinpur.

## Run locally

Requirements: Node.js 22.18 or newer.

```bash
npm install
npm run dev
```

For a production build and local production server:

```bash
npm run build
npm start
```

## Deploy on Render

This repository includes `render.yaml`. Connect the repository to Render and create the web service from the Blueprint.

Required configuration:
- `OWNER_SESSION_SECRET`: keep the generated secret; do not share it.
- `OWNER_SMTP_PASS`: optional, required for email OTP delivery if Gmail SMTP is used.

## Important data-storage warning

The server currently stores orders, customer records and related server state in `data/store.json`. Render's free web service filesystem is ephemeral, so this data can be lost on restart or redeploy. The existing Firestore synchronization covers catalog, store settings, daily rates and offers; it does **not** currently provide a complete durable backup for server-created orders, customers and coin balances.

Before taking real customer orders in production, configure a persistent Render disk (paid plan) and set `STORE_DATA_DIR` to its mount path, or implement and test complete Firestore persistence using server credentials and appropriate security rules. Do not put a service-account private key in frontend code or commit it to this repository.

## Domain

After deployment, add the custom domain in Render and copy the DNS records Render provides into GoDaddy. DNS records must come from the actual Render service; do not guess them.
