import base64
import hashlib
import hmac
import json
import uuid
from contextlib import asynccontextmanager
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import psycopg
from fastapi import (
    Depends,
    FastAPI,
    File,
    Form,
    HTTPException,
    Query,
    Request as FastAPIRequest,
    UploadFile,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from pydantic_settings import BaseSettings, SettingsConfigDict
from psycopg.rows import dict_row

from buyer_subscriptions import (
    consume_buyer_message_quota,
    mark_subscription_payment_failed,
    process_subscription_payment_captured,
    register_buyer_subscription_routes,
)


API_DIR = Path(__file__).resolve().parent

MAX_IMAGE_SIZE = 5 * 1024 * 1024
MAX_TOTAL_IMAGE_SIZE = 20 * 1024 * 1024
MAX_LISTING_IMAGES = 20

LISTING_FEE_INR = Decimal("79.00")
LISTING_FEE_PAISE = 7900

ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


class Settings(BaseSettings):
    database_url: str = Field(validation_alias="DATABASE_URL")
    supabase_url: str = Field(validation_alias="SUPABASE_URL")
    supabase_service_role_key: str = Field(
        validation_alias="SUPABASE_SERVICE_ROLE_KEY"
    )

    razorpay_key_id: str | None = Field(
        default=None,
        validation_alias="RAZORPAY_KEY_ID",
    )
    razorpay_key_secret: str | None = Field(
        default=None,
        validation_alias="RAZORPAY_KEY_SECRET",
    )
    razorpay_webhook_secret: str | None = Field(
        default=None,
        validation_alias="RAZORPAY_WEBHOOK_SECRET",
    )
    admin_user_ids: str = Field(
        default="",
        validation_alias="ADMIN_USER_IDS",
    )

    model_config = SettingsConfigDict(
        env_file=API_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()

# Temporary, secret-safe Razorpay configuration diagnostics.
# This reports presence/format only; never print the actual credentials.
print(
    "Razorpay configuration:",
    {
        "key_id_present": bool(settings.razorpay_key_id),
        "key_id_test_mode": (settings.razorpay_key_id or "").startswith("rzp_test_"),
        "secret_present": bool(settings.razorpay_key_secret),
        "secret_has_outer_whitespace": (
            settings.razorpay_key_secret != settings.razorpay_key_secret.strip()
            if settings.razorpay_key_secret
            else False
        ),
    },
)


def get_connection():
    return psycopg.connect(
        settings.database_url,
        row_factory=dict_row,
        connect_timeout=10,
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        with get_connection() as connection:
            connection.execute("SELECT 1")

        print("MINX PostgreSQL connection successful.")

    except Exception as exc:
        print(f"MINX PostgreSQL connection failed: {exc}")
        raise

    yield


app = FastAPI(
    title="MINX Marketplace API",
    description="API for the MINX resale marketplace.",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "https://minx-gxph.vercel.app",
    ],
    # Allow only this MINX Vercel project and its generated deployment URLs.
    # This keeps preview deployments working without trusting every vercel.app site.
    allow_origin_regex=r"^https://minx-gxph(?:-[a-z0-9-]+)?\.vercel\.app$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    full_name: str = Field(min_length=2, max_length=120)


class SavedItemCreate(BaseModel):
    listing_id: int = Field(gt=0)


class ListingCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    title: str = Field(min_length=3, max_length=120)
    category_id: str = Field(min_length=1, max_length=100)
    price: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    condition: Literal["New", "Like New", "Good", "Fair"]
    location: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=10, max_length=2000)


class ListingReportCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    reason: Literal[
        "scam_or_fraud",
        "prohibited_item",
        "misleading_information",
        "duplicate_listing",
        "other",
    ]
    details: str = Field(default="", max_length=1000)


class ListingReportDecision(BaseModel):
    status: Literal["reviewing", "resolved", "dismissed"]


class PaymentVerify(BaseModel):
    razorpay_order_id: str = Field(min_length=5, max_length=100)
    razorpay_payment_id: str = Field(min_length=5, max_length=100)
    razorpay_signature: str = Field(min_length=20, max_length=256)


class AdminDecision(BaseModel):
    reason: str = Field(default="", max_length=1000)


def verify_supabase_access_token(access_token: str) -> dict:
    project_url = settings.supabase_url.rstrip("/")
    user_url = f"{project_url}/auth/v1/user"

    request = Request(
        user_url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "apikey": settings.supabase_service_role_key,
            "Accept": "application/json",
        },
        method="GET",
    )

    try:
        with urlopen(request, timeout=15) as response:
            user = json.loads(response.read().decode("utf-8"))

        if not isinstance(user, dict) or not user.get("id"):
            raise HTTPException(
                status_code=401,
                detail="Invalid authentication response.",
            )

        return user

    except HTTPError as exc:
        if exc.code in (400, 401, 403):
            raise HTTPException(
                status_code=401,
                detail="Your session is invalid or expired. Please sign in again.",
            ) from exc

        print(f"Supabase Auth verification failed with HTTP {exc.code}.")

        raise HTTPException(
            status_code=502,
            detail="Unable to verify your account with Supabase.",
        ) from exc

    except (URLError, TimeoutError) as exc:
        raise HTTPException(
            status_code=503,
            detail="Unable to reach Supabase Auth. Please try again.",
        ) from exc

    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise HTTPException(
            status_code=502,
            detail="Supabase Auth returned an invalid response.",
        ) from exc


# Register HTTP Bearer authentication in OpenAPI.
# Swagger UI will now show an "Authorize" button and send the
# Authorization: Bearer <token> header for protected endpoints.
bearer_scheme = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: Annotated[
        HTTPAuthorizationCredentials | None,
        Depends(bearer_scheme),
    ],
) -> dict:
    if credentials is None:
        raise HTTPException(
            status_code=401,
            detail="Sign in to continue. Use the Authorize button and provide a valid Supabase access token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if credentials.scheme.lower() != "bearer" or not credentials.credentials.strip():
        raise HTTPException(
            status_code=401,
            detail="A valid Bearer access token is required.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return verify_supabase_access_token(credentials.credentials.strip())


def ensure_seller_profile(connection, user: dict) -> str:
    user_id = user.get("id")

    if not user_id:
        raise HTTPException(
            status_code=401,
            detail="The authenticated user ID is missing.",
        )

    try:
        user_id = str(uuid.UUID(str(user_id)))
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=401,
            detail="The authenticated user ID is invalid.",
        ) from exc

    metadata = user.get("user_metadata") or {}

    full_name = (
        metadata.get("full_name")
        or metadata.get("name")
        or (user.get("email") or "").split("@")[0]
        or "MINX Seller"
    )

    full_name = str(full_name).strip()[:120] or "MINX Seller"

    profile = connection.execute(
        """
        SELECT id
        FROM profiles
        WHERE id = %s
        """,
        (user_id,),
    ).fetchone()

    if profile:
        return str(profile["id"])

    try:
        profile = connection.execute(
            """
            INSERT INTO profiles (id, full_name)
            VALUES (%s, %s)
            ON CONFLICT (id)
            DO UPDATE SET
                full_name = COALESCE(
                    NULLIF(profiles.full_name, ''),
                    EXCLUDED.full_name
                )
            RETURNING id
            """,
            (user_id, full_name),
        ).fetchone()

        if not profile:
            raise HTTPException(
                status_code=500,
                detail="Unable to create your seller profile.",
            )

        return str(profile["id"])

    except HTTPException:
        raise

    except Exception as exc:
        print(f"Seller profile creation failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail=(
                "Unable to prepare your seller profile. "
                "Check the profiles table schema."
            ),
        ) from exc


def resolve_category(connection, category_id: str):
    return connection.execute(
        """
        SELECT id, name
        FROM categories
        WHERE id::text = %s
           OR lower(name) = lower(%s)
        LIMIT 1
        """,
        (
            category_id,
            category_id.replace("-", " "),
        ),
    ).fetchone()


def upload_to_supabase(
    image_bytes: bytes,
    content_type: str,
    extension: str,
) -> str:
    project_url = settings.supabase_url.rstrip("/")
    object_path = f"listings/{uuid.uuid4().hex}{extension}"

    upload_url = (
        f"{project_url}/storage/v1/object/"
        f"listing-images/{object_path}"
    )

    request = Request(
        upload_url,
        data=image_bytes,
        headers={
            # Supabase sb_secret_* keys are API keys, not JWTs.
            # Send the secret key through apikey only, never as a Bearer token.
            "apikey": settings.supabase_service_role_key,
            "Content-Type": content_type,
            "x-upsert": "false",
        },
        method="POST",
    )

    try:
        with urlopen(request, timeout=30) as response:
            if response.status not in (200, 201):
                raise HTTPException(
                    status_code=502,
                    detail="Supabase Storage rejected the image upload.",
                )

    except HTTPError as exc:
        print(f"Supabase Storage upload failed with HTTP {exc.code}.")

        raise HTTPException(
            status_code=502,
            detail=(
                "Image upload failed. Check the Storage bucket "
                "and credentials."
            ),
        ) from exc

    except (URLError, TimeoutError) as exc:
        raise HTTPException(
            status_code=502,
            detail="Unable to connect to Supabase Storage.",
        ) from exc

    return (
        f"{project_url}/storage/v1/object/public/"
        f"listing-images/{object_path}"
    )


