-- MINX payment workflow reliability upgrade
-- Safe to run after minx-paid-listings-migration.sql. All statements are idempotent.

ALTER TABLE public.listing_payment_orders
    ADD COLUMN IF NOT EXISTS failure_reason text,
    ADD COLUMN IF NOT EXISTS captured_at timestamptz,
    ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'not_required',
    ADD COLUMN IF NOT EXISTS refund_id text,
    ADD COLUMN IF NOT EXISTS refund_idempotency_key text,
    ADD COLUMN IF NOT EXISTS refund_error text,
    ADD COLUMN IF NOT EXISTS refund_requested_at timestamptz,
    ADD COLUMN IF NOT EXISTS refunded_at timestamptz;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'listing_payment_orders_refund_status_check'
          AND conrelid = 'public.listing_payment_orders'::regclass
    ) THEN
        ALTER TABLE public.listing_payment_orders
            ADD CONSTRAINT listing_payment_orders_refund_status_check
            CHECK (refund_status IN ('not_required', 'pending', 'processing', 'processed', 'failed'));
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS listing_payment_orders_refund_id_uidx
    ON public.listing_payment_orders (refund_id)
    WHERE refund_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS listing_payment_orders_seller_status_idx
    ON public.listing_payment_orders (seller_auth_user_id, payment_status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.razorpay_webhook_events (
    event_id text PRIMARY KEY,
    event_type text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS razorpay_webhook_events_type_created_idx
    ON public.razorpay_webhook_events (event_type, received_at DESC);

-- The API accesses these records using its server-side database connection.
-- Do not expose the webhook-event table or payment-order table to public clients.
