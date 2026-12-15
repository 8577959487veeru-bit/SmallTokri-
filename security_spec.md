# Security Specification (Firestore Rules)

## 1. Data Invariants
- **Owner Identity Lock**: Only a verified Firebase user with `request.auth.token.email == '8577959487veeru@gmail.com'` AND `request.auth.token.email_verified == true` may create, update, or delete `/products/{productId}`, `/store/settings`, `/dailyRates/{dateKey}`, `/offers/active`, or read/write `/ownerOrders/{orderId}`.
- **Public Catalog, Daily Bhav & Offer Read Integrity**: Customers may read `/products/{productId}`, `/store/settings`, `/dailyRates/{dateKey}`, and `/offers/active` so every mobile receives identical owner-approved daily prices, active festival discounts, calendar history, Coins, and store rules, with zero PII or credentials stored in those documents.
- **PII Isolation**: `/ownerOrders/{orderId}` contains customer names, phone numbers, and addresses and is strictly forbidden (`PERMISSION_DENIED`) to unauthenticated users and any email other than `8577959487veeru@gmail.com`.
- **Temporal & Schema Integrity**: `updatedAt` on `/products/{productId}`, `/store/settings`, `/dailyRates/{dateKey}`, `/offers/active`, and `/ownerOrders/{orderId}` must equal `request.time`; ghost/shadow fields and oversized strings are rejected. `customOptions` is capped at 4 items, each strictly `{ label: string(1..40), price: number(1..1000000) }`, `/dailyRates/{dateKey}` enforces `date == dateKey` (`YYYY-MM-DD`), and `/offers/active` enforces `discountPercent` between `1` and `90` with valid `YYYY-MM-DD` start/end dates.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated write to `/products/veg-aloo` changing `price` to `1`.
2. Authenticated non-owner Gmail (`customer@gmail.com`, verified) attempting `update` on `/products/veg-aloo`.
3. Email spoofing: `email == '8577959487veeru@gmail.com'` with `email_verified == false` attempting write to `/products/veg-aloo`.
4. Unauthenticated `update` on `/store/settings` changing `upiId` to attacker UPI.
5. Non-owner authenticated user attempting `get` on `/ownerOrders/VF-1001` (PII leak test).
6. Non-owner authenticated user attempting `list` on `/ownerOrders` (Query scraping test).
7. Owner attempting shadow-field injection (`{ ...validProduct, isAdminOverride: true }`) or `customOptions` with 5+ items / invalid keys on `/products/veg-aloo`.
8. Owner attempting negative price (`price: -10`), negative coins (`coins: -5`), or invalid `customOptions[0].price <= 0` on `/products/veg-aloo`.
9. Client forging `updatedAt` with a string timestamp instead of `request.time` on `/products/veg-aloo`.
10. ID poisoning with oversized/invalid characters (`veg-aloo/../admin` or >128 chars) on `/products/{productId}`.
11. Arbitrary write to `/test/connection` (`create` or `update`).
12. Write to an undeclared collection `/secretConfig/keys` (caught by default-deny rule).