def listing_response(listing, category_name, image_url=""):
    created_at = listing.get("created_at")

    return {
        "id": listing["id"],
        "title": listing["title"],
        "description": listing.get("description") or "",
        "category_id": str(listing["category_id"]),
        "category": category_name,
        "price": float(listing["price"]),
        "oldPrice": float(listing["price"]),
        "condition": listing.get("condition") or "Good",
        "location": listing.get("location") or "",
        "time": created_at.isoformat() if created_at else None,
        "image": image_url,
        "color": "product-default",
        "tag": listing.get("condition") or "Pre-loved",
    }


def require_razorpay_settings() -> tuple[str, str]:
    key_id = settings.razorpay_key_id
    key_secret = settings.razorpay_key_secret

    if not key_id or not key_secret:
        raise HTTPException(
            status_code=503,
            detail=(
                "Payments are not configured. Add Razorpay credentials "
                "to the backend .env."
            ),
        )

    return key_id, key_secret


def razorpay_request(
    method: str,
    path: str,
    payload: dict | None = None,
    extra_headers: dict[str, str] | None = None,
) -> dict:
    key_id, key_secret = require_razorpay_settings()

    credentials = base64.b64encode(
        f"{key_id}:{key_secret}".encode()
    ).decode()

    data = (
        None
        if payload is None
        else json.dumps(payload).encode("utf-8")
    )

    request = Request(
        f"https://api.razorpay.com/v1/{path.lstrip('/')}",
        data=data,
        headers={
            "Authorization": f"Basic {credentials}",
            "Accept": "application/json",
            **(
                {"Content-Type": "application/json"}
                if data is not None
                else {}
            ),
            **(extra_headers or {}),
        },
        method=method.upper(),
    )

    try:
        with urlopen(request, timeout=20) as response:
            result = json.loads(response.read().decode("utf-8"))

        if not isinstance(result, dict):
            raise HTTPException(
                status_code=502,
                detail="Invalid response from payment provider.",
            )

        return result

    except HTTPError as exc:
        try:
            provider_error = json.loads(
                exc.read().decode("utf-8")
            )
            description = provider_error.get(
                "error", {}
            ).get("description")
        except Exception:
            description = None

        print(
            f"Razorpay API error: HTTP {exc.code}; "
            f"{description or 'no description'}"
        )

        raise HTTPException(
            status_code=502,
            detail=(
                "The payment provider could not process this request. "
                "Please try again."
            ),
        ) from exc

    except (URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=502,
            detail=(
                "Unable to contact the payment provider. "
                "Please try again."
            ),
        ) from exc


def upload_listing_images(images: list[UploadFile]) -> list[str]:
    if not 1 <= len(images) <= MAX_LISTING_IMAGES:
        raise HTTPException(
            status_code=422,
            detail="Upload between 1 and 20 product photos.",
        )

    urls: list[str] = []
    total_size = 0

    for image in images:
        content_type = (image.content_type or "").lower()
        extension = ALLOWED_IMAGE_TYPES.get(content_type)

        if not extension:
            raise HTTPException(
                status_code=415,
                detail="Use JPG, PNG, or WebP photos only.",
            )

        image_bytes = image.file.read(MAX_IMAGE_SIZE + 1)

        if not image_bytes:
            raise HTTPException(
                status_code=400,
                detail="One of the selected photos is empty.",
            )

        if len(image_bytes) > MAX_IMAGE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="Each photo must be 5 MB or smaller.",
            )

        total_size += len(image_bytes)

        if total_size > MAX_TOTAL_IMAGE_SIZE:
            raise HTTPException(
                status_code=413,
                detail=(
                    "The combined photo size must be "
                    "20 MB or less."
                ),
            )

        urls.append(
            upload_to_supabase(
                image_bytes,
                content_type,
                extension,
            )
        )

    return urls


def _json_value(value, fallback):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return fallback
    return value if value is not None else fallback


def finalize_captured_listing_payment(connection, payment: dict, order=None) -> dict:
    """Create exactly one pending-review listing for a captured ₹79 order."""
    order_id = str(payment.get("order_id") or "").strip()
    payment_id = str(payment.get("id") or "").strip()

    if not order_id or not payment_id:
        raise HTTPException(status_code=400, detail="Captured payment is missing its order or payment ID.")
    if payment.get("status") != "captured":
        raise HTTPException(status_code=409, detail="Payment has not been captured.")
    if str(payment.get("currency") or "INR").upper() != "INR":
        raise HTTPException(status_code=400, detail="Payment currency does not match INR.")

    if order is None:
        order = connection.execute(
            """
            SELECT * FROM listing_payment_orders
            WHERE razorpay_order_id = %s
            FOR UPDATE
            """,
            (order_id,),
        ).fetchone()
    else:
        # Always refresh the row under a lock; callers may have read it earlier.
        order = connection.execute(
            """
            SELECT * FROM listing_payment_orders
            WHERE id = %s
            FOR UPDATE
            """,
            (order["id"],),
        ).fetchone()

    if not order:
        raise HTTPException(status_code=404, detail="MINX payment order was not found.")
    if str(order["razorpay_order_id"]) != order_id:
        raise HTTPException(status_code=400, detail="Payment does not match the stored checkout order.")
    if int(payment.get("amount") or 0) != int(order["amount_paise"]):
        raise HTTPException(status_code=400, detail="Payment amount does not match the ₹79 listing fee.")

    if order["payment_status"] == "paid" and order.get("listing_id"):
        if order.get("payment_id") and str(order["payment_id"]) != payment_id:
            raise HTTPException(status_code=409, detail="This checkout order is already linked to another payment.")
        return {
            "listing_id": str(order["listing_id"]),
            "status": "pending_review",
            "already_processed": True,
        }

    if order.get("refund_status") == "processed" or order["payment_status"] == "refunded":
        raise HTTPException(status_code=409, detail="This payment has already been refunded and cannot publish a listing.")

    listing_payload = _json_value(order.get("listing_payload"), {})
    image_urls = _json_value(order.get("image_urls"), [])
    if not isinstance(listing_payload, dict) or not isinstance(image_urls, list) or not image_urls:
        raise HTTPException(status_code=500, detail="Stored advertisement details are incomplete. Contact MINX support.")

    seller_user_id = str(order["seller_auth_user_id"])
    seller_id = ensure_seller_profile(
        connection,
        {"id": seller_user_id, "email": "", "user_metadata": {}},
    )
    category = resolve_category(connection, str(listing_payload.get("category_id") or ""))
    if not category:
        raise HTTPException(status_code=422, detail="The selected category no longer exists.")

    listing = connection.execute(
        """
        INSERT INTO listings (
            seller_id, title, description, category_id, price,
            condition, location, status
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, 'pending_review')
        RETURNING id, title
        """,
        (
            seller_id,
            str(listing_payload.get("title") or "").strip(),
            str(listing_payload.get("description") or "").strip(),
            category["id"],
            Decimal(str(listing_payload.get("price"))),
            str(listing_payload.get("condition") or "Good"),
            str(listing_payload.get("location") or "").strip(),
        ),
    ).fetchone()

    for order_index, image_url in enumerate(image_urls):
        connection.execute(
            """
            INSERT INTO listing_images (listing_id, image_url, display_order)
            VALUES (%s, %s, %s)
            """,
            (listing["id"], str(image_url), order_index),
        )

    connection.execute(
        """
        UPDATE listing_payment_orders
        SET payment_status = 'paid',
            payment_id = %s,
            listing_id = %s,
            review_status = 'pending_review',
            failure_reason = NULL,
            captured_at = COALESCE(captured_at, NOW()),
            updated_at = NOW()
        WHERE id = %s
        """,
        (payment_id, str(listing["id"]), order["id"]),
    )

    return {
        "listing_id": str(listing["id"]),
        "status": "pending_review",
        "already_processed": False,
    }


def _refund_status_from_provider(status: str | None) -> str:
    value = (status or "").lower()
    if value == "processed":
        return "processed"
    if value == "failed":
        return "failed"
    return "pending"


