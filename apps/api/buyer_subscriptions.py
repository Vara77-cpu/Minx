from __future__ import annotations

import hashlib
import hmac
import uuid
from datetime import timedelta
from typing import Callable, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field


FREE_MESSAGE_LIMIT = 12
FREE_MESSAGE_WINDOW_HOURS = 12
FREE_PLAN_CODE = "free"

BUYER_PLANS: dict[str, dict[str, int | str]] = {
    "starter": {
        "name": "Starter",
        "price_paise": 5900,
        "price_inr": 59,
        "daily_message_limit": 25,
        "duration_days": 7,
    },
    "plus": {
        "name": "Plus",
        "price_paise": 8900,
        "price_inr": 89,
        "daily_message_limit": 100,
        "duration_days": 30,
    },
    "pro": {
        "name": "Pro",
        "price_paise": 19900,
        "price_inr": 199,
        "daily_message_limit": 199,
        "duration_days": 30,
    },
}


class BuyerSubscriptionCheckout(BaseModel):
    plan_code: Literal["starter", "plus", "pro"]


class BuyerSubscriptionPaymentVerify(BaseModel):
    razorpay_order_id: str = Field(min_length=5, max_length=100)
    razorpay_payment_id: str = Field(min_length=5, max_length=100)
    razorpay_signature: str = Field(min_length=20, max_length=256)


def _iso(value):
    return value.isoformat() if value is not None else None


def _activate_subscription(connection, subscription, payment: dict) -> dict:
    """Activate one paid buyer plan exactly once; safe for verify/webhook races."""
    if payment.get("status") != "captured":
        raise HTTPException(status_code=409, detail="Subscription payment has not been captured.")

    if str(payment.get("currency") or "").upper() != "INR":
        raise HTTPException(status_code=400, detail="Subscription payment currency must be INR.")

    payment_id = str(payment.get("id") or "").strip()
    order_id = str(payment.get("order_id") or "").strip()
    if not payment_id or not order_id:
        raise HTTPException(status_code=400, detail="Captured payment is missing its order or payment ID.")

    subscription = connection.execute(
        """
        SELECT *
        FROM public.buyer_subscriptions
        WHERE id = %s
        FOR UPDATE
        """,
        (subscription["id"],),
    ).fetchone()

    if not subscription:
        raise HTTPException(status_code=404, detail="Buyer subscription order was not found.")

    if str(subscription["razorpay_order_id"]) != order_id:
        raise HTTPException(status_code=400, detail="Payment does not match the saved subscription order.")

    if int(payment.get("amount") or 0) != int(subscription["price_paise"]):
        raise HTTPException(status_code=400, detail="Subscription payment amount does not match the selected plan.")

    if subscription["payment_status"] == "paid":
        if subscription.get("razorpay_payment_id") and str(subscription["razorpay_payment_id"]) != payment_id:
            raise HTTPException(status_code=409, detail="This subscription order is already linked to another payment.")
        return {
            "subscription_id": str(subscription["id"]),
            "plan_code": subscription["plan_code"],
            "status": subscription["status"],
            "expires_at": _iso(subscription.get("expires_at")),
            "already_processed": True,
        }

    # Serialize competing plan activations for one buyer.
    connection.execute(
        "SELECT id FROM public.profiles WHERE id = %s FOR UPDATE",
        (subscription["buyer_id"],),
    ).fetchone()

    connection.execute(
        """
        UPDATE public.buyer_subscriptions
        SET status = 'expired', updated_at = NOW()
        WHERE buyer_id = %s
          AND status = 'active'
          AND expires_at <= NOW()
        """,
        (subscription["buyer_id"],),
    )

    # The newest successfully paid plan replaces any currently active plan.
    connection.execute(
        """
        UPDATE public.buyer_subscriptions
        SET status = 'superseded', updated_at = NOW()
        WHERE buyer_id = %s
          AND status = 'active'
          AND id <> %s
        """,
        (subscription["buyer_id"], subscription["id"]),
    )

    activated = connection.execute(
        """
        UPDATE public.buyer_subscriptions
        SET
            razorpay_payment_id = %s,
            payment_status = 'paid',
            status = 'active',
            starts_at = NOW(),
            expires_at = NOW() + (duration_days * INTERVAL '1 day'),
            usage_day = (NOW() AT TIME ZONE 'Asia/Kolkata')::date,
            messages_used_today = 0,
            updated_at = NOW()
        WHERE id = %s
        RETURNING id, plan_code, daily_message_limit, duration_days, starts_at, expires_at
        """,
        (payment_id, subscription["id"]),
    ).fetchone()

    return {
        "subscription_id": str(activated["id"]),
        "plan_code": activated["plan_code"],
        "daily_message_limit": int(activated["daily_message_limit"]),
        "duration_days": int(activated["duration_days"]),
        "status": "active",
        "starts_at": _iso(activated["starts_at"]),
        "expires_at": _iso(activated["expires_at"]),
        "already_processed": False,
    }


