"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, AlertCircle, CheckCircle2, Clock3, LoaderCircle, RefreshCw, RotateCcw, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";

const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

type RefundItem = {
  id: string;
  listing_id: string | null;
  listing_title?: string | null;
  payment_id?: string | null;
  refund_id?: string | null;
  amount_inr: number;
  payment_status: string;
  refund_status: string;
  refund_error?: string | null;
  refund_requested_at?: string | null;
  refunded_at?: string | null;
  updated_at?: string | null;
};

type RefundResponse = { items: RefundItem[]; count: number };

function formatDate(value?: string | null) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function AdminRefundsPage() {
  const router = useRouter();
  const [items, setItems] = useState<RefundItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const getToken = useCallback(async () => {
    const { data, error: authError } = await supabase.auth.getSession();
    if (authError) throw new Error(authError.message);
    if (!data.session?.access_token) {
      router.replace("/auth");
      throw new Error("Please sign in with an administrator account.");
    }
    return data.session.access_token;
  }, [router]);

  const loadRefunds = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/api/admin/refunds`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || `Unable to load refunds (${response.status}).`);
      setItems(Array.isArray(body.items) ? body.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load refund records.");
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => { void loadRefunds(); }, [loadRefunds]);

  async function retryRefund(item: RefundItem) {
    if (!item.listing_id) return;
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/api/admin/listings/${encodeURIComponent(item.listing_id)}/refund/retry`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || `Refund retry failed (${response.status}).`);
      setNotice(`Refund status for ${item.listing_title || `listing #${item.listing_id}`}: ${(body.refund_status || "unknown").replaceAll("_", " ")}.`);
      await loadRefunds();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to retry refund.");
    } finally {
      setBusyId(null);
    }
  }

  const unresolved = items.filter((item) => item.refund_status !== "processed").length;

  return (
    <main className="min-h-screen bg-[#080a08] px-4 py-7 text-white sm:px-6 lg:px-8">
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true"><div className="absolute -right-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-lime-300/[0.06] blur-[130px]" /></div>
      <div className="relative mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-6">
          <div className="flex items-center gap-3"><div className="grid h-12 w-12 place-items-center rounded-2xl border border-lime-300/20 bg-lime-300/10 text-lime-200"><Wallet size={22} /></div><div><p className="text-xl font-black tracking-[0.18em]">MIN<span className="text-lime-300">X</span></p><p className="text-xs text-white/40">ADMIN REFUND QUEUE</p></div></div>
          <div className="flex flex-wrap gap-2"><button onClick={() => router.push("/admin")} className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-sm text-white/70 hover:text-white"><ArrowLeft size={16} /> Admin dashboard</button><button onClick={() => void loadRefunds()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-lime-300/20 bg-lime-300/10 px-4 py-2.5 text-sm text-lime-200"><RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh</button></div>
        </header>
        <section className="py-9"><p className="text-xs font-bold uppercase tracking-[0.2em] text-lime-200">REJECTED ADVERTISEMENTS</p><h1 className="mt-2 text-3xl font-black tracking-tight sm:text-5xl">Refund operations<span className="text-lime-300">.</span></h1><p className="mt-3 max-w-2xl text-sm leading-6 text-white/45">Every rejected paid advertisement must receive its ₹79 refund. Pending and failed refunds stay visible here until the provider confirms completion.</p><div className="mt-6 grid gap-3 sm:grid-cols-3"><div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5"><p className="text-sm text-white/45">Rejected ads</p><p className="mt-3 text-3xl font-black">{items.length}</p></div><div className="rounded-2xl border border-amber-300/15 bg-amber-300/[0.04] p-5"><p className="text-sm text-white/45">Needs follow-up</p><p className="mt-3 text-3xl font-black text-amber-200">{unresolved}</p></div><div className="rounded-2xl border border-lime-300/15 bg-lime-300/[0.04] p-5"><p className="text-sm text-white/45">Refunds completed</p><p className="mt-3 text-3xl font-black text-lime-200">{items.length - unresolved}</p></div></div></section>
        {notice && <div role="status" className="mb-5 rounded-2xl border border-lime-300/20 bg-lime-300/[0.06] p-4 text-sm text-lime-100">{notice}</div>}
        {error && <div role="alert" className="mb-5 rounded-2xl border border-red-300/20 bg-red-300/[0.06] p-4 text-sm text-red-100">{error}</div>}
        {loading ? <div className="flex min-h-48 items-center justify-center gap-3 text-sm text-white/45"><LoaderCircle className="animate-spin text-lime-300" /> Loading refund queue…</div> : items.length === 0 ? <div className="rounded-3xl border border-dashed border-white/10 p-10 text-center"><CheckCircle2 className="mx-auto text-lime-200" size={34} /><h2 className="mt-4 text-xl font-bold">No rejected-ad refunds</h2><p className="mt-2 text-sm text-white/40">Refunds will appear here when advertisements are rejected.</p></div> : <section className="space-y-3">{items.map((item) => { const isDone = item.refund_status === "processed"; const canRetry = !isDone && item.refund_status !== "pending"; return <article key={item.id} className="rounded-3xl border border-white/10 bg-[#101510]/90 p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div className="min-w-0"><p className="text-[10px] font-bold uppercase tracking-[0.18em] text-lime-200/70">Listing #{item.listing_id} · {formatDate(item.updated_at)}</p><h2 className="mt-2 break-words text-lg font-bold">{item.listing_title || "Rejected advertisement"}</h2><p className="mt-1 text-xs text-white/30">Payment: {item.payment_id || "Reference unavailable"} {item.refund_id ? `· Refund: ${item.refund_id}` : ""}</p></div><p className="text-2xl font-black text-lime-200">₹{Number(item.amount_inr).toLocaleString("en-IN")}</p></div><div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className={`inline-flex items-center gap-2 text-sm font-semibold ${isDone ? "text-lime-200" : item.refund_status === "failed" ? "text-red-200" : "text-amber-200"}`}>{isDone ? <CheckCircle2 size={16} /> : item.refund_status === "failed" ? <AlertCircle size={16} /> : <Clock3 size={16} />} Refund: {(item.refund_status || "unknown").replaceAll("_", " ")}{item.refunded_at ? ` · ${formatDate(item.refunded_at)}` : ""}</p>{canRetry && <button disabled={busyId === item.id} onClick={() => void retryRefund(item)} className="inline-flex items-center gap-2 rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-black hover:bg-lime-200 disabled:opacity-50">{busyId === item.id ? <LoaderCircle size={16} className="animate-spin" /> : <RotateCcw size={16} />} Retry / reconcile refund</button>}</div>{item.refund_error && <p className="mt-4 rounded-xl border border-red-300/15 bg-red-300/[0.05] p-3 text-xs text-red-100">{item.refund_error}</p>}</article>; })}</section>}
        <footer className="mt-12 border-t border-white/10 py-6 text-center text-xs text-white/30">MINX Admin · Confirm refund completion from Razorpay webhook events.</footer>
      </div>
    </main>
  );
}