def initiate_listing_refund(payment_order_id: str) -> dict:
    """Initiate/retry the same full refund using a persisted idempotency key."""
    with get_connection() as connection:
        with connection.transaction():
            order = connection.execute(
                """
                SELECT * FROM listing_payment_orders
                WHERE id::text = %s
                FOR UPDATE
                """,
                (str(payment_order_id),),
            ).fetchone()

            if not order:
                raise HTTPException(status_code=404, detail="Listing payment record was not found.")
            if order.get("refund_status") == "processed":
                return {"refund_status": "processed", "refund_id": order.get("refund_id")}
            if order.get("review_status") != "rejected":
                raise HTTPException(status_code=409, detail="Only rejected advertisements are eligible for an automatic refund.")
            if order.get("payment_status") not in ("paid", "refunded") or not order.get("payment_id"):
                connection.execute(
                    """
                    UPDATE listing_payment_orders
                    SET refund_status = 'failed',
                        refund_error = 'Captured payment reference is missing; MINX support must reconcile this order.',
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (order["id"],),
                )
                return {"refund_status": "failed", "refund_id": None}

            # A provider-confirmed pending refund must be reconciled by webhook,
            # not submitted as a second refund.
            if order.get("refund_status") == "pending" and order.get("refund_id"):
                return {"refund_status": "pending", "refund_id": order.get("refund_id")}

            idempotency_key = order.get("refund_idempotency_key") or (
                "minx_refund_" + str(order["id"]).replace("-", "")
            )
            connection.execute(
                """
                UPDATE listing_payment_orders
                SET refund_status = 'processing',
                    refund_idempotency_key = %s,
                    refund_error = NULL,
                    refund_requested_at = COALESCE(refund_requested_at, NOW()),
                    updated_at = NOW()
                WHERE id = %s
                """,
                (idempotency_key, order["id"]),
            )
            payment_id = str(order["payment_id"])
            amount_paise = int(order["amount_paise"])
            listing_id = str(order.get("listing_id") or "")

    try:
        refund = razorpay_request(
            "POST",
            f"/payments/{payment_id}/refund",
            {
                "amount": amount_paise,
                "notes": {
                    "purpose": "MINX automatic listing rejection refund",
                    "listing_id": listing_id,
                },
            },
            extra_headers={"X-Refund-Idempotency": idempotency_key},
        )
    except HTTPException as exc:
        # Keep a durable failure for the seller and admin. Retrying this record
        # reuses the same Razorpay idempotency key, preventing double refunds.
        with get_connection() as connection:
            connection.execute(
                """
                UPDATE listing_payment_orders
                SET refund_status = CASE WHEN refund_status = 'processed' THEN refund_status ELSE 'failed' END,
                    refund_error = %s,
                    updated_at = NOW()
                WHERE id::text = %s
                """,
                (str(exc.detail)[:1000], str(payment_order_id)),
            )
        return {"refund_status": "failed", "refund_id": None, "error": str(exc.detail)}

    provider_status = _refund_status_from_provider(refund.get("status"))
    refund_id = str(refund.get("id") or "") or None
    error_text = str(refund.get("error_reason") or refund.get("error_description") or "")[:1000] or None
    with get_connection() as connection:
        connection.execute(
            """
            UPDATE listing_payment_orders
            SET refund_status = CASE
                    WHEN refund_status IN ('processed', 'failed') THEN refund_status
                    ELSE %s
                END,
                refund_id = COALESCE(refund_id, %s),
                refund_error = CASE WHEN %s = 'failed' THEN %s ELSE NULL END,
                payment_status = CASE WHEN %s = 'processed' THEN 'refunded' ELSE payment_status END,
                refunded_at = CASE WHEN %s = 'processed' THEN COALESCE(refunded_at, NOW()) ELSE refunded_at END,
                updated_at = NOW()
            WHERE id::text = %s
            """,
            (
                provider_status,
                refund_id,
                provider_status,
                error_text,
                provider_status,
                provider_status,
                str(payment_order_id),
            ),
        )
    return {"refund_status": provider_status, "refund_id": refund_id}


@app.get("/")
def root():
    return {
        "name": "MINX Marketplace API",
        "status": "running",
        "docs": "/docs",
    }


@app.get("/api/health")
def health():
    try:
        with get_connection() as connection:
            connection.execute("SELECT 1")

        return {
            "status": "ok",
            "database": "connected",
            "storage_configured": True,
            "listing_fee_inr": str(LISTING_FEE_INR),
            "max_listing_images": MAX_LISTING_IMAGES,
        }

    except Exception as exc:
        print(f"Health check failed: {exc}")

        raise HTTPException(
            status_code=503,
            detail="Database connection failed.",
        ) from exc


@app.get("/api/categories")
def get_categories():
    try:
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT id, name
                FROM categories
                ORDER BY name ASC
                """
            ).fetchall()

        return {"items": rows}

    except Exception as exc:
        print(f"Category query failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Unable to load categories.",
        ) from exc


@app.get("/api/listings")
def get_listings(
    search: str | None = Query(default=None, max_length=120),
    category: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    conditions = ["l.status = 'active'"]
    params: list = []

    if search and search.strip():
        conditions.append(
            """
            (
                l.title ILIKE %s
                OR l.description ILIKE %s
                OR l.location ILIKE %s
                OR c.name ILIKE %s
            )
            """
        )

        search_term = f"%{search.strip()}%"
        params.extend([search_term] * 4)

    if category and category.strip():
        conditions.append("c.name ILIKE %s")
        params.append(category.strip())

    where_clause = " AND ".join(conditions)

    query = f"""
        SELECT
            l.id,
            l.title,
            l.description,
            l.category_id,
            c.name AS category,
            l.price,
            l.condition,
            l.location,
            l.created_at,
            (
                SELECT li.image_url
                FROM listing_images li
                WHERE li.listing_id = l.id
                ORDER BY li.display_order ASC, li.created_at ASC
                LIMIT 1
            ) AS image
        FROM listings l
        JOIN categories c ON c.id = l.category_id
        WHERE {where_clause}
        ORDER BY l.created_at DESC
        LIMIT %s OFFSET %s
    """

    try:
        with get_connection() as connection:
            rows = connection.execute(
                query,
                [*params, limit, offset],
            ).fetchall()

        items = [
            listing_response(
                row,
                row["category"],
                row.get("image") or "",
            )
            for row in rows
        ]

        return {
            "items": items,
            "limit": limit,
            "offset": offset,
            "count": len(items),
        }

    except Exception as exc:
        print(f"Listing query failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Unable to load listings.",
        ) from exc


@app.get("/api/listings/{listing_id}")
def get_listing_detail(listing_id: int):
    """Return one active listing with its ordered image gallery and public seller name."""
    if listing_id <= 0:
        raise HTTPException(status_code=422, detail="Invalid listing ID.")

    try:
        with get_connection() as connection:
            row = connection.execute(
                """
                SELECT
                    l.id,
                    l.title,
                    l.description,
                    l.category_id,
                    c.name AS category,
                    l.price,
                    l.condition,
                    l.location,
                    l.created_at,
                    l.seller_id,
                    COALESCE(NULLIF(p.full_name, ''), 'MINX Member') AS seller_name,
                    COALESCE(
                        (
                            SELECT json_agg(
                                json_build_object(
                                    'url', li.image_url,
                                    'display_order', li.display_order
                                )
                                ORDER BY li.display_order ASC, li.created_at ASC
                            )
                            FROM listing_images li
                            WHERE li.listing_id = l.id
                        ),
                        '[]'::json
                    ) AS images
                FROM listings l
                JOIN categories c ON c.id = l.category_id
                LEFT JOIN profiles p ON p.id = l.seller_id
                WHERE l.id = %s
                  AND l.status = 'active'
                LIMIT 1
                """,
                (listing_id,),
            ).fetchone()

        if not row:
            raise HTTPException(
                status_code=404,
                detail="This listing is no longer available.",
            )

        images = row.get("images") or []
        if isinstance(images, str):
            try:
                images = json.loads(images)
            except json.JSONDecodeError:
                images = []

        item = listing_response(
            row,
            row["category"],
            (images[0].get("url") if images and isinstance(images[0], dict) else "") or "",
        )
        item["images"] = images if isinstance(images, list) else []
        item["seller"] = {
            "id": str(row["seller_id"]) if row.get("seller_id") else None,
            "name": row.get("seller_name") or "MINX Member",
        }

        return {"item": item}

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Listing detail query failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to load this listing.",
        ) from exc


@app.post("/api/listings/{listing_id}/report", status_code=201)
def report_listing(
    listing_id: int,
    payload: ListingReportCreate,
    user: dict = Depends(get_current_user),
):
    """Record one report per signed-in member and listing for admin moderation."""
    if listing_id <= 0:
        raise HTTPException(status_code=422, detail="Invalid listing ID.")

    try:
        with get_connection() as connection:
            with connection.transaction():
                reporter_id = ensure_seller_profile(connection, user)
                listing = connection.execute(
                    """
                    SELECT id, seller_id
                    FROM listings
                    WHERE id = %s AND status = 'active'
                    FOR SHARE
                    """,
                    (listing_id,),
                ).fetchone()

                if not listing:
                    raise HTTPException(
                        status_code=404,
                        detail="This listing is no longer available.",
                    )

                if str(listing["seller_id"]) == reporter_id:
                    raise HTTPException(
                        status_code=409,
                        detail="You cannot report your own listing.",
                    )

                report = connection.execute(
                    """
                    INSERT INTO listing_reports (
                        listing_id, reporter_id, reason, details
                    )
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (listing_id, reporter_id) DO NOTHING
                    RETURNING id, status, created_at
                    """,
                    (
                        listing_id,
                        reporter_id,
                        payload.reason,
                        payload.details.strip(),
                    ),
                ).fetchone()

                if not report:
                    raise HTTPException(
                        status_code=409,
                        detail="You have already reported this listing.",
                    )

        return {
            "message": "Thank you. Your report has been sent to MINX for review.",
            "report": {
                "id": int(report["id"]),
                "listing_id": listing_id,
                "status": report["status"],
                "created_at": report["created_at"].isoformat() if report["created_at"] else None,
            },
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Listing report submission failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to submit this report. Please try again.",
        ) from exc