def process_subscription_payment_captured(connection, payment: dict) -> bool:
    """
    Webhook helper.

    Returns True when the payment belongs to a MINX buyer subscription.
    Returns False when it is not a subscription payment, so the existing
    listing-payment webhook can handle it without changing its behavior.
    """
    order_id = str(payment.get("order_id") or "").strip()
    if not order_id:
        return False

    subscription = connection.execute(
        """
        SELECT *
        FROM public.buyer_subscriptions
        WHERE razorpay_order_id = %s
        FOR UPDATE
        """,
        (order_id,),
    ).fetchone()

    if not subscription:
        return False

    _activate_subscription(connection, subscription, payment)
    return True


def mark_subscription_payment_failed(connection, payment: dict) -> bool:
    """Mark a failed subscription order without touching listing payments."""
    order_id = str(payment.get("order_id") or "").strip()
    if not order_id:
        return False

    updated = connection.execute(
        """
        UPDATE public.buyer_subscriptions
        SET payment_status = 'failed',
            status = 'failed',
            updated_at = NOW()
        WHERE razorpay_order_id = %s
          AND payment_status = 'pending'
        RETURNING id
        """,
        (order_id,),
    ).fetchone()
    return bool(updated)


def consume_buyer_message_quota(connection, conversation: dict, sender_profile_id: str) -> dict:
    """
    Lock and consume one buyer message allowance inside the caller's transaction.

    Call this immediately before inserting the message. Because both operations
    must remain in the same transaction, a failed message insert rolls back the
    quota increment too. Seller replies are always free and unlimited.
    """
    buyer_id = str(conversation["buyer_id"])
    seller_id = str(conversation["seller_id"])
    sender_id = str(sender_profile_id)

    if sender_id != buyer_id:
        if sender_id != seller_id:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        return {
            "role": "seller",
            "limited": False,
            "plan_code": None,
            "limit": None,
            "used": None,
            "remaining": None,
        }

    # The active subscription row is the serialization lock for subscribed buyers.
    subscription = connection.execute(
        """
        SELECT *
        FROM public.buyer_subscriptions
        WHERE buyer_id = %s
          AND status = 'active'
          AND payment_status = 'paid'
        ORDER BY starts_at DESC
        LIMIT 1
        FOR UPDATE
        """,
        (buyer_id,),
    ).fetchone()

    if subscription and subscription["expires_at"] is not None:
        if subscription["expires_at"] <= connection.execute("SELECT NOW() AS now").fetchone()["now"]:
            connection.execute(
                """
                UPDATE public.buyer_subscriptions
                SET status = 'expired', updated_at = NOW()
                WHERE id = %s
                """,
                (subscription["id"],),
            )
            subscription = None

    if subscription:
        usage_day = connection.execute(
            "SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS usage_day"
        ).fetchone()["usage_day"]

        used_today = int(subscription["messages_used_today"] or 0)
        if subscription["usage_day"] != usage_day:
            used_today = 0
            connection.execute(
                """
                UPDATE public.buyer_subscriptions
                SET usage_day = %s, messages_used_today = 0, updated_at = NOW()
                WHERE id = %s
                """,
                (usage_day, subscription["id"]),
            )

        daily_limit = int(subscription["daily_message_limit"])
        if used_today >= daily_limit:
            raise HTTPException(
                status_code=402,
                detail=f"You have reached your {daily_limit}-message daily limit. Upgrade or wait until the next day.",
            )

        new_used = used_today + 1
        connection.execute(
            """
            UPDATE public.buyer_subscriptions
            SET usage_day = %s,
                messages_used_today = %s,
                updated_at = NOW()
            WHERE id = %s
            """,
            (usage_day, new_used, subscription["id"]),
        )
        return {
            "role": "buyer",
            "limited": True,
            "plan_code": subscription["plan_code"],
            "limit": daily_limit,
            "used": new_used,
            "remaining": max(0, daily_limit - new_used),
            "window": "daily",
        }

    # Free allowance is global across all conversations for this buyer.
    connection.execute(
        """
        INSERT INTO public.buyer_message_usage (buyer_id)
        VALUES (%s)
        ON CONFLICT (buyer_id) DO NOTHING
        """,
        (buyer_id,),
    )
    usage = connection.execute(
        """
        SELECT buyer_id, free_window_started_at, free_messages_used,
               NOW() AS current_time
        FROM public.buyer_message_usage
        WHERE buyer_id = %s
        FOR UPDATE
        """,
        (buyer_id,),
    ).fetchone()

    window_started_at = usage["free_window_started_at"]
    used_in_window = int(usage["free_messages_used"] or 0)
    elapsed_seconds = (usage["current_time"] - window_started_at).total_seconds()

    if elapsed_seconds >= FREE_MESSAGE_WINDOW_HOURS * 60 * 60:
        window_started_at = usage["current_time"]
        used_in_window = 0
        connection.execute(
            """
            UPDATE public.buyer_message_usage
            SET free_window_started_at = %s,
                free_messages_used = 0,
                updated_at = NOW()
            WHERE buyer_id = %s
            """,
            (window_started_at, buyer_id),
        )

    if used_in_window >= FREE_MESSAGE_LIMIT:
        raise HTTPException(
            status_code=402,
            detail=f"You have used all {FREE_MESSAGE_LIMIT} free messages. Your next free allowance becomes available after the 12-hour window, or choose a buyer plan.",
            headers={"X-MINX-Message-Quota": "exhausted"},
        )

    new_used = used_in_window + 1
    connection.execute(
        """
        UPDATE public.buyer_message_usage
        SET free_messages_used = %s,
            updated_at = NOW()
        WHERE buyer_id = %s
        """,
        (new_used, buyer_id),
    )

    return {
        "role": "buyer",
        "limited": True,
        "plan_code": FREE_PLAN_CODE,
        "limit": FREE_MESSAGE_LIMIT,
        "used": new_used,
        "remaining": max(0, FREE_MESSAGE_LIMIT - new_used),
        "window": "12_hours",
        "window_started_at": _iso(window_started_at),
    }


