"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Clock3, LoaderCircle, RefreshCw, Wallet, CheckCircle2, AlertCircle, RotateCcw } from "lucide-react";
import { supabase } from "@/lib/supabase";

const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

type PaymentOrder = {
  id: string;
  razorpay_order_id: string;
  amount_inr: number;
  listing_id?: string | null;
  listing_title?: string | null;
  payment_status: string;
  review_status: string;
  failure_reason?: string | null;
  refund_status?: string | null;
  refund_id?: string | null;
  refund_error?: string | null;
  created_at?: string | null;
  refunded_at?: string | null;
};

type PaymentResponse = { items: PaymentOrder[]; count: number };

type RazorpayResponse = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (event: string, callback: (response: { error?: { description?: string } }) => void) => void };
  }
}

function formatDate(value?: string | null) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function paymentLabel(value: string) {
  const labels: Record<string, string> = { created: "Payment pending", paid: "Paid", failed: "Payment failed", refunded: "Refunded" };
  return labels[value] || value.replaceAll("_", " ");
}

function refundLabel(value?: string | null) {
  const labels: Record<string, string> = { not_required: "Not applicable", pending: "Refund processing", processing: "Refund being initiated", processed: "Refund completed", failed: "Refund needs attention" };
  return value ? labels[value] || value.replaceAll("_", " ") : "No refund";
}