@app.post("/api/listings", status_code=410)
def legacy_create_listing():
    raise HTTPException(
        status_code=410,
        detail=(
            "Direct publishing is disabled. "
            "Use the paid listing checkout flow."
        ),
    )


@app.post("/api/listings/with-image", status_code=410)
async def legacy_create_listing_with_image():
    raise HTTPException(
        status_code=410,
        detail=(
            "Direct publishing is disabled. "
            "Use the paid listing checkout flow."
        ),
    )


@app.post("/api/listings/checkout", status_code=201)
async def create_listing_checkout(
    title: Annotated[str, Form(min_length=3, max_length=120)],
    category_id: Annotated[str, Form(min_length=1, max_length=100)],
    price: Annotated[
        Decimal,
        Form(gt=0, max_digits=12, decimal_places=2),
    ],
    condition: Annotated[
        Literal["New", "Like New", "Good", "Fair"],
        Form(),
    ],
    location: Annotated[str, Form(min_length=2, max_length=120)],
    description: Annotated[
        str,
        Form(min_length=10, max_length=2000),
    ],
    images: Annotated[list[UploadFile], File()],
    user: dict = Depends(get_current_user),
):
    require_razorpay_settings()

    if not 1 <= len(images) <= MAX_LISTING_IMAGES:
        raise HTTPException(
            status_code=422,
            detail="Upload between 1 and 20 product photos.",
        )

    try:
        with get_connection() as connection:
            with connection.transaction():
                ensure_seller_profile(connection, user)

                category = resolve_category(
                    connection,
                    category_id,
                )

                if not category:
                    raise HTTPException(
                        status_code=422,
                        detail="The selected category does not exist.",
                    )

        image_urls = upload_listing_images(images)

        receipt = f"minx_{uuid.uuid4().hex[:24]}"

        order = razorpay_request(
            "POST",
            "/orders",
            {
                "amount": LISTING_FEE_PAISE,
                "currency": "INR",
                "receipt": receipt,
                "notes": {
                    "purpose": "MINX listing fee",
                    "seller_auth_user_id": str(user["id"]),
                },
            },
        )

        order_id = order.get("id")

        if not order_id:
            raise HTTPException(
                status_code=502,
                detail="The payment provider did not return an order ID.",
            )

        listing_payload = {
            "title": title.strip(),
            "category_id": str(category["id"]),
            "price": str(price),
            "condition": condition,
            "location": location.strip(),
            "description": description.strip(),
        }

        with get_connection() as connection:
            connection.execute(
                """
                INSERT INTO listing_payment_orders (
                    seller_auth_user_id,
                    razorpay_order_id,
                    amount_paise,
                    listing_payload,
                    image_urls,
                    payment_status,
                    review_status
                )
                VALUES (
                    %s, %s, %s, %s::jsonb, %s::jsonb,
                    'created', 'payment_pending'
                )
                """,
                (
                    str(user["id"]),
                    order_id,
                    LISTING_FEE_PAISE,
                    json.dumps(listing_payload),
                    json.dumps(image_urls),
                ),
            )

        return {
            "message": (
                "Checkout created. Complete payment to submit "
                "your ad for review."
            ),
            "key_id": settings.razorpay_key_id,
            "order_id": order_id,
            "amount": LISTING_FEE_PAISE,
            "currency": "INR",
            "fee_inr": str(LISTING_FEE_INR),
        }

    except HTTPException:
        raise

    except Exception as exc:
        print(f"Listing checkout creation failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Unable to start listing checkout.",
        ) from exc

    finally:
        for image in images:
            try:
                await image.close()
            except Exception:
                pass


@app.post("/api/payments/verify", status_code=201)
def verify_listing_payment(
    payload: PaymentVerify,
    user: dict = Depends(get_current_user),
):
    _, key_secret = require_razorpay_settings()

    expected_signature = hmac.new(
        key_secret.encode("utf-8"),
        (
            f"{payload.razorpay_order_id}|"
            f"{payload.razorpay_payment_id}"
        ).encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_signature, payload.razorpay_signature):
        raise HTTPException(status_code=400, detail="Payment signature verification failed.")

    payment = razorpay_request("GET", f"/payments/{payload.razorpay_payment_id}")
    if payment.get("order_id") != payload.razorpay_order_id:
        raise HTTPException(status_code=400, detail="This payment does not belong to the checkout order.")

    try:
        with get_connection() as connection:
            with connection.transaction():
                order = connection.execute(
                    """
                    SELECT * FROM listing_payment_orders
                    WHERE razorpay_order_id = %s
                      AND seller_auth_user_id = %s
                    FOR UPDATE
                    """,
                    (payload.razorpay_order_id, str(user["id"])),
                ).fetchone()
                if not order:
                    raise HTTPException(status_code=404, detail="Payment order was not found for this account.")
                result = finalize_captured_listing_payment(connection, payment, order)

        return {
            "message": "Payment verified. Your advertisement is awaiting admin review.",
            **result,
            "fee_inr": str(LISTING_FEE_INR),
        }
    except HTTPException:
        raise
    except Exception as exc:
        print(f"Payment verification failed after provider confirmation: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Payment was captured but the advertisement could not be finalized. MINX will retry via payment webhook; contact support if it remains pending.",
        ) from exc