def register_buyer_subscription_routes(
    app,
    *,
    get_connection: Callable,
    get_current_user: Callable,
    get_profile_id: Callable,
    require_razorpay_settings: Callable,
    razorpay_request: Callable,
    settings,
) -> None:
    """
    Register authenticated buyer plan endpoints on the existing MINX FastAPI app.

    Required integrations in main.py:
      1. Import this function and both webhook helpers.
      2. Call this function once after get_profile_id is defined.
      3. Route payment.captured/payment.failed webhook events through the helpers.
      4. Call consume_buyer_message_quota() before inserting each chat message,
         inside that message's existing database transaction.
    """
    router = APIRouter(prefix="/api/buyer-subscriptions", tags=["Buyer subscriptions"])

    @router.get("/plans")
    def get_buyer_subscription_plans():
        return {
            "free": {
                "message_limit": FREE_MESSAGE_LIMIT,
                "window_hours": FREE_MESSAGE_WINDOW_HOURS,
            },
            "plans": [
                {
                    "code": code,
                    **plan,
                }
                for code, plan in BUYER_PLANS.items()
            ],
        }

    @router.get("/status")
    def get_buyer_subscription_status(user: dict = Depends(get_current_user)):
        try:
            with get_connection() as connection:
                with connection.transaction():
                    buyer_id = get_profile_id(connection, user)

                    connection.execute(
                        """
                        UPDATE public.buyer_subscriptions
                        SET status = 'expired', updated_at = NOW()
                        WHERE buyer_id = %s
                          AND status = 'active'
                          AND expires_at <= NOW()
                        """,
                        (buyer_id,),
                    )

                    active = connection.execute(
                        """
                        SELECT id, plan_code, daily_message_limit, starts_at,
                               expires_at, usage_day, messages_used_today
                        FROM public.buyer_subscriptions
                        WHERE buyer_id = %s
                          AND status = 'active'
                          AND payment_status = 'paid'
                          AND starts_at <= NOW()
                          AND expires_at > NOW()
                        ORDER BY starts_at DESC
                        LIMIT 1
                        """,
                        (buyer_id,),
                    ).fetchone()

                    if active:
                        today = connection.execute(
                            "SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date AS today"
                        ).fetchone()["today"]
                        used = int(active["messages_used_today"] or 0)
                        if active["usage_day"] != today:
                            used = 0
                        limit = int(active["daily_message_limit"])
                        status = {
                            "mode": "subscription",
                            "plan_code": active["plan_code"],
                            "limit": limit,
                            "used": used,
                            "remaining": max(0, limit - used),
                            "starts_at": _iso(active["starts_at"]),
                            "expires_at": _iso(active["expires_at"]),
                            "reset_timezone": "Asia/Kolkata",
                        }
                    else:
                        connection.execute(
                            """
                            INSERT INTO public.buyer_message_usage (buyer_id)
                            VALUES (%s)
                            ON CONFLICT (buyer_id) DO NOTHING
                            """,
                            (buyer_id,),
                        )
                        usage = connection.execute(
                            """
                            SELECT free_window_started_at, free_messages_used,
                                   NOW() AS current_time
                            FROM public.buyer_message_usage
                            WHERE buyer_id = %s
                            FOR UPDATE
                            """,
                            (buyer_id,),
                        ).fetchone()

                        started = usage["free_window_started_at"]
                        used = int(usage["free_messages_used"] or 0)
                        if (usage["current_time"] - started).total_seconds() >= FREE_MESSAGE_WINDOW_HOURS * 3600:
                            started = usage["current_time"]
                            used = 0
                            connection.execute(
                                """
                                UPDATE public.buyer_message_usage
                                SET free_window_started_at = %s,
                                    free_messages_used = 0,
                                    updated_at = NOW()
                                WHERE buyer_id = %s
                                """,
                                (started, buyer_id),
                            )

                        status = {
                            "mode": "free",
                            "plan_code": FREE_PLAN_CODE,
                            "limit": FREE_MESSAGE_LIMIT,
                            "used": used,
                            "remaining": max(0, FREE_MESSAGE_LIMIT - used),
                            "window_hours": FREE_MESSAGE_WINDOW_HOURS,
                            "window_started_at": _iso(started),
                            "resets_at": _iso(started + timedelta(hours=FREE_MESSAGE_WINDOW_HOURS)),
                        }

            return status
        except HTTPException:
            raise
        except Exception as exc:
            print(f"Buyer subscription status failed: {exc}")
            raise HTTPException(status_code=500, detail="Unable to load buyer message allowance.") from exc

    @router.post("/checkout", status_code=201)
    def create_buyer_subscription_checkout(
        payload: BuyerSubscriptionCheckout,
        user: dict = Depends(get_current_user),
    ):
        require_razorpay_settings()
        plan = BUYER_PLANS[payload.plan_code]

        try:
            with get_connection() as connection:
                buyer_id = get_profile_id(connection, user)

            # Razorpay receipt is at most 40 characters.
            receipt = f"mxs_{uuid.uuid4().hex[:28]}"
            provider_order = razorpay_request(
                "POST",
                "/orders",
                {
                    "amount": int(plan["price_paise"]),
                    "currency": "INR",
                    "receipt": receipt,
                    "notes": {
                        "purpose": "MINX buyer subscription",
                        "buyer_id": buyer_id,
                        "plan_code": payload.plan_code,
                    },
                },
            )
            order_id = str(provider_order.get("id") or "").strip()
            if not order_id:
                raise HTTPException(status_code=502, detail="The payment provider did not return an order ID.")

            with get_connection() as connection:
                with connection.transaction():
                    subscription = connection.execute(
                        """
                        INSERT INTO public.buyer_subscriptions (
                            buyer_id, plan_code, price_paise,
                            daily_message_limit, duration_days,
                            razorpay_order_id, payment_status, status
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, 'pending', 'pending')
                        RETURNING id
                        """,
                        (
                            buyer_id,
                            payload.plan_code,
                            int(plan["price_paise"]),
                            int(plan["daily_message_limit"]),
                            int(plan["duration_days"]),
                            order_id,
                        ),
                    ).fetchone()

            return {
                "message": "Buyer subscription checkout created.",
                "subscription_id": str(subscription["id"]),
                "plan_code": payload.plan_code,
                "plan_name": plan["name"],
                "key_id": settings.razorpay_key_id,
                "order_id": order_id,
                "amount": int(plan["price_paise"]),
                "currency": "INR",
                "price_inr": int(plan["price_inr"]),
                "daily_message_limit": int(plan["daily_message_limit"]),
                "duration_days": int(plan["duration_days"]),
            }
        except HTTPException:
            raise
        except Exception as exc:
            print(f"Buyer subscription checkout failed: {exc}")
            raise HTTPException(status_code=500, detail="Unable to start buyer subscription checkout.") from exc

    @router.post("/verify")
    def verify_buyer_subscription_payment(
        payload: BuyerSubscriptionPaymentVerify,
        user: dict = Depends(get_current_user),
    ):
        _, key_secret = require_razorpay_settings()
        expected_signature = hmac.new(
            key_secret.encode("utf-8"),
            f"{payload.razorpay_order_id}|{payload.razorpay_payment_id}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        if not hmac.compare_digest(expected_signature, payload.razorpay_signature):
            raise HTTPException(status_code=400, detail="Subscription payment signature verification failed.")

        payment = razorpay_request("GET", f"/payments/{payload.razorpay_payment_id}")
        if payment.get("order_id") != payload.razorpay_order_id:
            raise HTTPException(status_code=400, detail="This payment does not belong to the subscription checkout order.")

        try:
            with get_connection() as connection:
                with connection.transaction():
                    buyer_id = get_profile_id(connection, user)
                    subscription = connection.execute(
                        """
                        SELECT *
                        FROM public.buyer_subscriptions
                        WHERE razorpay_order_id = %s
                          AND buyer_id = %s
                        FOR UPDATE
                        """,
                        (payload.razorpay_order_id, buyer_id),
                    ).fetchone()

                    if not subscription:
                        raise HTTPException(status_code=404, detail="Subscription order was not found for this buyer.")

                    result = _activate_subscription(connection, subscription, payment)

            return {
                "message": "Your MINX buyer plan is active.",
                **result,
            }
        except HTTPException:
            raise
        except Exception as exc:
            print(f"Buyer subscription payment verification failed: {exc}")
            raise HTTPException(
                status_code=500,
                detail="Payment was received but the subscription could not be activated. Refresh your plan status or contact MINX support.",
            ) from exc

    app.include_router(router)