export default function SellerPaymentsPage() {
  const router = useRouter();
  const [items, setItems] = useState<PaymentOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const getToken = useCallback(async () => {
    const { data, error: authError } = await supabase.auth.getSession();
    if (authError) throw new Error(authError.message);
    if (!data.session?.access_token) {
      router.replace("/auth");
      throw new Error("Please sign in to view your payment history.");
    }
    return data.session.access_token;
  }, [router]);

  const loadPayments = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/api/my/payment-orders`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || `Unable to load payments (${response.status}).`);
      setItems(Array.isArray(body.items) ? body.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load payment history.");
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => { void loadPayments(); }, [loadPayments]);

  async function ensureRazorpay() {
    if (window.Razorpay) return true;
    return new Promise<boolean>((resolve) => {
      const existing = document.querySelector<HTMLScriptElement>('script[data-minx-razorpay="true"]');
      if (existing) {
        existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)), { once: true });
        existing.addEventListener("error", () => resolve(false), { once: true });
        return;
      }
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.dataset.minxRazorpay = "true";
      script.onload = () => resolve(Boolean(window.Razorpay));
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  }

  async function resumePayment(item: PaymentOrder) {
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/api/my/payment-orders/${encodeURIComponent(item.id)}/resume`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || `Unable to resume checkout (${response.status}).`);

      if (result.status === "pending_review") {
        setNotice(result.message || "Your payment was recovered and the advertisement is awaiting review.");
        await loadPayments();
        return;
      }

      const ready = await ensureRazorpay();
      if (!ready || !window.Razorpay) throw new Error("Razorpay Checkout could not be loaded. Please try again.");

      const razorpay = new window.Razorpay({
        key: result.key_id,
        amount: result.amount,
        currency: result.currency || "INR",
        name: "MINX Marketplace",
        description: "₹79 listing advertisement fee",
        order_id: result.order_id,
        theme: { color: "#a2f30b" },
        handler: async (payment: RazorpayResponse) => {
          try {
            const verify = await fetch(`${API_BASE_URL}/api/payments/verify`, {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify(payment),
            });
            const verified = await verify.json().catch(() => ({}));
            if (!verify.ok) throw new Error(verified.detail || "Payment verification is still processing. Refresh payment history shortly.");
            setNotice(verified.message || "Payment verified. Your advertisement is awaiting review.");
            await loadPayments();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Payment was received but verification is still processing. Refresh shortly.");
            await loadPayments();
          } finally {
            setBusyId(null);
          }
        },
        modal: { ondismiss: () => { setBusyId(null); setNotice("Checkout closed. You can resume this payment later."); } },
      });
      razorpay.on("payment.failed", (event) => {
        setError(event.error?.description || "Payment failed. You can retry from this page.");
        setBusyId(null);
        void loadPayments();
      });
      razorpay.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resume payment.");
      setBusyId(null);
    }
  }

  const paidTotal = items.filter((item) => item.payment_status === "paid" || item.payment_status === "refunded").reduce((sum, item) => sum + Number(item.amount_inr || 0), 0);
  const refundedTotal = items.filter((item) => item.refund_status === "processed").reduce((sum, item) => sum + Number(item.amount_inr || 0), 0);

  return (
    <main className="min-h-screen bg-[#080a08] px-4 py-7 text-white sm:px-6 lg:px-8">
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -right-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-lime-300/[0.07] blur-[130px]" />
        <div className="absolute -bottom-48 -left-40 h-[30rem] w-[30rem] rounded-full bg-emerald-400/[0.05] blur-[140px]" />
      </div>
      <div className="relative mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-6">
          <div className="flex items-center gap-3">
            <div className="grid h-12 w-12 place-items-center rounded-2xl border border-lime-300/20 bg-lime-300/10 text-lime-200"><Wallet size={22} /></div>
            <div><p className="text-xl font-black tracking-[0.18em]">MIN<span className="text-lime-300">X</span></p><p className="text-xs text-white/40">SELLER PAYMENT HISTORY</p></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => router.push("/seller")} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-sm text-white/70 hover:text-white"><ArrowLeft size={16} /> Seller dashboard</button>
            <button onClick={() => void loadPayments()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-lime-300/20 bg-lime-300/10 px-4 py-2.5 text-sm text-lime-200"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh</button>
          </div>
        </header>

        <section className="py-9">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-lime-200">ADVERTISEMENT FEES</p>
          <h1 className="mt-2 text-3xl font-black tracking-tight sm:text-5xl">Your payments<span className="text-lime-300">.</span></h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-white/45">Track your ₹79 listing fees, pending checkouts and automatic refunds when MINX rejects an advertisement.</p>
          <div className="mt-7 grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5"><p className="text-sm text-white/45">Payment records</p><p className="mt-3 text-3xl font-black">{items.length}</p></div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5"><p className="text-sm text-white/45">Paid advertisement fees</p><p className="mt-3 text-3xl font-black">₹{paidTotal.toLocaleString("en-IN")}</p></div>
            <div className="rounded-2xl border border-lime-300/15 bg-lime-300/[0.04] p-5"><p className="text-sm text-white/45">Refunds completed</p><p className="mt-3 text-3xl font-black text-lime-200">₹{refundedTotal.toLocaleString("en-IN")}</p></div>
          </div>
        </section>

        {notice && <div role="status" className="mb-5 rounded-2xl border border-lime-300/20 bg-lime-300/[0.06] p-4 text-sm text-lime-100">{notice}</div>}
        {error && <div role="alert" className="mb-5 rounded-2xl border border-red-300/20 bg-red-300/[0.06] p-4 text-sm text-red-100">{error}</div>}

        {loading ? (
          <div className="flex min-h-48 items-center justify-center gap-3 text-sm text-white/45"><LoaderCircle className="animate-spin text-lime-300" /> Loading payment records…</div>
        ) : items.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-white/10 p-10 text-center"><Wallet className="mx-auto text-white/25" size={34} /><h2 className="mt-4 text-xl font-bold">No advertisement payments yet</h2><p className="mt-2 text-sm text-white/40">Your ₹79 listing fees and refunds will appear here.</p></div>
        ) : (
          <section className="space-y-3">
            {items.map((item) => {
              const canResume = !item.listing_id && (item.payment_status === "created" || item.payment_status === "failed");
              const refundStatus = item.refund_status || "not_required";
              return (
                <article key={item.id} className="rounded-3xl border border-white/10 bg-[#101510]/90 p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-lime-200/70">Advertisement fee · {formatDate(item.created_at)}</p><h2 className="mt-2 break-words text-lg font-bold">{item.listing_title || "Unsubmitted advertisement"}</h2><p className="mt-1 text-xs text-white/30">Order: {item.razorpay_order_id}</p></div>
                    <p className="text-2xl font-black text-lime-200">₹{Number(item.amount_inr).toLocaleString("en-IN")}</p>
                  </div>
                  <div className="mt-5 grid gap-3 sm:grid-cols-3">
                    <div className="rounded-2xl border border-white/[0.07] bg-black/20 p-4"><p className="text-xs text-white/35">Payment</p><p className={`mt-2 text-sm font-semibold ${item.payment_status === "paid" ? "text-lime-200" : item.payment_status === "failed" ? "text-red-200" : "text-amber-200"}`}>{paymentLabel(item.payment_status)}</p></div>
                    <div className="rounded-2xl border border-white/[0.07] bg-black/20 p-4"><p className="text-xs text-white/35">Advertisement review</p><p className="mt-2 text-sm font-semibold text-white/75">{(item.review_status || "unknown").replaceAll("_", " ")}</p></div>
                    <div className="rounded-2xl border border-white/[0.07] bg-black/20 p-4"><p className="text-xs text-white/35">Refund</p><p className={`mt-2 text-sm font-semibold ${refundStatus === "processed" ? "text-lime-200" : refundStatus === "failed" ? "text-red-200" : refundStatus === "pending" || refundStatus === "processing" ? "text-amber-200" : "text-white/55"}`}>{refundLabel(refundStatus)}</p>{item.refunded_at && <p className="mt-1 text-xs text-white/30">{formatDate(item.refunded_at)}</p>}</div>
                  </div>
                  {item.failure_reason && !item.listing_id && <p className="mt-4 rounded-xl border border-amber-300/15 bg-amber-300/[0.05] p-3 text-xs text-amber-100">Last payment attempt: {item.failure_reason}</p>}
                  {item.refund_error && <p className="mt-4 rounded-xl border border-red-300/15 bg-red-300/[0.05] p-3 text-xs text-red-100">Refund needs MINX attention: {item.refund_error}</p>}
                  {canResume && <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-white/40">No advertisement will be published until this ₹79 payment is captured and verified.</p><button type="button" disabled={busyId === item.id} onClick={() => void resumePayment(item)} className="inline-flex items-center gap-2 rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-black transition hover:bg-lime-200 disabled:opacity-50">{busyId === item.id ? <LoaderCircle size={16} className="animate-spin" /> : <RotateCcw size={16} />} Resume payment</button></div>}
                  {item.refund_status === "processed" && <p className="mt-4 flex items-center gap-2 text-sm text-lime-200"><CheckCircle2 size={16} /> The ₹79 listing fee refund has been processed by Razorpay.</p>}
                  {(item.refund_status === "pending" || item.refund_status === "processing") && <p className="mt-4 flex items-center gap-2 text-sm text-amber-200"><Clock3 size={16} /> Your refund request has been accepted and is being processed by the payment provider.</p>}
                  {item.refund_status === "failed" && <p className="mt-4 flex items-center gap-2 text-sm text-red-200"><AlertCircle size={16} /> Your advertisement is rejected. MINX has been alerted to complete the refund.</p>}
                </article>
              );
            })}
          </section>
        )}
        <footer className="mt-12 border-t border-white/10 py-6 text-center text-xs text-white/30">MINX Payments · ₹79 per advertisement · Refunds are automatically initiated for rejected advertisements.</footer>
      </div>
    </main>
  );
}