@app.post("/api/payments/webhook")
async def razorpay_payment_webhook(request: FastAPIRequest):
    """Verify Razorpay's raw-body signature and process payment/refund events once."""
    webhook_secret = settings.razorpay_webhook_secret
    if not webhook_secret:
        raise HTTPException(status_code=503, detail="Razorpay webhook is not configured.")

    raw_body = await request.body()
    supplied_signature = request.headers.get("X-Razorpay-Signature", "")
    event_id = request.headers.get("x-razorpay-event-id", "").strip()
    if not supplied_signature or not event_id:
        raise HTTPException(status_code=400, detail="Webhook signature or event ID is missing.")

    expected_signature = hmac.new(
        webhook_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(expected_signature, supplied_signature):
        raise HTTPException(status_code=400, detail="Invalid Razorpay webhook signature.")

    try:
        event = json.loads(raw_body.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid webhook JSON payload.") from exc

    event_type = str(event.get("event") or "")
    payload = event.get("payload") or {}

    try:
        with get_connection() as connection:
            with connection.transaction():
                inserted = connection.execute(
                    """
                    INSERT INTO razorpay_webhook_events (event_id, event_type)
                    VALUES (%s, %s)
                    ON CONFLICT (event_id) DO NOTHING
                    RETURNING event_id
                    """,
                    (event_id, event_type or "unknown"),
                ).fetchone()
                if not inserted:
                    return {"status": "duplicate", "event_id": event_id}

                if event_type == "payment.captured":
                    payment_entity = ((payload.get("payment") or {}).get("entity") or {})

                    # Buyer subscriptions and seller listing fees share Razorpay,
                    # but they are persisted separately and must never be mixed.
                    is_subscription = process_subscription_payment_captured(
                        connection,
                        payment_entity,
                    )
                    if not is_subscription:
                        payment_order = connection.execute(
                            """
                            SELECT * FROM listing_payment_orders
                            WHERE razorpay_order_id = %s
                            FOR UPDATE
                            """,
                            (str(payment_entity.get("order_id") or ""),),
                        ).fetchone()
                        if not payment_order:
                            raise HTTPException(status_code=404, detail="MINX checkout order was not found for this captured payment.")
                        finalize_captured_listing_payment(connection, payment_entity, payment_order)

                elif event_type == "payment.failed":
                    payment_entity = ((payload.get("payment") or {}).get("entity") or {})
                    is_subscription = mark_subscription_payment_failed(
                        connection,
                        payment_entity,
                    )
                    if not is_subscription:
                        failure = str(
                            payment_entity.get("error_description")
                            or payment_entity.get("error_reason")
                            or "Payment attempt failed. You can retry from Seller Payments."
                        )[:1000]
                        connection.execute(
                            """
                            UPDATE listing_payment_orders
                            SET failure_reason = %s, updated_at = NOW()
                            WHERE razorpay_order_id = %s
                              AND payment_status = 'created'
                            """,
                            (failure, str(payment_entity.get("order_id") or "")),
                        )

                elif event_type in ("refund.created", "refund.processed", "refund.failed"):
                    refund_entity = ((payload.get("refund") or {}).get("entity") or {})
                    payment_id = str(refund_entity.get("payment_id") or "")
                    refund_id = str(refund_entity.get("id") or "") or None
                    if payment_id:
                        if event_type == "refund.processed":
                            state = "processed"
                        elif event_type == "refund.failed":
                            state = "failed"
                        else:
                            state = "pending"
                        error_text = str(
                            refund_entity.get("error_description")
                            or refund_entity.get("error_reason")
                            or ""
                        )[:1000] or None
                        connection.execute(
                            """
                            UPDATE listing_payment_orders
                            SET refund_status = CASE WHEN refund_status = 'processed' THEN 'processed' WHEN refund_status = 'failed' AND %s = 'pending' THEN 'failed' ELSE %s END,
                                refund_id = COALESCE(refund_id, %s),
                                refund_error = CASE WHEN %s = 'failed' THEN %s ELSE NULL END,
                                payment_status = CASE WHEN %s = 'processed' THEN 'refunded' ELSE payment_status END,
                                refunded_at = CASE WHEN %s = 'processed' THEN COALESCE(refunded_at, NOW()) ELSE refunded_at END,
                                updated_at = NOW()
                            WHERE payment_id = %s
                            """,
                            (state, state, refund_id, state, error_text, state, state, payment_id),
                        )

                connection.execute(
                    "UPDATE razorpay_webhook_events SET processed_at = NOW() WHERE event_id = %s",
                    (event_id,),
                )

        return {"status": "processed", "event": event_type, "event_id": event_id}

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Razorpay webhook processing failed for event {event_id}: {exc}")
        raise HTTPException(status_code=500, detail="Webhook processing failed; Razorpay may retry delivery.") from exc


@app.get("/api/my/payment-orders")
def get_my_payment_orders(user: dict = Depends(get_current_user)):
    """Return payment and refund statuses for the authenticated seller only."""
    try:
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT
                    id,
                    razorpay_order_id,
                    amount_paise,
                    listing_id,
                    listing_payload->>'title' AS listing_title,
                    payment_status,
                    review_status,
                    failure_reason,
                    refund_status,
                    refund_id,
                    refund_error,
                    created_at,
                    updated_at,
                    refunded_at
                FROM listing_payment_orders
                WHERE seller_auth_user_id = %s
                ORDER BY created_at DESC
                LIMIT 200
                """,
                (str(user["id"]),),
            ).fetchall()

        return {
            "items": [
                {
                    **row,
                    "id": str(row["id"]),
                    "amount_inr": round(int(row["amount_paise"]) / 100, 2),
                    "created_at": row["created_at"].isoformat() if row.get("created_at") else None,
                    "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
                    "refunded_at": row["refunded_at"].isoformat() if row.get("refunded_at") else None,
                }
                for row in rows
            ],
            "count": len(rows),
        }
    except Exception as exc:
        print(f"Seller payment history query failed: {exc}")
        raise HTTPException(status_code=500, detail="Unable to load your payment history.") from exc


@app.post("/api/my/payment-orders/{payment_order_id}/resume")
def resume_listing_payment(
    payment_order_id: str,
    user: dict = Depends(get_current_user),
):
    """Resume an unpaid Razorpay order or recover a captured payment after a closed browser."""
    try:
        with get_connection() as connection:
            order = connection.execute(
                """
                SELECT * FROM listing_payment_orders
                WHERE id::text = %s AND seller_auth_user_id = %s
                """,
                (payment_order_id, str(user["id"])),
            ).fetchone()
        if not order:
            raise HTTPException(status_code=404, detail="Payment order was not found for this account.")
        if order.get("listing_id") and order.get("payment_status") == "paid":
            return {"status": "pending_review", "listing_id": str(order["listing_id"]), "message": "Your advertisement is already submitted for review."}
        if order.get("payment_status") not in ("created", "failed"):
            raise HTTPException(status_code=409, detail="This payment order cannot be resumed.")

        provider_order = razorpay_request("GET", f"/orders/{order['razorpay_order_id']}")
        if provider_order.get("status") == "paid":
            payments_result = razorpay_request("GET", f"/orders/{order['razorpay_order_id']}/payments")
            payment_items = payments_result.get("items") or []
            captured = next((item for item in payment_items if item.get("status") == "captured"), None)
            if captured:
                with get_connection() as connection:
                    with connection.transaction():
                        result = finalize_captured_listing_payment(connection, captured, order)
                return {"status": "pending_review", **result, "message": "Captured payment recovered and advertisement submitted for review."}
            raise HTTPException(status_code=409, detail="Razorpay marks this order paid, but its captured payment is not yet available. Refresh shortly.")

        if provider_order.get("status") not in ("created", "attempted"):
            raise HTTPException(status_code=409, detail="This Razorpay checkout is no longer available. Please contact MINX support.")

        with get_connection() as connection:
            connection.execute(
                """
                UPDATE listing_payment_orders
                SET payment_status = 'created', failure_reason = NULL, updated_at = NOW()
                WHERE id::text = %s AND seller_auth_user_id = %s
                """,
                (payment_order_id, str(user["id"])),
            )
        return {
            "status": "checkout_ready",
            "key_id": settings.razorpay_key_id,
            "order_id": str(order["razorpay_order_id"]),
            "amount": int(order["amount_paise"]),
            "currency": "INR",
            "fee_inr": str(LISTING_FEE_INR),
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Seller payment resume failed: {exc}")
        raise HTTPException(status_code=500, detail="Unable to resume this payment.") from exc


@app.post("/api/admin/listings/{listing_id}/refund/retry")
def retry_listing_refund(
    listing_id: str,
    user: dict = Depends(get_current_user),
):
    """Admin recovery endpoint for a rejected ad whose refund needs retry/reconciliation."""
    require_admin(user)
    try:
        with get_connection() as connection:
            order = connection.execute(
                "SELECT id FROM listing_payment_orders WHERE listing_id = %s",
                (str(listing_id),),
            ).fetchone()
        if not order:
            raise HTTPException(status_code=404, detail="Payment record for this listing was not found.")
        result = initiate_listing_refund(str(order["id"]))
        return {"listing_id": str(listing_id), **result}
    except HTTPException:
        raise
    except Exception as exc:
        print(f"Admin refund retry failed: {exc}")
        raise HTTPException(status_code=500, detail="Unable to retry this refund.") from exc



def require_admin(user: dict) -> None:
    allowed_ids = {
        item.strip()
        for item in settings.admin_user_ids.split(",")
        if item.strip()
    }

    if not allowed_ids or str(user.get("id")) not in allowed_ids:
        raise HTTPException(
            status_code=403,
            detail="Admin access is required.",
        )


@app.get("/api/admin/listing-reports")
def get_listing_reports(
    user: dict = Depends(get_current_user),
):
    """List listing reports for admins only."""
    require_admin(user)

    try:
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT
                    r.id,
                    r.listing_id,
                    l.title AS listing_title,
                    r.reporter_id,
                    COALESCE(NULLIF(p.full_name, ''), 'MINX Member') AS reporter_name,
                    r.reason,
                    r.details,
                    r.status,
                    r.created_at
                FROM listing_reports r
                JOIN listings l ON l.id = r.listing_id
                LEFT JOIN profiles p ON p.id = r.reporter_id
                ORDER BY r.created_at DESC
                LIMIT 300
                """
            ).fetchall()

        return {
            "items": [
                {
                    **row,
                    "id": int(row["id"]),
                    "listing_id": int(row["listing_id"]),
                    "reporter_id": str(row["reporter_id"]),
                    "created_at": row["created_at"].isoformat() if row["created_at"] else None,
                }
                for row in rows
            ],
            "count": len(rows),
        }

    except Exception as exc:
        print(f"Admin listing reports query failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to load listing reports.",
        ) from exc


@app.patch("/api/admin/listing-reports/{report_id}")
def update_listing_report(
    report_id: int,
    payload: ListingReportDecision,
    user: dict = Depends(get_current_user),
):
    """Update the moderation status of a listing report."""
    require_admin(user)
    if report_id <= 0:
        raise HTTPException(status_code=422, detail="Invalid report ID.")

    try:
        with get_connection() as connection:
            report = connection.execute(
                """
                UPDATE listing_reports
                SET status = %s, updated_at = NOW()
                WHERE id = %s
                RETURNING id, listing_id, status, updated_at
                """,
                (payload.status, report_id),
            ).fetchone()

        if not report:
            raise HTTPException(status_code=404, detail="Listing report not found.")

        return {
            "report": {
                "id": int(report["id"]),
                "listing_id": int(report["listing_id"]),
                "status": report["status"],
                "updated_at": report["updated_at"].isoformat() if report["updated_at"] else None,
            }
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Admin listing report update failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to update this listing report.",
        ) from exc


@app.get("/api/admin/refunds")
def get_admin_refunds(user: dict = Depends(get_current_user)):
    """List rejected listing-fee refunds so admins can reconcile provider failures."""
    require_admin(user)
    try:
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT
                    po.id,
                    po.listing_id,
                    po.listing_payload->>'title' AS listing_title,
                    po.payment_id,
                    po.refund_id,
                    po.amount_paise,
                    po.payment_status,
                    po.refund_status,
                    po.refund_error,
                    po.refund_requested_at,
                    po.refunded_at,
                    po.updated_at
                FROM listing_payment_orders po
                WHERE po.review_status = 'rejected'
                ORDER BY
                    CASE po.refund_status
                        WHEN 'failed' THEN 0
                        WHEN 'processing' THEN 1
                        WHEN 'pending' THEN 2
                        WHEN 'processed' THEN 3
                        ELSE 4
                    END,
                    po.updated_at DESC
                LIMIT 300
                """
            ).fetchall()
        return {
            "items": [
                {
                    **row,
                    "id": str(row["id"]),
                    "listing_id": str(row["listing_id"]) if row.get("listing_id") is not None else None,
                    "amount_inr": round(int(row["amount_paise"]) / 100, 2),
                    "refund_requested_at": row["refund_requested_at"].isoformat() if row.get("refund_requested_at") else None,
                    "refunded_at": row["refunded_at"].isoformat() if row.get("refunded_at") else None,
                    "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
                }
                for row in rows
            ],
            "count": len(rows),
        }
    except Exception as exc:
        print(f"Admin refund queue query failed: {exc}")
        raise HTTPException(status_code=500, detail="Unable to load rejected-ad refunds.") from exc


@app.get("/api/admin/listings/pending")
def get_pending_listings(
    user: dict = Depends(get_current_user),
):
    require_admin(user)

    try:
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT
                    l.id,
                    l.title,
                    l.description,
                    l.category_id,
                    c.name AS category,
                    l.price,
                    l.condition,
                    l.location,
                    l.created_at,
                    l.seller_id,
                    p.full_name AS seller_name,
                    (
                        SELECT json_agg(
                            json_build_object(
                                'url', li.image_url,
                                'display_order', li.display_order
                            )
                            ORDER BY li.display_order
                        )
                        FROM listing_images li
                        WHERE li.listing_id = l.id
                    ) AS images
                FROM listings l
                JOIN categories c ON c.id = l.category_id
                LEFT JOIN profiles p ON p.id = l.seller_id
                WHERE l.status = 'pending_review'
                ORDER BY l.created_at ASC
                LIMIT 200
                """
            ).fetchall()

        return {
            "items": rows,
            "count": len(rows),
        }

    except Exception as exc:
        print(f"Admin pending-listings query failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Unable to load pending advertisements.",
        ) from exc


