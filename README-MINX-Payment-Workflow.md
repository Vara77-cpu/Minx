# MINX Payment Workflow Update

This update extends the existing ₹79 seller advertisement-fee flow. It does not add buyer checkout or a cart.

## Included changes

- Razorpay webhook receiver with raw-body HMAC verification and event-id deduplication.
- Shared, transaction-locked payment finalizer used by both the browser callback and `payment.captured` webhook.
- Seller payment-history API and `/seller/payments` page.
- Resume/recover an unpaid Razorpay order; if Razorpay shows the order as paid, the API fetches its captured payment and finalizes the listing.
- Automatic full ₹79 refund after every admin rejection, using Razorpay's `X-Refund-Idempotency` header.
- Refund webhooks update the final refund state (`pending`, `processed`, `failed`).
- Admin refund retry endpoint for provider failures.
- Seller dashboard displays refund status and links to Payment History.
- Seller form now accepts 1–6 images (5 MB each, 20 MB total), matching the existing FastAPI upload limit.

## Apply safely

1. Back up these existing files before replacing them:
   - `apps/api/main.py`
   - `apps/web/src/app/page.tsx`
   - `apps/web/src/app/messages/page.tsx`
   - `apps/web/src/app/seller/page.tsx`
2. Copy the files from this ZIP into the project root, preserving their paths. This combined package includes the Listing Details page and the updated Messages route from the previous step, plus the payment-workflow changes.
3. Run `apps/api/sql/minx_listing_reports.sql` if the Listing Details report migration has not already been applied.
4. Run `apps/api/sql/minx-payment-workflow-upgrade.sql` in Supabase SQL Editor. This is an additive migration; do not rerun or replace the existing paid-listings migration.
5. Add `RAZORPAY_WEBHOOK_SECRET` to the API environment. Generate a secret in Razorpay Dashboard when configuring the webhook. This is separate from `RAZORPAY_KEY_SECRET`.
6. Restart the FastAPI backend.
7. Configure a Razorpay webhook URL pointing to `https://YOUR-API-DOMAIN/api/payments/webhook`.
8. Subscribe to these events:
   - `payment.captured`
   - `payment.failed`
   - `refund.created`
   - `refund.processed`
   - `refund.failed`
9. Use the same webhook secret in Razorpay Dashboard and the backend `RAZORPAY_WEBHOOK_SECRET` setting.
10. Run the web build from `apps/web`: `npm run build`.

## Included application files

- `apps/api/main.py` — full backend, including the prepared listing-details/report routes and the payment workflow update.
- `apps/web/src/app/page.tsx` — current MINX homepage with the circular video and 1–6 photo ad upload.
- `apps/web/src/app/listing/[id]/page.tsx` — detailed classifieds listing page.
- `apps/web/src/app/messages/page.tsx` — Messages route integration.
- `apps/web/src/app/seller/page.tsx` — seller dashboard with payment history link and refund status.
- `apps/web/src/app/seller/payments/page.tsx` — seller payments, retry and refund history.
- `apps/web/src/app/admin/refunds/page.tsx` — admin refund queue and retry controls.

## New API routes

- `POST /api/payments/webhook` — public provider webhook, secured by Razorpay HMAC signature.
- `GET /api/my/payment-orders` — authenticated seller payment history.
- `POST /api/my/payment-orders/{payment_order_id}/resume` — authenticated seller payment recovery.
- `POST /api/admin/listings/{listing_id}/refund/retry` — admin-only refund recovery.

## Refund behaviour

When admin rejects a pending advertisement, MINX hides the listing and automatically requests a full refund of the captured listing fee. The seller-visible refund status is updated from the refund API response and the `refund.created`, `refund.processed`, and `refund.failed` webhooks. A `pending` refund is not described as completed; it remains processing until Razorpay confirms `refund.processed`.

If Razorpay returns an error, the listing remains rejected and the seller can see that the refund needs MINX attention. An admin can retry/reconcile the same refund using the protected retry endpoint. The same persisted idempotency key is reused so retrying does not intentionally create a second refund.

## Important production checks

- Keep `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` server-only. Never place them in `NEXT_PUBLIC_*` variables or commit `.env` files.
- This code can be tested using Razorpay test-mode keys and a reachable webhook URL. Test a rejected listing and confirm the refund webhook reaches `processed` before moving to live mode.
- The automatic refund depends on Razorpay accepting the refund request and your webhook endpoint being reachable. Provider-side settlement/balance limitations can leave a refund in `failed`/`pending`; use the seller-visible state and admin retry/reconciliation endpoint rather than claiming completion prematurely.
- This package is based on the Listing Details package prepared in the previous step. It includes that package's listing-details/report routes in `apps/api/main.py`; use this `main.py` as the complete replacement for the previous prepared version.


The package includes `apps/web/src/app/admin/refunds/page.tsx`, a dedicated admin refund queue to inspect and retry unresolved refunds. If the existing `/admin` header could not be safely patched, navigate to `/admin/refunds` directly.