@app.post("/api/admin/listings/{listing_id}/approve")
def approve_listing(
    listing_id: str,
    user: dict = Depends(get_current_user),
):
    require_admin(user)

    try:
        with get_connection() as connection:
            with connection.transaction():
                listing = connection.execute(
                    """
                    UPDATE listings
                    SET status = 'active'
                    WHERE id::text = %s
                      AND status = 'pending_review'
                    RETURNING id, title
                    """,
                    (listing_id,),
                ).fetchone()

                if not listing:
                    raise HTTPException(
                        status_code=404,
                        detail="Pending advertisement not found.",
                    )

                connection.execute(
                    """
                    UPDATE listing_payment_orders
                    SET
                        review_status = 'approved',
                        updated_at = NOW()
                    WHERE listing_id = %s
                    """,
                    (str(listing["id"]),),
                )

        return {
            "message": "Advertisement approved and published.",
            "item": {
                "id": str(listing["id"]),
                "title": listing["title"],
                "status": "active",
            },
        }

    except HTTPException:
        raise

    except Exception as exc:
        print(f"Admin approval failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Unable to approve advertisement.",
        ) from exc


@app.post("/api/admin/listings/{listing_id}/reject")
def reject_listing(
    listing_id: str,
    payload: AdminDecision,
    user: dict = Depends(get_current_user),
):
    require_admin(user)
    reason = payload.reason.strip() or "This advertisement did not meet MINX listing requirements."

    try:
        with get_connection() as connection:
            with connection.transaction():
                listing = connection.execute(
                    """
                    UPDATE listings
                    SET status = 'rejected'
                    WHERE id::text = %s AND status = 'pending_review'
                    RETURNING id, title
                    """,
                    (listing_id,),
                ).fetchone()
                if not listing:
                    raise HTTPException(status_code=404, detail="Pending advertisement not found.")

                payment_order = connection.execute(
                    """
                    SELECT id, payment_status, refund_status
                    FROM listing_payment_orders
                    WHERE listing_id = %s
                    FOR UPDATE
                    """,
                    (str(listing["id"]),),
                ).fetchone()

                if payment_order:
                    stable_refund_key = "minx_refund_" + str(payment_order["id"]).replace("-", "")
                    connection.execute(
                        """
                        UPDATE listing_payment_orders
                        SET review_status = 'rejected',
                            rejection_reason = %s,
                            refund_status = CASE WHEN refund_status = 'processed' THEN 'processed' ELSE 'pending' END,
                            refund_idempotency_key = COALESCE(refund_idempotency_key, %s),
                            updated_at = NOW()
                        WHERE id = %s
                        """,
                        (reason, stable_refund_key, payment_order["id"]),
                    )

        refund_result = {"refund_status": "not_applicable", "refund_id": None}
        if payment_order:
            refund_result = initiate_listing_refund(str(payment_order["id"]))

        if refund_result.get("refund_status") == "processed":
            message = "Advertisement rejected. The ₹79 listing fee has been refunded."
        elif refund_result.get("refund_status") == "pending":
            message = "Advertisement rejected. The ₹79 refund has been initiated and is processing."
        else:
            message = "Advertisement rejected. The automatic ₹79 refund needs MINX admin attention; the seller can see its status in Payment History."

        return {
            "message": message,
            "item": {
                "id": str(listing["id"]),
                "title": listing["title"],
                "status": "rejected",
                "reason": reason,
                **refund_result,
            },
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Admin rejection/refund processing failed: {exc}")
        raise HTTPException(status_code=500, detail="Unable to reject advertisement and initiate its refund.") from exc


@app.get("/api/my/profile")
def get_my_profile(user: dict = Depends(get_current_user)):
    """Return the signed-in user's MINX profile and basic account details."""
    try:
        with get_connection() as connection:
            profile_id = ensure_seller_profile(connection, user)
            profile = connection.execute(
                """
                SELECT id, full_name
                FROM profiles
                WHERE id = %s
                """,
                (profile_id,),
            ).fetchone()

        if not profile:
            raise HTTPException(
                status_code=404,
                detail="MINX profile not found for this account.",
            )

        metadata = user.get("user_metadata") or {}
        return {
            "profile": {
                "id": str(profile["id"]),
                "full_name": profile["full_name"],
                "phone": str(
                    metadata.get("phone")
                    or metadata.get("phone_number")
                    or ""
                ),
                "email": user.get("email") or "",
            }
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"MINX profile query failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to load your MINX profile.",
        ) from exc


@app.patch("/api/my/profile")
def update_my_profile(
    payload: ProfileUpdate,
    user: dict = Depends(get_current_user),
):
    """Update the authenticated user's public MINX display name."""
    full_name = payload.full_name.strip()
    if len(full_name) < 2:
        raise HTTPException(
            status_code=422,
            detail="Full name must contain at least 2 characters.",
        )

    try:
        with get_connection() as connection:
            with connection.transaction():
                profile_id = ensure_seller_profile(connection, user)
                profile = connection.execute(
                    """
                    UPDATE profiles
                    SET full_name = %s
                    WHERE id = %s
                    RETURNING id, full_name
                    """,
                    (full_name[:120], profile_id),
                ).fetchone()

        if not profile:
            raise HTTPException(
                status_code=404,
                detail="MINX profile not found for this account.",
            )

        return {
            "message": "Your MINX profile has been updated.",
            "profile": {
                "id": str(profile["id"]),
                "full_name": profile["full_name"],
            },
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"MINX profile update failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to update your MINX profile.",
        ) from exc


@app.get("/api/my/saved-items")
def get_my_saved_items(user: dict = Depends(get_current_user)):
    """List active marketplace listings saved by the authenticated account."""
    try:
        user_id = str(uuid.UUID(str(user.get("id"))))
        with get_connection() as connection:
            rows = connection.execute(
                """
                SELECT
                    l.id,
                    l.title,
                    l.description,
                    l.category_id,
                    c.name AS category,
                    l.price,
                    l.condition,
                    l.location,
                    l.created_at,
                    s.created_at AS saved_at,
                    (
                        SELECT li.image_url
                        FROM listing_images li
                        WHERE li.listing_id = l.id
                        ORDER BY li.display_order ASC, li.created_at ASC
                        LIMIT 1
                    ) AS image
                FROM minx_saved_listings s
                JOIN listings l ON l.id = s.listing_id
                JOIN categories c ON c.id = l.category_id
                WHERE s.user_id = %s
                  AND l.status = 'active'
                ORDER BY s.created_at DESC
                LIMIT 500
                """,
                (user_id,),
            ).fetchall()

        items = []
        for row in rows:
            item = listing_response(
                row,
                row["category"],
                row.get("image") or "",
            )
            item["saved_at"] = (
                row["saved_at"].isoformat() if row.get("saved_at") else None
            )
            items.append(item)

        return {"items": items, "count": len(items)}

    except HTTPException:
        raise
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=401,
            detail="The authenticated account ID is invalid.",
        ) from exc
    except Exception as exc:
        print(f"MINX saved items query failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to load your saved items.",
        ) from exc


@app.post("/api/my/saved-items", status_code=201)
def save_my_item(
    payload: SavedItemCreate,
    user: dict = Depends(get_current_user),
):
    """Save an active listing for the authenticated account."""
    try:
        user_id = str(uuid.UUID(str(user.get("id"))))
        with get_connection() as connection:
            with connection.transaction():
                listing = connection.execute(
                    """
                    SELECT id
                    FROM listings
                    WHERE id = %s
                      AND status = 'active'
                    """,
                    (payload.listing_id,),
                ).fetchone()

                if not listing:
                    raise HTTPException(
                        status_code=404,
                        detail="This active listing could not be found.",
                    )

                connection.execute(
                    """
                    INSERT INTO minx_saved_listings (user_id, listing_id)
                    VALUES (%s, %s)
                    ON CONFLICT (user_id, listing_id) DO NOTHING
                    """,
                    (user_id, payload.listing_id),
                )

        return {
            "message": "Item saved to your MINX account.",
            "listing_id": payload.listing_id,
            "saved": True,
        }

    except HTTPException:
        raise
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=401,
            detail="The authenticated account ID is invalid.",
        ) from exc
    except Exception as exc:
        print(f"MINX saved item insert failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to save this item.",
        ) from exc


@app.delete("/api/my/saved-items/{listing_id}")
def remove_my_saved_item(
    listing_id: int,
    user: dict = Depends(get_current_user),
):
    """Remove one saved listing without affecting another account's wishlist."""
    if listing_id <= 0:
        raise HTTPException(status_code=422, detail="Invalid listing ID.")

    try:
        user_id = str(uuid.UUID(str(user.get("id"))))
        with get_connection() as connection:
            connection.execute(
                """
                DELETE FROM minx_saved_listings
                WHERE user_id = %s
                  AND listing_id = %s
                """,
                (user_id, listing_id),
            )

        return {
            "message": "Item removed from your saved items.",
            "listing_id": listing_id,
            "saved": False,
        }

    except HTTPException:
        raise
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=401,
            detail="The authenticated account ID is invalid.",
        ) from exc
    except Exception as exc:
        print(f"MINX saved item delete failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to remove this saved item.",
        ) from exc


@app.get("/api/my/listings")
def get_my_listings(
    user: dict = Depends(get_current_user),
):
    try:
        with get_connection() as connection:
            seller_id = ensure_seller_profile(
                connection,
                user,
            )

            rows = connection.execute(
                """
                SELECT
                    l.id,
                    l.title,
                    l.description,
                    l.category_id,
                    c.name AS category,
                    l.price,
                    l.condition,
                    l.location,
                    l.status,
                    l.created_at,
                    (
                        SELECT json_agg(
                            json_build_object(
                                'url', li.image_url,
                                'display_order', li.display_order
                            )
                            ORDER BY li.display_order
                        )
                        FROM listing_images li
                        WHERE li.listing_id = l.id
                    ) AS images,
                    po.payment_status,
                    po.review_status,
                    po.rejection_reason,
                    po.refund_status,
                    po.refund_id,
                    po.refund_error,
                    po.refunded_at
                FROM listings l
                JOIN categories c ON c.id = l.category_id
                LEFT JOIN listing_payment_orders po
                    ON po.listing_id = l.id::text
                WHERE l.seller_id = %s
                ORDER BY l.created_at DESC
                LIMIT 200
                """,
                (seller_id,),
            ).fetchall()

        return {
            "items": rows,
            "count": len(rows),
        }

    except Exception as exc:
        print(f"Seller listings query failed: {exc}")

        raise HTTPException(
            status_code=500,
            detail="Unable to load your advertisements.",
        ) from exc
        # ============================================================
# MINX SELLER LISTING MANAGEMENT
# ============================================================

class SellerListingUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    title: str = Field(min_length=3, max_length=120)
    price: Decimal = Field(gt=0, max_digits=12, decimal_places=2)
    condition: Literal["New", "Like New", "Good", "Fair"]
    location: str = Field(min_length=2, max_length=120)
    description: str = Field(min_length=10, max_length=2000)


@app.patch("/api/my/listings/{listing_id}")
def update_my_listing(
    listing_id: str,
    payload: SellerListingUpdate,
    user: dict = Depends(get_current_user),
):
    listing_uuid = str(listing_id).strip()
    if not listing_uuid or len(listing_uuid) > 100:
        raise HTTPException(
            status_code=400,
            detail="Invalid listing ID.",
        )

    try:
        with get_connection() as connection:
            with connection.transaction():
                seller_id = ensure_seller_profile(connection, user)

                listing = connection.execute(
                    """
                    SELECT id, status
                    FROM listings
                    WHERE id::text = %s
                      AND seller_id = %s
                    FOR UPDATE
                    """,
                    (listing_uuid, seller_id),
                ).fetchone()

                if not listing:
                    raise HTTPException(
                        status_code=404,
                        detail="Listing not found in your account.",
                    )

                if listing["status"] != "active":
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "Only active listings can be edited. "
                            "Pending or rejected listings cannot be changed."
                        ),
                    )

                updated = connection.execute(
                    """
                    UPDATE listings
                    SET
                        title = %s,
                        price = %s,
                        condition = %s,
                        location = %s,
                        description = %s,
                        status = 'pending_review'
                    WHERE id::text = %s
                      AND seller_id = %s
                    RETURNING id, title, price, status
                    """,
                    (
                        payload.title,
                        payload.price,
                        payload.condition,
                        payload.location,
                        payload.description,
                        listing_uuid,
                        seller_id,
                    ),
                ).fetchone()

                connection.execute(
                    """
                    UPDATE listing_payment_orders
                    SET
                        review_status = 'pending_review',
                        rejection_reason = NULL,
                        updated_at = NOW()
                    WHERE listing_id = %s
                    """,
                    (listing_uuid,),
                )

        return {
            "message": (
                "Listing updated and sent for admin review. "
                "It will be published again after approval."
            ),
            "item": {
                "id": str(updated["id"]),
                "title": updated["title"],
                "price": float(updated["price"]),
                "status": updated["status"],
            },
        }

    except HTTPException:
        raise

    except Exception as exc:
        print(f"Seller listing update failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to update your listing.",
        ) from exc


@app.delete("/api/my/listings/{listing_id}")
def delete_my_listing(
    listing_id: str,
    user: dict = Depends(get_current_user),
):
    listing_uuid = str(listing_id).strip()
    if not listing_uuid or len(listing_uuid) > 100:
        raise HTTPException(
            status_code=400,
            detail="Invalid listing ID.",
        )

    try:
        with get_connection() as connection:
            with connection.transaction():
                seller_id = ensure_seller_profile(connection, user)

                listing = connection.execute(
                    """
                    SELECT id, status
                    FROM listings
                    WHERE id::text = %s
                      AND seller_id = %s
                    FOR UPDATE
                    """,
                    (listing_uuid, seller_id),
                ).fetchone()

                if not listing:
                    raise HTTPException(
                        status_code=404,
                        detail="Listing not found in your account.",
                    )

                if listing["status"] == "pending_review":
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            "This listing is awaiting admin review. "
                            "Contact support if it must be withdrawn."
                        ),
                    )

                if listing["status"] == "removed":
                    return {
                        "message": "This listing is already deleted."
                    }

                connection.execute(
                    """
                    UPDATE listings
                    SET status = 'removed'
                    WHERE id::text = %s
                      AND seller_id = %s
                    """,
                    (listing_uuid, seller_id),
                )

        return {
            "message": (
                "Listing removed from the marketplace. "
                "Its payment history has been preserved."
            ),
            "listing_id": listing_uuid,
            "status": "deleted",
        }

    except HTTPException:
        raise

    except Exception as exc:
        print(f"Seller listing deletion failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to delete your listing.",
        ) from exc
        # ============================================================
# MINX BUYER–SELLER CHAT API
# ============================================================

class ConversationCreate(BaseModel):
    listing_id: int = Field(gt=0)


class MessageCreate(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


def get_profile_id(connection, user: dict) -> str:
    """Resolve the authenticated Supabase user to a MINX profile."""
    return ensure_seller_profile(connection, user)


# Buyer subscription endpoints use the same verified auth, database connection,
# and Razorpay client as the existing marketplace API.
register_buyer_subscription_routes(
    app,
    get_connection=get_connection,
    get_current_user=get_current_user,
    get_profile_id=get_profile_id,
    require_razorpay_settings=require_razorpay_settings,
    razorpay_request=razorpay_request,
    settings=settings,
)


def require_conversation_participant(
    connection,
    conversation_id: str,
    profile_id: str,
):
    """Only the conversation's buyer or seller can access it."""
    try:
        conversation_uuid = str(uuid.UUID(conversation_id))
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=400,
            detail="Invalid conversation ID.",
        ) from exc

    conversation = connection.execute(
        """
        SELECT
            id,
            listing_id,
            buyer_id,
            seller_id,
            created_at,
            updated_at
        FROM conversations
        WHERE id = %s
          AND (buyer_id = %s OR seller_id = %s)
        """,
        (conversation_uuid, profile_id, profile_id),
    ).fetchone()

    if not conversation:
        raise HTTPException(
            status_code=404,
            detail="Conversation not found.",
        )

    return conversation


@app.post("/api/conversations", status_code=201)
def create_or_get_conversation(
    payload: ConversationCreate,
    user: dict = Depends(get_current_user),
):
    """Start or retrieve a conversation about an active listing."""
    try:
        with get_connection() as connection:
            with connection.transaction():
                profile_id = get_profile_id(connection, user)

                listing = connection.execute(
                    """
                    SELECT id, seller_id, title, status
                    FROM listings
                    WHERE id = %s
                    """,
                    (payload.listing_id,),
                ).fetchone()

                if not listing or listing["status"] != "active":
                    raise HTTPException(
                        status_code=404,
                        detail="Active listing not found.",
                    )

                seller_id = str(listing["seller_id"])

                if seller_id == profile_id:
                    raise HTTPException(
                        status_code=409,
                        detail="You cannot message yourself about your own listing.",
                    )

                conversation = connection.execute(
                    """
                    SELECT id, listing_id, buyer_id, seller_id,
                           created_at, updated_at
                    FROM conversations
                    WHERE listing_id = %s
                      AND buyer_id = %s
                      AND seller_id = %s
                    LIMIT 1
                    """,
                    (listing["id"], profile_id, seller_id),
                ).fetchone()

                if not conversation:
                    conversation = connection.execute(
                        """
                        INSERT INTO conversations (
                            listing_id,
                            buyer_id,
                            seller_id
                        )
                        VALUES (%s, %s, %s)
                        RETURNING id, listing_id, buyer_id, seller_id,
                                  created_at, updated_at
                        """,
                        (listing["id"], profile_id, seller_id),
                    ).fetchone()

        return {
            "conversation": {
                **conversation,
                "id": str(conversation["id"]),
                "listing_id": str(conversation["listing_id"]),
                "buyer_id": str(conversation["buyer_id"]),
                "seller_id": str(conversation["seller_id"]),
                "listing_title": listing["title"],
            }
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Create conversation failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to start the conversation.",
        ) from exc


@app.get("/api/conversations")
def list_my_conversations(
    user: dict = Depends(get_current_user),
):
    """List conversations belonging to the signed-in buyer or seller."""
    try:
        with get_connection() as connection:
            profile_id = get_profile_id(connection, user)

            rows = connection.execute(
                """
                SELECT
                    c.id,
                    c.listing_id,
                    c.buyer_id,
                    c.seller_id,
                    c.created_at,
                    c.updated_at,
                    l.title AS listing_title,
                    l.price AS listing_price,
                    CASE
                        WHEN c.buyer_id = %s THEN 'buyer'
                        ELSE 'seller'
                    END AS my_role,
                    p.full_name AS other_party_name,
                    (
                        SELECT m.body
                        FROM messages m
                        WHERE m.conversation_id = c.id
                        ORDER BY m.created_at DESC, m.id DESC
                        LIMIT 1
                    ) AS last_message,
                    (
                        SELECT m.created_at
                        FROM messages m
                        WHERE m.conversation_id = c.id
                        ORDER BY m.created_at DESC, m.id DESC
                        LIMIT 1
                    ) AS last_message_at,
                    (
                        SELECT m.sender_id
                        FROM messages m
                        WHERE m.conversation_id = c.id
                        ORDER BY m.created_at DESC, m.id DESC
                        LIMIT 1
                    ) AS last_message_sender_id,
                    (
                        SELECT COUNT(*)::int
                        FROM messages m
                        WHERE m.conversation_id = c.id
                          AND m.sender_id <> %s
                          AND m.created_at > CASE
                              WHEN c.buyer_id = %s THEN c.buyer_last_read_at
                              ELSE c.seller_last_read_at
                          END
                    ) AS unread_count
                FROM conversations c
                JOIN listings l ON l.id = c.listing_id
                LEFT JOIN profiles p
                  ON p.id = CASE
                      WHEN c.buyer_id = %s THEN c.seller_id
                      ELSE c.buyer_id
                  END
                WHERE c.buyer_id = %s OR c.seller_id = %s
                ORDER BY c.updated_at DESC
                LIMIT 100
                """,
                (
                    profile_id,
                    profile_id,
                    profile_id,
                    profile_id,
                    profile_id,
                    profile_id,
                ),
            ).fetchall()

        return {
            "items": [
                {
                    **{
                        key: value
                        for key, value in row.items()
                        if key != "last_message_sender_id"
                    },
                    "id": str(row["id"]),
                    "listing_id": str(row["listing_id"]),
                    "buyer_id": str(row["buyer_id"]),
                    "seller_id": str(row["seller_id"]),
                    "listing_price": (
                        float(row["listing_price"])
                        if row["listing_price"] is not None
                        else None
                    ),
                    "unread_count": int(row["unread_count"] or 0),
                    "last_message_is_mine": (
                        str(row["last_message_sender_id"]) == profile_id
                        if row["last_message_sender_id"] is not None
                        else False
                    ),
                    "created_at": (
                        row["created_at"].isoformat()
                        if row["created_at"]
                        else None
                    ),
                    "updated_at": (
                        row["updated_at"].isoformat()
                        if row["updated_at"]
                        else None
                    ),
                    "last_message_at": (
                        row["last_message_at"].isoformat()
                        if row["last_message_at"]
                        else None
                    ),
                }
                for row in rows
            ],
            "count": len(rows),
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Conversation list failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to load conversations.",
        ) from exc


@app.get("/api/conversations/{conversation_id}/messages")
def get_conversation_messages(
    conversation_id: str,
    limit: int = Query(default=50, ge=1, le=100),
    before: str | None = Query(default=None, max_length=100),
    user: dict = Depends(get_current_user),
):
    """Read messages only if the signed-in user is a participant."""
    try:
        with get_connection() as connection:
            profile_id = get_profile_id(connection, user)

            conversation = require_conversation_participant(
                connection,
                conversation_id,
                profile_id,
            )

            # Opening a conversation marks incoming messages as read for
            # the authenticated participant. The column name is selected only
            # from this server-side role check, never from request input.
            read_column = (
                "buyer_last_read_at"
                if str(conversation["buyer_id"]) == profile_id
                else "seller_last_read_at"
            )
            connection.execute(
                f"UPDATE conversations SET {read_column} = NOW() WHERE id = %s",
                (str(conversation["id"]),),
            )

            query = """
                SELECT id, conversation_id, sender_id, body, created_at
                FROM messages
                WHERE conversation_id = %s
            """
            params: list = [str(conversation["id"])]

            if before:
                try:
                    before_uuid = str(uuid.UUID(before))
                except (ValueError, TypeError, AttributeError) as exc:
                    raise HTTPException(
                        status_code=400,
                        detail="Invalid message cursor.",
                    ) from exc

                query += " AND created_at < (SELECT created_at FROM messages WHERE id = %s)"
                params.append(before_uuid)

            query += " ORDER BY created_at DESC LIMIT %s"
            params.append(limit)

            rows = connection.execute(query, params).fetchall()

        rows.reverse()

        return {
            "items": [
                {
                    **row,
                    "id": str(row["id"]),
                    "conversation_id": str(row["conversation_id"]),
                    "sender_id": str(row["sender_id"]),
                    "created_at": (
                        row["created_at"].isoformat()
                        if row["created_at"]
                        else None
                    ),
                    "is_mine": str(row["sender_id"]) == profile_id,
                }
                for row in rows
            ],
            "count": len(rows),
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Conversation messages query failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to load conversation messages.",
        ) from exc


@app.post("/api/conversations/{conversation_id}/messages", status_code=201)
def send_conversation_message(
    conversation_id: str,
    payload: MessageCreate,
    user: dict = Depends(get_current_user),
):
    """Send a message as the authenticated conversation participant."""
    body = payload.body.strip()

    if not body:
        raise HTTPException(
            status_code=422,
            detail="Message cannot be empty.",
        )

    try:
        with get_connection() as connection:
            with connection.transaction():
                profile_id = get_profile_id(connection, user)

                conversation = require_conversation_participant(
                    connection,
                    conversation_id,
                    profile_id,
                )

                quota = consume_buyer_message_quota(
                    connection,
                    conversation,
                    profile_id,
                )

                message = connection.execute(
                    """
                    INSERT INTO messages (
                        conversation_id,
                        sender_id,
                        body
                    )
                    VALUES (%s, %s, %s)
                    RETURNING id, conversation_id, sender_id, body, created_at
                    """,
                    (
                        str(conversation["id"]),
                        profile_id,
                        body,
                    ),
                ).fetchone()

                connection.execute(
                    """
                    UPDATE conversations
                    SET updated_at = NOW()
                    WHERE id = %s
                    """,
                    (str(conversation["id"]),),
                )

        return {
            "message": {
                **message,
                "id": str(message["id"]),
                "conversation_id": str(message["conversation_id"]),
                "sender_id": str(message["sender_id"]),
                "created_at": (
                    message["created_at"].isoformat()
                    if message["created_at"]
                    else None
                ),
                "is_mine": True,
            },
            "quota": quota,
        }

    except HTTPException:
        raise
    except Exception as exc:
        print(f"Send message failed: {exc}")
        raise HTTPException(
            status_code=500,
            detail="Unable to send message.",
        ) from exc